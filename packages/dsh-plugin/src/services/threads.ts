/**
 * 线索台账：把伏笔之外的跨章责任（悬念、情感、信息、承诺）记成可关闭的 thread。
 *
 * 伏笔仍然以 `.oh-story/foreshadows.json` 为唯一事实，这里只在读取时投影成只读条目；
 * 模型提交的 thread 写 `.oh-story/threads.json`，证据必须能在目标文件里逐字找到。
 * 不写正文、不改伏笔状态。
 */
import { randomUUID } from "node:crypto";
import type { WorkspaceRealm } from "../workspace-route.js";
import { captureAnchor, resolveAnchor } from "./evidence-anchor.js";
import {
  THREAD_STATUSES,
  THREAD_TYPES,
  THREADS_SCHEMA_VERSION,
  type StoryThread,
  type ThreadEvidence,
  type ThreadStatus,
  type ThreadsPayload,
  type ThreadType
} from "./threads-contract.js";

export const THREADS_DIR = ".oh-story";
export const THREADS_PATH = ".oh-story/threads.json";
const MAX_FILE_BYTES = 512 * 1024;
const MAX_THREADS = 500;
const MAX_INPUTS = 50;
const MAX_TITLE = 120;
const MAX_DESCRIPTION = 500;
const MAX_CHAPTER = 200;
const MAX_QUOTE = 400;

export interface ThreadEvidenceInput {
  readonly path: string;
  readonly quote: string;
}

export interface ThreadInput {
  readonly title: string;
  readonly type: ThreadType;
  readonly description?: string | undefined;
  readonly openedChapter?: string | undefined;
  readonly plannedCloseChapter?: string | undefined;
  readonly importance?: number | undefined;
  readonly evidence: readonly ThreadEvidenceInput[];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isType(value: unknown): value is ThreadType {
  return typeof value === "string" && (THREAD_TYPES as readonly string[]).includes(value);
}

function isStatus(value: unknown): value is ThreadStatus {
  return typeof value === "string" && (THREAD_STATUSES as readonly string[]).includes(value);
}

function relativePath(value: unknown): string {
  const path = asString(value).trim().replaceAll("\\", "/").replace(/\/{2,}/gu, "/").replace(/^\/+|\/+$/gu, "");
  if (path === "" || /^[A-Za-z]:/u.test(path) || path.split("/").includes("..")) {
    throw new Error("路径必须是工作区相对路径");
  }
  return path;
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

async function writeJson(realm: WorkspaceRealm, path: string, value: unknown): Promise<void> {
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error(`${path} 不在工作区内`);
  await realm.fs.writeText(
    target,
    `${JSON.stringify(value, null, 2)}\n`,
    undefined,
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session })
  );
}

function compact(value: string): string {
  return value.replace(/\s+/gu, "");
}

function lineOf(text: string, quote: string): number {
  const raw = text.indexOf(quote);
  if (raw >= 0) return text.slice(0, raw).split(/\r?\n/u).length;
  let packed = "";
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    packed += compact(line);
    if (packed.includes(compact(quote))) return index + 1;
  }
  return 0;
}

function normalizeEvidence(value: unknown): ThreadEvidence | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const path = asString(record.path);
  if (path === "") return null;
  return {
    path,
    line: typeof record.line === "number" && Number.isFinite(record.line) ? record.line : 1,
    quote: asString(record.quote),
    anchorHash: asString(record.anchorHash) || undefined,
    status: record.status === "moved" || record.status === "stale" ? record.status : record.status === "current" ? "current" : undefined,
    resolvedPath: asString(record.resolvedPath) || undefined
  };
}

async function loadPersisted(realm: WorkspaceRealm): Promise<StoryThread[]> {
  const raw = await readText(realm, THREADS_PATH);
  if (raw === null) return [];
  try {
    const payload = JSON.parse(raw) as { items?: unknown };
    if (!Array.isArray(payload.items)) return [];
    const out: StoryThread[] = [];
    for (const item of payload.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (!isType(record.type) || !isStatus(record.status)) continue;
      const title = asString(record.title);
      if (title === "") continue;
      out.push({
        id: asString(record.id) === "" ? `thread-${randomUUID().slice(0, 8)}` : asString(record.id),
        title,
        type: record.type,
        status: record.status,
        book: asString(record.book) || undefined,
        openedChapter: asString(record.openedChapter) || undefined,
        plannedCloseChapter: asString(record.plannedCloseChapter) || undefined,
        closedChapter: asString(record.closedChapter) || undefined,
        description: asString(record.description) || undefined,
        evidence: Array.isArray(record.evidence)
          ? record.evidence.map(normalizeEvidence).filter((entry): entry is ThreadEvidence => entry !== null)
          : [],
        importance: typeof record.importance === "number" && Number.isFinite(record.importance) ? record.importance : 3,
        source: record.source === "manual" ? "manual" : "model",
        createdAt: typeof record.createdAt === "number" ? record.createdAt : 0,
        updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function savePersisted(realm: WorkspaceRealm, items: readonly StoryThread[]): Promise<void> {
  await writeJson(realm, THREADS_PATH, {
    schemaVersion: THREADS_SCHEMA_VERSION,
    items: items.map((item) => ({
      id: item.id,
      title: item.title,
      type: item.type,
      status: item.status,
      book: item.book,
      openedChapter: item.openedChapter,
      plannedCloseChapter: item.plannedCloseChapter,
      closedChapter: item.closedChapter,
      description: item.description,
      evidence: item.evidence.map((entry) => ({
        path: entry.path,
        line: entry.line,
        quote: entry.quote,
        anchorHash: entry.anchorHash
      })),
      importance: item.importance,
      source: item.source,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt
    }))
  });
}

function foreshadowBook(record: Record<string, unknown>): string {
  if (typeof record.book === "string" && record.book !== "") return record.book;
  if (typeof record.chapter === "string" && record.chapter.includes("/")) {
    return record.chapter.split("/").slice(0, -2).join("/");
  }
  return "";
}

async function loadForeshadowThreads(realm: WorkspaceRealm): Promise<StoryThread[]> {
  const raw = await readText(realm, ".oh-story/foreshadows.json");
  if (raw === null) return [];
  try {
    const payload = JSON.parse(raw) as { items?: unknown };
    if (!Array.isArray(payload.items)) return [];
    const out: StoryThread[] = [];
    for (const item of payload.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const title = asString(record.title);
      if (title === "") continue;
      const rawStatus = asString(record.status) || "planned";
      const status: ThreadStatus = rawStatus === "resolved" ? "closed" : rawStatus === "abandoned" ? "abandoned" : "open";
      const evidence: ThreadEvidence[] = [];
      if (Array.isArray(record.evidence)) {
        for (const entry of record.evidence) {
          if (typeof entry !== "object" || entry === null) continue;
          const source = entry as { path?: unknown; line?: unknown };
          if (typeof source.path !== "string" || source.path === "") continue;
          evidence.push({
            path: source.path,
            line: typeof source.line === "number" && Number.isFinite(source.line) ? source.line : 1,
            quote: ""
          });
        }
      }
      const updatedAt = typeof record.updatedAt === "number" ? record.updatedAt : 0;
      out.push({
        id: `foreshadow:${asString(record.id) || title}`,
        title: `${asString(record.id)} ${title}`.trim(),
        type: "suspense",
        status,
        book: foreshadowBook(record) || undefined,
        openedChapter: asString(record.chapter) || undefined,
        plannedCloseChapter: asString(record.plannedCloseChapter) || undefined,
        description: asString(record.description) || undefined,
        evidence,
        importance: typeof record.importance === "number" && Number.isFinite(record.importance) ? record.importance : 3,
        source: "foreshadow",
        createdAt: typeof record.createdAt === "number" ? record.createdAt : updatedAt,
        updatedAt,
        readOnly: true
      });
    }
    return out;
  } catch {
    return [];
  }
}

function sorted(items: readonly StoryThread[]): StoryThread[] {
  const rank = (status: ThreadStatus): number => status === "open" ? 0 : status === "abandoned" ? 1 : 2;
  return [...items].sort((left, right) =>
    rank(left.status) - rank(right.status)
    || right.importance - left.importance
    || right.updatedAt - left.updatedAt
  );
}

function matchesBook(item: StoryThread, book: string): boolean {
  if (book === "") return true;
  if (item.book === undefined || item.book === "") return false;
  return item.book === book || item.book.endsWith(`/${book}`) || book.endsWith(`/${item.book}`);
}

export async function listThreads(
  realm: WorkspaceRealm,
  options: { readonly status?: unknown; readonly book?: unknown } = {}
): Promise<ThreadsPayload> {
  const status = isStatus(options.status) ? options.status : undefined;
  const book = asString(options.book).trim().replaceAll("\\", "/");
  const rawItems = [...await loadPersisted(realm), ...await loadForeshadowThreads(realm)]
    .filter((item) => status === undefined || item.status === status)
    .filter((item) => matchesBook(item, book));
  const items: StoryThread[] = [];
  for (const item of rawItems) {
    const evidence: ThreadEvidence[] = [];
    for (const entry of item.evidence) {
      const resolved = await resolveAnchor(realm, {
        path: entry.path,
        quote: entry.quote,
        line: entry.line,
        hash: entry.anchorHash
      });
      evidence.push({ ...entry, line: resolved.line, status: resolved.status, resolvedPath: resolved.path });
    }
    items.push({ ...item, evidence });
  }
  return {
    schemaVersion: THREADS_SCHEMA_VERSION,
    directory: THREADS_DIR,
    items: sorted(items),
    totals: {
      open: items.filter((item) => item.status === "open").length,
      closed: items.filter((item) => item.status === "closed").length,
      abandoned: items.filter((item) => item.status === "abandoned").length
    }
  };
}

async function evidenceFor(realm: WorkspaceRealm, inputs: readonly ThreadEvidenceInput[]): Promise<ThreadEvidence[]> {
  const out: ThreadEvidence[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    const path = relativePath(input.path);
    const quote = input.quote.trim();
    if (quote === "" || quote.length > MAX_QUOTE) throw new Error(`证据引用必须非空且不超过 ${MAX_QUOTE} 字`);
    const key = `${path}\n${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = await readText(realm, path);
    if (text === null) throw new Error(`读不到证据文件：${path}`);
    const line = lineOf(text, quote);
    if (line === 0) throw new Error(`证据没有出现在 ${path} 里，必须逐字引用`);
    const anchor = captureAnchor(text, quote);
    out.push({ path, line, quote, anchorHash: anchor.contextHash, status: "current" });
  }
  if (out.length === 0) throw new Error("至少需要一条逐字证据");
  return out;
}

function normalizeInput(input: ThreadInput): { title: string; type: ThreadType; description: string | undefined; openedChapter: string | undefined; plannedCloseChapter: string | undefined; importance: number } {
  if (!isType(input.type)) throw new Error(`type 只能是 ${THREAD_TYPES.join("/")}`);
  const title = input.title.trim();
  if (title === "" || title.length > MAX_TITLE) throw new Error(`title 必须非空且不超过 ${MAX_TITLE} 字`);
  const description = input.description?.trim();
  if (description !== undefined && description.length > MAX_DESCRIPTION) throw new Error(`description 不能超过 ${MAX_DESCRIPTION} 字`);
  const openedChapter = input.openedChapter?.trim();
  const plannedCloseChapter = input.plannedCloseChapter?.trim();
  if ((openedChapter?.length ?? 0) > MAX_CHAPTER || (plannedCloseChapter?.length ?? 0) > MAX_CHAPTER) throw new Error(`章节标注不能超过 ${MAX_CHAPTER} 字`);
  const importance = input.importance === undefined ? 3 : Math.min(5, Math.max(1, Math.round(input.importance)));
  return {
    title,
    type: input.type,
    description: description === "" ? undefined : description,
    openedChapter: openedChapter === "" ? undefined : openedChapter,
    plannedCloseChapter: plannedCloseChapter === "" ? undefined : plannedCloseChapter,
    importance
  };
}

export async function submitThreads(
  realm: WorkspaceRealm,
  inputs: readonly ThreadInput[],
  bookInput?: unknown
): Promise<{ readonly created: number; readonly updated: number; readonly items: readonly StoryThread[] }> {
  if (inputs.length === 0) throw new Error("items 不能为空");
  if (inputs.length > MAX_INPUTS) throw new Error(`一次最多提交 ${MAX_INPUTS} 条线索`);
  const book = asString(bookInput).trim() === "" ? undefined : relativePath(bookInput);
  const existing = await loadPersisted(realm);
  let items = [...existing];
  let created = 0;
  let updated = 0;
  for (const input of inputs) {
    const normalized = normalizeInput(input);
    const evidence = await evidenceFor(realm, input.evidence);
    const index = items.findIndex((item) =>
      item.title === normalized.title && item.type === normalized.type && (item.book ?? "") === (book ?? "")
    );
    const now = Date.now();
    if (index >= 0) {
      const before = items[index]!;
      const mergedEvidence = [...before.evidence];
      for (const entry of evidence) {
        if (!mergedEvidence.some((current) => current.path === entry.path && current.quote === entry.quote)) mergedEvidence.push(entry);
      }
      items[index] = {
        ...before,
        ...normalized,
        book,
        evidence: mergedEvidence,
        updatedAt: now
      };
      updated += 1;
    } else {
      items.push({
        id: `thread-${randomUUID().slice(0, 8)}`,
        ...normalized,
        status: "open",
        book,
        evidence,
        source: "model",
        createdAt: now,
        updatedAt: now
      });
      created += 1;
    }
  }
  if (items.length > MAX_THREADS) items = items.slice(items.length - MAX_THREADS);
  await savePersisted(realm, items);
  return { created, updated, items: sorted(items) };
}

export async function closeThread(
  realm: WorkspaceRealm,
  input: { readonly id: unknown; readonly chapter?: unknown; readonly confirm: unknown }
): Promise<{ readonly closed: boolean; readonly id: string }> {
  if (input.confirm !== true) throw new Error("关闭线索需要 confirm: true");
  const id = asString(input.id);
  if (id === "") throw new Error("id 不能为空");
  if (id.startsWith("foreshadow:")) throw new Error("伏笔线索是只读投影，请到伏笔面板改状态");
  const chapter = asString(input.chapter).trim();
  const items = await loadPersisted(realm);
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw new Error(`没有找到线索：${id}`);
  const before = items[index]!;
  items[index] = {
    ...before,
    status: "closed",
    closedChapter: chapter === "" ? before.closedChapter : chapter,
    updatedAt: Date.now()
  };
  await savePersisted(realm, items);
  return { closed: true, id };
}
