import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "@deepseek-ai/cordis";
import {
  jsonBody,
  send,
  workspaceRealm,
  WorkspaceHttpError,
  type WorkspaceRouteOptions
} from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { CONSISTENCY_ROUTES } from "./consistency-contract.js";
import { addConsistencyException, checkConsistency, listConsistencyExceptions, snoozeConsistencyFinding } from "./consistency.js";

const BODY_LIMIT = 64 * 1024;

export async function handleConsistencyRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse,
  options: WorkspaceRouteOptions
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === CONSISTENCY_ROUTES.check && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      const chapter = url.searchParams.get("chapter") ?? undefined;
      send(response, 200, await checkConsistency(realm, {
        ...(chapter === undefined ? {} : { chapter }),
        maxBytes: options.maxBytes
      }));
      return true;
    }
    if (url.pathname === CONSISTENCY_ROUTES.exceptions && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, { items: await listConsistencyExceptions(realm, options.maxBytes) });
      return true;
    }
    if (url.pathname === CONSISTENCY_ROUTES.exceptions && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      const realm = await workspaceRealm(context, url);
      send(response, 200, await addConsistencyException(realm, {
        chapterPath: body.chapterPath,
        quote: body.quote,
        reason: body.reason,
        confirm: body.confirm
      }, options.maxBytes));
      return true;
    }
    if (url.pathname === CONSISTENCY_ROUTES.snooze && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) {
        throw new WorkspaceHttpError(400, "写入一致性忽略规则需要显式确认（confirm: true）。");
      }
      if (typeof body.fingerprint !== "string" || body.fingerprint === "") {
        throw new WorkspaceHttpError(400, "fingerprint 必须是非空字符串。");
      }
      if (typeof body.chapterPath !== "string" || body.chapterPath === "") {
        throw new WorkspaceHttpError(400, "chapterPath 必须是非空字符串。");
      }
      const untilChapter = body.untilChapter;
      const untilMs = body.untilMs;
      if (untilChapter !== undefined && (typeof untilChapter !== "number" || !Number.isInteger(untilChapter))) {
        throw new WorkspaceHttpError(400, "untilChapter 必须是整数。");
      }
      if (untilMs !== undefined && (typeof untilMs !== "number" || !Number.isFinite(untilMs))) {
        throw new WorkspaceHttpError(400, "untilMs 必须是数字。");
      }
      const realm = await workspaceRealm(context, url);
      send(response, 200, await snoozeConsistencyFinding(realm, {
        fingerprint: body.fingerprint,
        chapterPath: body.chapterPath,
        ...(untilChapter === undefined ? {} : { untilChapter }),
        ...(untilMs === undefined ? {} : { untilMs })
      }, options.maxBytes));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    context.logger("oh-story").error("consistency route failed", error);
    send(response, 500, { error: "一致性检查失败。" });
    return true;
  }
}

registerWorkspaceExtension({ name: "consistency", handle: handleConsistencyRequest });
