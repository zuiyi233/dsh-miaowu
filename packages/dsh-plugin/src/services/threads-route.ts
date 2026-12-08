import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { closeThread, listThreads } from "./threads.js";
import { THREADS_ROUTES } from "./threads-contract.js";

const BODY_LIMIT = 64 * 1024;

export async function handleThreadsRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === THREADS_ROUTES.list && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await listThreads(realm, {
        status: url.searchParams.get("status") ?? undefined,
        book: url.searchParams.get("book") ?? undefined
      }));
      return true;
    }
    if (url.pathname === THREADS_ROUTES.close && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "关闭线索需要显式确认（confirm: true）。");
      const realm = await workspaceRealm(context, url);
      send(response, 200, await closeThread(realm, { id: body.id, chapter: body.chapter, confirm: true }));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : "线索台账请求失败。";
    context.logger("oh-story").error("threads route failed", error);
    send(response, 500, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "threads", handle: handleThreadsRequest });
