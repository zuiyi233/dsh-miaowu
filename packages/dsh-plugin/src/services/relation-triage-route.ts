import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildRelationTriage } from "./relation-triage.js";
import { RELATION_TRIAGE_ROUTES } from "./relation-triage-contract.js";

export async function handleRelationTriageRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== RELATION_TRIAGE_ROUTES.get || request.method !== "GET") return false;
  try {
    const realm = await workspaceRealm(context, url);
    send(response, 200, await buildRelationTriage(realm));
    return true;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    context.logger("oh-story").error("relation triage route failed", error);
    send(response, 500, { error: "读取关联体检失败。" });
    return true;
  }
}

registerWorkspaceExtension({ name: "relation-triage", handle: handleRelationTriageRequest });
