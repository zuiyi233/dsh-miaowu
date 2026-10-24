import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "@deepseek-ai/cordis";
import {
  send,
  workspaceRealm,
  WorkspaceHttpError,
  type WorkspaceRouteOptions
} from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { FLEET_ROUTES } from "./fleet-contract.js";
import { buildFleetOverview } from "./fleet.js";

/** Read-only cross-workspace summary. Only `sessionId` selects the caller realm. */
export async function handleFleetRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse,
  options: WorkspaceRouteOptions
): Promise<boolean> {
  void options;
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === FLEET_ROUTES.overview && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await buildFleetOverview(context, realm));
      return true;
    }
    if (url.pathname === FLEET_ROUTES.refresh && request.method === "POST") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await buildFleetOverview(context, realm, { refresh: true }));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    context.logger("oh-story").error("fleet route failed", error);
    send(response, 500, { error: "书库总览读取失败。" });
    return true;
  }
}

registerWorkspaceExtension({ name: "fleet", handle: handleFleetRequest });
