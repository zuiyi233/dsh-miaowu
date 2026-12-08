import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { dismissSemanticFinding, listSemanticReviews, restoreSemanticFinding, stageSemanticFindingTask } from "./semantic-review.js";
import { SEMANTIC_REVIEW_ROUTES } from "./semantic-review-contract.js";

const BODY_LIMIT = 64 * 1024;

export async function handleSemanticReviewRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === SEMANTIC_REVIEW_ROUTES.list && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await listSemanticReviews(realm, url.searchParams.get("kind") ?? undefined));
      return true;
    }
    if (url.pathname === SEMANTIC_REVIEW_ROUTES.dismiss && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "忽略审阅项需要显式确认（confirm: true）。");
      const realm = await workspaceRealm(context, url);
      send(response, 200, await dismissSemanticFinding(realm, {
        kind: body.kind,
        target: body.target,
        fingerprint: body.fingerprint,
        confirm: true
      }));
      return true;
    }
    if (url.pathname === SEMANTIC_REVIEW_ROUTES.restore && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "恢复审阅项需要显式确认（confirm: true）。");
      const realm = await workspaceRealm(context, url);
      send(response, 200, await restoreSemanticFinding(realm, {
        kind: body.kind,
        target: body.target,
        fingerprint: body.fingerprint,
        confirm: true
      }));
      return true;
    }
    if (url.pathname === SEMANTIC_REVIEW_ROUTES.task && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "登记待改需要显式确认（confirm: true）。");
      const realm = await workspaceRealm(context, url);
      send(response, 200, await stageSemanticFindingTask(realm, {
        kind: body.kind,
        target: body.target,
        fingerprint: body.fingerprint,
        confirm: true,
        content: body.content
      }));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : "语义审阅请求失败。";
    context.logger("oh-story").error("semantic-review route failed", error);
    send(response, 500, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "semantic-review", handle: handleSemanticReviewRequest });
