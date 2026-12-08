/**
 * 证据锚点：finding / thread 的逐字引用不只记行号，还记上下文哈希。
 * 正文改动后用同一段引用重新定位：还在原位是 current，换了行是 moved，
 * 引用消失是 stale；章节文件改名时按同一目录的同一章号回退寻找。
 */
import { createHash } from "node:crypto";
import type { WorkspaceRealm } from "../workspace-route.js";

const MAX_FILE_BYTES = 512 * 1024;

export type AnchorStatus = "current" | "moved" | "stale";

export interface AnchorState {
  readonly path: string;
  readonly line: number;
  readonly status: AnchorStatus;
}

export interface AnchorCapture {
  readonly line: number;
  readonly contextHash: string;
}

function compact(value: string): string {
  return value.replace(/\s+/gu, "");
}

export function lineOfQuote(text: string, quote: string): number {
  const raw = text.indexOf(quote);
  if (raw >= 0) return text.slice(0, raw).split(/\r?\n/u).length;
  let packed = "";
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    packed += compact(line);
    if (packed.includes(compact(quote))) return index + 1;
  }
  return 0;
}

export function contextHashAt(text: string, line: number): string {
  if (line < 1) return "";
  const lines = text.split(/\r?\n/u);
  const slice = lines.slice(Math.max(0, line - 2), Math.min(lines.length, line + 1));
  return createHash("sha256").update(slice.map((item) => item.trim()).join("\n")).digest("hex").slice(0, 12);
}

export function captureAnchor(text: string, quote: string): AnchorCapture {
  const line = lineOfQuote(text, quote);
  return { line, contextHash: line === 0 ? "" : contextHashAt(text, line) };
}

export function resolveInText(text: string, quote: string, line: number, hash: string | undefined): { line: number; status: AnchorStatus } {
  const found = lineOfQuote(text, quote);
  if (found === 0) return { line, status: "stale" };
  if (hash === undefined || hash === "") return { line: found, status: found === line ? "current" : "moved" };
  const sameContext = contextHashAt(text, found) === hash;
  return { line: found, status: found === line && sameContext ? "current" : "moved" };
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, MAX_FILE_BYTES);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function listNames(realm: WorkspaceRealm, path: string): Promise<string[]> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    return (await realm.fs.listDir(target)).map((entry) => entry.name);
  } catch {
    return [];
  }
}

function chapterOrdinal(name: string): number | null {
  const match = name.match(/第\s*(\d+)\s*章/u);
  return match ? Number(match[1]) : null;
}

/** 章节改名兜底：同一目录下章号相同、后缀为 .md 的另一个文件。 */
async function renamedChapter(realm: WorkspaceRealm, path: string): Promise<string | null> {
  const parts = path.split("/");
  if (parts.length < 2) return null;
  if (parts[parts.length - 2] !== "正文" && parts[parts.length - 2] !== "大纲") return null;
  const name = parts[parts.length - 1] ?? "";
  const ordinal = chapterOrdinal(name);
  if (ordinal === null) return null;
  const dir = parts.slice(0, -1).join("/");
  for (const candidate of await listNames(realm, dir)) {
    if (candidate === name || !candidate.endsWith(".md")) continue;
    if (chapterOrdinal(candidate) === ordinal) return `${dir}/${candidate}`;
  }
  return null;
}

export async function resolveAnchor(
  realm: WorkspaceRealm,
  anchor: { readonly path: string; readonly quote: string; readonly line: number; readonly hash?: string | undefined }
): Promise<AnchorState> {
  if (anchor.quote.trim() === "") {
    const text = await readText(realm, anchor.path);
    return { path: anchor.path, line: anchor.line, status: text === null ? "stale" : "current" };
  }
  const direct = await readText(realm, anchor.path);
  if (direct !== null) {
    const resolved = resolveInText(direct, anchor.quote, anchor.line, anchor.hash);
    return { path: anchor.path, line: resolved.line, status: resolved.status };
  }
  const renamed = await renamedChapter(realm, anchor.path);
  if (renamed === null) return { path: anchor.path, line: anchor.line, status: "stale" };
  const text = await readText(realm, renamed);
  if (text === null) return { path: anchor.path, line: anchor.line, status: "stale" };
  const resolved = resolveInText(text, anchor.quote, anchor.line, anchor.hash);
  return { path: renamed, line: resolved.line, status: resolved.status };
}
