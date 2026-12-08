import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildCreativeIndex } from "./creative-index.js";
import { CREATIVE_INDEX_ROUTES } from "./creative-index-contract.js";

export async function handleCreativeIndexRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== CREATIVE_INDEX_ROUTES.get || request.method !== "GET") return false;
  try {
    const realm = await workspaceRealm(context, url);
    send(response, 200, await buildCreativeIndex(realm));
    return true;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    context.logger("oh-story").error("creative index route failed", error);
    send(response, 500, { error: "读取创作索引失败。" });
    return true;
  }
}

registerWorkspaceExtension({ name: "creative-index", handle: handleCreativeIndexRequest });
