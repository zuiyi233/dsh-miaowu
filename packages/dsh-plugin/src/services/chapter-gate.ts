/**
 * 章节门禁：只读判定本章能否“标完成”。block 只用于 P1、证据失效与追踪断裂；
 * 其余一律 warn；作者可用 confirm + reason 覆盖，覆盖写 .oh-story/gates/overrides.jsonl。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { buildCreativeIndex } from "./creative-index.js";
import { loadForeshadows, overdueReminders, selectReminders } from "./foreshadows.js";
import { readSemanticReview } from "./semantic-review.js";
import { pendingForeshadowItems } from "./auto-review.js";
import {
  CHAPTER_GATE_SCHEMA_VERSION,
  type ChapterGateBookPayload,
  type ChapterGateOverride,
  type ChapterGatePayload,
  type ChapterGateReason
} from "./chapter-gate-contract.js";

const MAX_FILE_BYTES = 512 * 1024;
const OVERRIDE_FILE = ".oh-story/gates/overrides.jsonl";

export function ordinalOf(name: string): number | null {
  const match = name.match(/第\s*(\d+)\s*章/u);
  return match ? Number(match[1]) : null;
}

export async function listNames(realm: WorkspaceRealm, path: string): Promise<string[]> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    return (await realm.fs.listDir(target)).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

export async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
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

export async function resolveChapterPath(realm: WorkspaceRealm, book: string, chapter: number): Promise<string | null> {
  const names = (await listNames(realm, `${book}/正文`)).filter((name) => name.endsWith(".md"));
  const match = names.find((name) => ordinalOf(name) === chapter);
  return match === undefined ? null : `${book}/正文/${match}`;
}

async function loadOverrides(realm: WorkspaceRealm, chapterPath: string): Promise<ChapterGateOverride[]> {
  const raw = await readText(realm, OVERRIDE_FILE);
  if (raw === null) return [];
  const found: ChapterGateOverride[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    if (line.trim() === "") continue;
    try {
      const record = JSON.parse(line) as { chapterPath?: unknown; reason?: unknown; at?: unknown };
      if (record.chapterPath === chapterPath && typeof record.reason === "string" && typeof record.at === "string") {
        found.push({ reason: record.reason, at: record.at });
      }
    } catch {
      // 坏行跳过。
    }
  }
  return found;
}

async function trackingChapter(realm: WorkspaceRealm, book: string): Promise<number | null> {
  const raw = await readText(realm, `${book}/追踪/_tracking-state.json`);
  if (raw === null) return null;
  try {
    const payload = JSON.parse(raw) as { last_committed_chapter?: unknown };
    return typeof payload.last_committed_chapter === "number" ? payload.last_committed_chapter : null;
  } catch {
    return null;
  }
}

export async function buildChapterGate(
  realm: WorkspaceRealm,
  input: { readonly book: string; readonly chapter: number },
  options: { readonly skipBenchmark?: boolean } = {}
): Promise<ChapterGatePayload> {
  const book = input.book.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  const chapter = input.chapter;
  if (book === "" || !Number.isInteger(chapter) || chapter < 1) throw new Error("book 与 chapter 都必须有效");
  const chapterPath = await resolveChapterPath(realm, book, chapter);
  const checkedAt = new Date().toISOString();
  const reasons: ChapterGateReason[] = [];
  if (chapterPath === null) {
    reasons.push({ code: "chapter-missing", severity: "block", message: `没有找到第 ${String(chapter)} 章的正文文件。` });
  } else {
    const record = await readSemanticReview(realm, "consistency", chapterPath);
    if (record === null) {
      reasons.push({ code: "semantic-missing", severity: "warn", message: "本章还没有提交语义审阅。", path: chapterPath });
    } else {
      for (const finding of record.findings) {
        if (finding.status !== "open" && finding.status !== "regressed") continue;
        if (finding.level === "P1") {
          reasons.push({
            code: "p1-open",
            severity: "block",
            message: `${finding.status === "regressed" ? "复发" : "待处理"} P1：${finding.message}`,
            path: finding.anchorPath ?? record.target,
            line: finding.line
          });
        } else if (finding.anchorStatus === "stale") {
          reasons.push({
            code: "anchor-stale",
            severity: "warn",
            message: `证据失效：${finding.message}`,
            path: finding.anchorPath ?? record.target,
            line: finding.line
          });
        } else {
          reasons.push({
            code: "p2-open",
            severity: "warn",
            message: `${finding.level}：${finding.message}`,
            path: finding.anchorPath ?? record.target,
            line: finding.line
          });
        }
      }
    }

    const committed = await trackingChapter(realm, book);
    if (committed === null) {
      reasons.push({ code: "tracking-missing", severity: "block", message: "没有 追踪/_tracking-state.json。" });
    } else if (committed < chapter) {
      reasons.push({ code: "tracking-behind", severity: "block", message: `追踪只提交到第 ${String(committed)} 章。` });
    }

    const foreshadows = await loadForeshadows(realm, 2 * 1024 * 1024);
    const due = selectReminders(foreshadows, book, `第${String(chapter)}章`);
    if (due.length > 0) {
      reasons.push({ code: "foreshadow-due", severity: "warn", message: `${String(due.length)} 条伏笔计划在本章回收，还没有判断。` });
    }
    const overdue = overdueReminders(foreshadows, `第${String(chapter)}章`, book);
    if (overdue.length > 0) {
      reasons.push({ code: "foreshadow-overdue", severity: "warn", message: `${String(overdue.length)} 条伏笔已经逾期。` });
    }
    const pending = await pendingForeshadowItems(realm, chapterPath);
    if (pending.length > 0 && due.length === 0) {
      reasons.push({ code: "foreshadow-due", severity: "warn", message: `${String(pending.length)} 条伏笔待语义核对。`, path: chapterPath });
    }

    if (options.skipBenchmark !== true) {
      try {
        const index = await buildCreativeIndex(realm);
        const entry = index.books.find((item) => item.name === book || book.endsWith(`/${item.name}`));
        if (entry?.benchmark?.stale === true) {
          reasons.push({ code: "benchmark-stale", severity: "warn", message: "本书的主对标依据已过期。" });
        }
      } catch (error) {
        console.error("[oh-story-gate] 创作索引读取失败:", error);
      }
    }
  }

  const computed = reasons.some((reason) => reason.severity === "block") ? "block" : reasons.length > 0 ? "warn" : "pass";
  const overrides = chapterPath === null ? [] : await loadOverrides(realm, chapterPath);
  const override = overrides.at(-1);
  const overridden = computed === "block" && override !== undefined;
  const status = overridden ? "warn" : computed;
  if (overridden && override !== undefined) {
    reasons.push({ code: "author-override", severity: "warn", message: `作者覆盖：${override.reason}`, path: chapterPath ?? undefined });
  }
  return {
    schemaVersion: CHAPTER_GATE_SCHEMA_VERSION,
    checkedAt,
    book,
    chapter,
    chapterPath,
    status,
    overridden,
    override,
    overrides,
    reasons
  };
}

export async function buildBookGate(realm: WorkspaceRealm, bookInput: string): Promise<ChapterGateBookPayload> {
  const book = String(bookInput ?? "").trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  if (book === "") throw new Error("book 必须非空");
  const names = (await listNames(realm, `${book}/正文`)).filter((name) => name.endsWith(".md"));
  const chapters: ChapterGateBookPayload["chapters"][number][] = [];
  let pass = 0;
  let warn = 0;
  let block = 0;
  for (const name of names.sort((left, right) => (ordinalOf(left) ?? 0) - (ordinalOf(right) ?? 0)).slice(0, 500)) {
    const chapter = ordinalOf(name);
    if (chapter === null) continue;
    const gate = await buildChapterGate(realm, { book, chapter }, { skipBenchmark: true });
    chapters.push({ chapter, chapterPath: gate.chapterPath ?? `${book}/正文/${name}`, status: gate.status, reasons: gate.reasons.length });
    if (gate.status === "pass") pass += 1;
    else if (gate.status === "warn") warn += 1;
    else block += 1;
  }
  return {
    schemaVersion: CHAPTER_GATE_SCHEMA_VERSION,
    checkedAt: new Date().toISOString(),
    book,
    status: block > 0 ? "block" : warn > 0 ? "warn" : "pass",
    chapters,
    counts: { pass, warn, block }
  };
}

export async function recordGateOverride(
  realm: WorkspaceRealm,
  input: { readonly book: string; readonly chapter: number; readonly reason: string; readonly confirm: boolean }
): Promise<ChapterGatePayload> {
  if (input.confirm !== true) throw new Error("覆盖门禁需要 confirm: true");
  const reason = input.reason.trim();
  if (reason === "" || reason.length > 300) throw new Error("覆盖原因必须非空且不超过 300 字");
  const gate = await buildChapterGate(realm, { book: input.book, chapter: input.chapter });
  if (gate.chapterPath === null) throw new Error("没有本章正文，不能覆盖门禁");
  const line = JSON.stringify({ chapterPath: gate.chapterPath, book: gate.book, chapter: gate.chapter, reason, at: new Date().toISOString() });
  const target = await realm.fs.resolve(OVERRIDE_FILE, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error(`${OVERRIDE_FILE} 不在工作区内`);
  const existing = await readText(realm, OVERRIDE_FILE);
  await realm.fs.writeText(
    target,
    `${existing === null ? "" : `${existing.replace(/\n?$/u, "\n")}`}${line}\n`,
    undefined,
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session })
  );
  return buildChapterGate(realm, { book: input.book, chapter: input.chapter });
}
