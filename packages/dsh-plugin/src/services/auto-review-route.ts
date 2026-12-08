import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { confirmForeshadowCandidates } from "./auto-review.js";

export const AUTO_REVIEW_ROUTES = { confirm: "/oh-story/auto-review/confirm" } as const;
const BODY_LIMIT = 64 * 1024;

export async function handleAutoReviewRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== AUTO_REVIEW_ROUTES.confirm || request.method !== "POST") return false;
  try {
    const body = await jsonBody(request, BODY_LIMIT);
    if (body.confirm !== true) throw new WorkspaceHttpError(400, "写入伏笔状态需要显式确认（confirm: true）。");
    if (typeof body.book !== "string" || body.book === "") throw new WorkspaceHttpError(400, "book 必须是非空字符串。");
    if (typeof body.chapter !== "string" || body.chapter === "") throw new WorkspaceHttpError(400, "chapter 必须是非空字符串。");
    if (!Array.isArray(body.candidates)) throw new WorkspaceHttpError(400, "candidates 必须是数组。");
    const candidates = [];
    for (const item of body.candidates) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.id !== "string" && typeof record.title !== "string") continue;
      candidates.push({ id: typeof record.id === "string" ? record.id : "", title: typeof record.title === "string" ? record.title : "" });
    }
    const realm = await workspaceRealm(context, url);
    send(response, 200, await confirmForeshadowCandidates(realm, { book: body.book, chapter: body.chapter, candidates, confirm: true }));
    return true;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    context.logger("oh-story").error("auto-review route failed", error);
    send(response, 500, { error: "确认伏笔候选失败。" });
    return true;
  }
}

registerWorkspaceExtension({ name: "auto-review", handle: handleAutoReviewRequest });
