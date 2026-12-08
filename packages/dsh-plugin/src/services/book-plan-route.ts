import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildBookPlan, buildBookPlanImpact, exportBookPlan } from "./book-plan.js";
import { BOOK_PLAN_ROUTES } from "./book-plan-contract.js";

const BODY_LIMIT = 64 * 1024;

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function handleBookPlanRequest(context: Context, request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === BOOK_PLAN_ROUTES.get && request.method === "GET") {
      send(response, 200, await buildBookPlan(await workspaceRealm(context, url), url.searchParams.get("book") ?? ""));
      return true;
    }
    if (url.pathname === BOOK_PLAN_ROUTES.impact && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      const plan = await buildBookPlan(realm, url.searchParams.get("book") ?? "");
      send(response, 200, buildBookPlanImpact(plan, Number(url.searchParams.get("chapter") ?? "")));
      return true;
    }
    if (url.pathname === BOOK_PLAN_ROUTES.export && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "导出全书任务链需要显式确认（confirm: true）。");
      const realm = await workspaceRealm(context, url);
      send(response, 200, await exportBookPlan(realm, textOf(body.book), true));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : "全书编舞请求失败。";
    context.logger("oh-story").error("book plan route failed", error);
    send(response, 400, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "book-plan", handle: handleBookPlanRequest });
