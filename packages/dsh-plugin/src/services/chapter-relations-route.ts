import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildChapterContext } from "./chapter-context.js";
import { CHAPTER_RELATIONS_ROUTES, CHAPTER_RELATIONS_SCHEMA_VERSION } from "./chapter-relations-contract.js";
import { buildChapterGate } from "./chapter-gate.js";

function bookOf(value: string | null): string {
  const book = (value ?? "").trim().replaceAll("\\", "/").replace(/\/{2,}/gu, "/").replace(/^\/+|\/+$/gu, "");
  if (book === "" || /^[A-Za-z]:/u.test(book) || book.split("/").includes("..")) {
    throw new WorkspaceHttpError(400, "book 必须是工作区相对路径。");
  }
  return book;
}

function chapterOf(value: string | null): number {
  const chapter = Number(value ?? "");
  if (!Number.isInteger(chapter) || chapter < 1) throw new WorkspaceHttpError(400, "chapter 必须是正整数。");
  return chapter;
}

export async function handleChapterRelationsRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== CHAPTER_RELATIONS_ROUTES.get || request.method !== "GET") return false;
  try {
    const realm = await workspaceRealm(context, url);
    const book = bookOf(url.searchParams.get("book"));
    const chapter = chapterOf(url.searchParams.get("chapter"));
    const packet = await buildChapterContext(realm, book, chapter);
    const gate = await buildChapterGate(realm, { book, chapter });
    send(response, 200, {
      schemaVersion: CHAPTER_RELATIONS_SCHEMA_VERSION,
      builtAt: new Date().toISOString(),
      book: packet.book,
      chapter: packet.chapter,
      items: packet.items,
      gate
    });
    return true;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    context.logger("oh-story").error("chapter relations route failed", error);
    send(response, 500, { error: "读取本章关联失败。" });
    return true;
  }
}

registerWorkspaceExtension({ name: "chapter-relations", handle: handleChapterRelationsRequest });
