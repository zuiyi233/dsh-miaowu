import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildBookGate, buildChapterGate, recordGateOverride } from "./chapter-gate.js";
import { CHAPTER_GATE_ROUTES } from "./chapter-gate-contract.js";

const BODY_LIMIT = 64 * 1024;

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function chapterOf(value: string | null): number {
  const chapter = Number(value ?? "");
  if (!Number.isInteger(chapter) || chapter < 1) throw new WorkspaceHttpError(400, "chapter 必须是正整数。");
  return chapter;
}

export async function handleChapterGateRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === CHAPTER_GATE_ROUTES.get && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await buildChapterGate(realm, {
        book: url.searchParams.get("book") ?? "",
        chapter: chapterOf(url.searchParams.get("chapter"))
      }));
      return true;
    }
    if (url.pathname === CHAPTER_GATE_ROUTES.book && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await buildBookGate(realm, url.searchParams.get("book") ?? ""));
      return true;
    }
    if (url.pathname === CHAPTER_GATE_ROUTES.override && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "覆盖门禁需要显式确认（confirm: true）。");
      const realm = await workspaceRealm(context, url);
      send(response, 200, await recordGateOverride(realm, {
        book: textOf(body.book),
        chapter: Number(body.chapter),
        reason: textOf(body.reason),
        confirm: true
      }));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : "章节门禁请求失败。";
    context.logger("oh-story").error("chapter gate route failed", error);
    send(response, 500, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "chapter-gate", handle: handleChapterGateRequest });
