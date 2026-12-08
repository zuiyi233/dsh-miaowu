import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { send, workspaceRealm } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildCrossBookOverview, CROSS_BOOK_ROUTE } from "./cross-book.js";

export async function handleCrossBookRequest(context: Context, request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== CROSS_BOOK_ROUTE || request.method !== "GET") return false;
  try {
    send(response, 200, await buildCrossBookOverview(await workspaceRealm(context, url)));
  } catch (error) {
    context.logger("oh-story").error("cross-book route failed", error);
    send(response, 500, { error: error instanceof Error ? error.message : "跨书总览失败。" });
  }
  return true;
}

registerWorkspaceExtension({ name: "cross-book", handle: handleCrossBookRequest });
