import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { send, workspaceRealm } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildRetentionReport } from "./retention.js";
import { RETENTION_ROUTE } from "./retention-contract.js";

export async function handleRetentionRequest(context: Context, request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== RETENTION_ROUTE || request.method !== "GET") return false;
  try {
    send(response, 200, await buildRetentionReport(await workspaceRealm(context, url), url.searchParams.get("book") ?? ""));
  } catch (error) {
    context.logger("oh-story").error("retention route failed", error);
    send(response, 400, { error: error instanceof Error ? error.message : "留存体检失败。" });
  }
  return true;
}

registerWorkspaceExtension({ name: "retention", handle: handleRetentionRequest });
