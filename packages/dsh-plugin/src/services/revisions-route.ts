import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { abandonRevisionBranch, applyRevisionMerge, commitRevisionBranch, createRevisionBranch, listRevisionBranches, previewRevisionMerge } from "./revisions.js";
import { REVISION_ROUTES } from "./revisions-contract.js";

const BODY_LIMIT = 8 * 1024 * 1024;

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function handleRevisionRequest(context: Context, request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === REVISION_ROUTES.list && request.method === "GET") {
      send(response, 200, await listRevisionBranches(await workspaceRealm(context, url), url.searchParams.get("book") ?? ""));
      return true;
    }
    if (url.pathname === REVISION_ROUTES.create && request.method === "POST") {
      const body = await jsonBody(request, 64 * 1024);
      send(response, 200, await createRevisionBranch(await workspaceRealm(context, url), { book: textOf(body.book), name: textOf(body.name) }));
      return true;
    }
    if (url.pathname === REVISION_ROUTES.commit && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      const changes = Array.isArray(body.changes)
        ? body.changes.map((entry) => {
          const record = entry as { readonly path?: unknown; readonly content?: unknown };
          return { path: textOf(record.path), content: textOf(record.content) };
        })
        : [];
      send(response, 200, await commitRevisionBranch(await workspaceRealm(context, url), { book: textOf(body.book), name: textOf(body.name), changes }));
      return true;
    }
    if (url.pathname === REVISION_ROUTES.preview && request.method === "GET") {
      send(response, 200, await previewRevisionMerge(await workspaceRealm(context, url), {
        book: url.searchParams.get("book") ?? "",
        name: url.searchParams.get("name") ?? ""
      }));
      return true;
    }
    if (url.pathname === REVISION_ROUTES.apply && request.method === "POST") {
      const body = await jsonBody(request, 256 * 1024);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "应用合并需要显式确认（confirm: true）。");
      const choices: Record<string, "branch" | "main"> | undefined = body.choices !== undefined && typeof body.choices === "object" && body.choices !== null
        ? Object.fromEntries(Object.entries(body.choices as Record<string, unknown>).map(([path, choice]) => [path, choice === "branch" ? "branch" as const : "main" as const]))
        : undefined;
      send(response, 200, await applyRevisionMerge(await workspaceRealm(context, url), {
        book: textOf(body.book),
        name: textOf(body.name),
        confirm: true,
        choices
      }));
      return true;
    }
    if (url.pathname === REVISION_ROUTES.abandon && request.method === "POST") {
      const body = await jsonBody(request, 64 * 1024);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "放弃分支需要显式确认（confirm: true）。");
      send(response, 200, await abandonRevisionBranch(await workspaceRealm(context, url), { book: textOf(body.book), name: textOf(body.name), confirm: true }));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : "稿件分支请求失败。";
    context.logger("oh-story").error("revision route failed", error);
    send(response, 400, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "revisions", handle: handleRevisionRequest });
