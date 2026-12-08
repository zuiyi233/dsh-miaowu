import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { checkDeliveryFormat, exportDelivery } from "./delivery-export.js";
import { DELIVERY_ROUTES } from "./delivery-contract.js";

const BODY_LIMIT = 128 * 1024;

export async function handleDeliveryRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === DELIVERY_ROUTES.check && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      const realm = await workspaceRealm(context, url);
      send(response, 200, await checkDeliveryFormat(realm, { book: body.book, platform: body.platform }));
      return true;
    }
    if (url.pathname === DELIVERY_ROUTES.export && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      const realm = await workspaceRealm(context, url);
      send(response, 200, await exportDelivery(realm, {
        book: body.book,
        format: body.format,
        platform: body.platform,
        cover: body.cover,
        metadata: body.metadata,
        fromChapter: body.fromChapter,
        toChapter: body.toChapter,
        volume: body.volume,
        confirm: body.confirm
      }));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : "交付导出失败。";
    context.logger("oh-story").error("delivery route failed", error);
    send(response, 400, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "delivery", handle: handleDeliveryRequest });
