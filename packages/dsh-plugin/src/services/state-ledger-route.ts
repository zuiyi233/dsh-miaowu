import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { applyStateLedgerDraft, listStateLedger, listStateLedgerVersions, loadStateLedgerDraft, rejectStateLedgerDraft, rollbackStateLedger, setStateEntityStatus } from "./state-ledger.js";
import { STATE_LEDGER_ROUTES } from "./state-ledger-contract.js";

const BODY_LIMIT = 64 * 1024;

export async function handleStateLedgerRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === STATE_LEDGER_ROUTES.get && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await listStateLedger(realm, url.searchParams.get("book")));
      return true;
    }
    if (url.pathname === STATE_LEDGER_ROUTES.draft && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, await loadStateLedgerDraft(realm, url.searchParams.get("book")));
      return true;
    }
    if (url.pathname === STATE_LEDGER_ROUTES.draftApply && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      const realm = await workspaceRealm(context, url);
      send(response, 200, await applyStateLedgerDraft(realm, { book: body.book, confirm: body.confirm }));
      return true;
    }
    if (url.pathname === STATE_LEDGER_ROUTES.draftReject && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      const realm = await workspaceRealm(context, url);
      await rejectStateLedgerDraft(realm, { book: body.book, reason: body.reason, confirm: body.confirm });
      send(response, 200, { ok: true });
      return true;
    }
    if (url.pathname === STATE_LEDGER_ROUTES.history && request.method === "GET") {
      const realm = await workspaceRealm(context, url);
      send(response, 200, { versions: await listStateLedgerVersions(realm, url.searchParams.get("book")) });
      return true;
    }
    if (url.pathname === STATE_LEDGER_ROUTES.rollback && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      const realm = await workspaceRealm(context, url);
      send(response, 200, { versions: await rollbackStateLedger(realm, { book: body.book, version: body.version, confirm: body.confirm }) });
      return true;
    }
    if (url.pathname === STATE_LEDGER_ROUTES.entity && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "修改台账实体需要显式确认（confirm: true）。");
      const realm = await workspaceRealm(context, url);
      send(response, 200, await setStateEntityStatus(realm, {
        book: body.book,
        id: body.id,
        action: body.action,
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
    const message = error instanceof Error ? error.message : "设定台账请求失败。";
    context.logger("oh-story").error("state ledger route failed", error);
    send(response, 500, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "state-ledger", handle: handleStateLedgerRequest });
