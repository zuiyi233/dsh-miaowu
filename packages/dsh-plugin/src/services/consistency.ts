/**
 * 一致性检查编排：定位当前书 → 构建设定/追踪索引 → 选章 → 跑规则 → 过滤忽略项。
 *
 * GET 路径零写入；只有显式 snooze 才写工作区内的
 * `.oh-story/consistency-snooze.json`（schemaVersion 1）。
 * 设定缺失、追踪损坏、章节不可读都降级为空报告 + skipped，不返回 500。
 */
import { createHash } from "node:crypto";
import type { FsVersion } from "@deepseek-ai/dsh-fs";
import type { WorkspaceRealm } from "../workspace-route.js";
import {
  mapFsError,
  readVersionedFile,
  WorkspaceHttpError
} from "../workspace-route.js";
import {
  CONSISTENCY_RULESET_VERSION,
  CONSISTENCY_SCHEMA_VERSION,
  type ConsistencyCheckOptions,
  type ConsistencyChapter,
  type ConsistencyException,
  type ConsistencyFinding,
  type ConsistencyReport,
  type ConsistencySnoozeInput,
  type ConsistencySnoozeResult
} from "./consistency-contract.js";
import {
  CONSISTENCY_DEFAULT_MAX_BYTES,
  basenameOf,
  detectConsistencyBook,
  listConsistencyChapters,
  loadConsistencyIndex,
  readWorkspaceText,
  selectConsistencyChapter,
  type ConsistencyChapterFile
} from "./consistency-index.js";
import { runConsistencyRules } from "./consistency-rules.js";
import { listStateLedger } from "./state-ledger.js";
import { runStateLedgerRules } from "./state-ledger-rules.js";

export const CONSISTENCY_SNOOZE_FILE = ".oh-story/consistency-snooze.json";
export const CONSISTENCY_EXCEPTIONS_FILE = ".oh-story/consistency-exceptions.json";
export const CONSISTENCY_SNOOZE_SCHEMA_VERSION = 1;
const SNOOZE_MAX_ITEMS = 2_000;
const FINGERPRINT_MAX_LENGTH = 200;

export interface ConsistencySnoozeRecord {
  readonly fingerprint: string;
  readonly chapterPath: string;
  readonly createdAt: string;
  readonly untilChapter: number | undefined;
  readonly untilMs: number | undefined;
}

interface ConsistencySnoozeFile {
  readonly schemaVersion: 1;
  readonly updatedAt: string;
  readonly items: readonly ConsistencySnoozeRecord[];
}

interface SnoozeLoad {
  readonly records: readonly ConsistencySnoozeRecord[];
  readonly skipped: readonly string[];
  readonly corrupt: boolean;
  /** 读取时的文件版本；缺失（首次创建）时为 undefined，用于 CAS 写入。 */
  readonly version: FsVersion | undefined;
}

type SnoozeFileRead =
  | { readonly state: "content"; readonly content: string; readonly version: FsVersion }
  | { readonly state: "missing" }
  | { readonly state: "skipped"; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeWorkspacePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/u.test(path)) return false;
  return !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

function toReportChapter(chapter: ConsistencyChapterFile): ConsistencyChapter {
  return { path: chapter.path, ordinal: chapter.ordinal, title: chapter.title };
}

function asSnoozeRecord(value: unknown): ConsistencySnoozeRecord | undefined {
  if (!isRecord(value)) return undefined;
  const fingerprint = typeof value["fingerprint"] === "string" ? value["fingerprint"].trim() : "";
  if (fingerprint === "" || fingerprint.length > FINGERPRINT_MAX_LENGTH) return undefined;
  const chapterPath = typeof value["chapterPath"] === "string" ? value["chapterPath"] : "";
  if (!safeWorkspacePath(chapterPath)) return undefined;
  const rawChapter = value["untilChapter"];
  const rawMs = value["untilMs"];
  if (rawChapter !== undefined && (typeof rawChapter !== "number" || !Number.isSafeInteger(rawChapter) || rawChapter < 0)) {
    return undefined;
  }
  if (rawMs !== undefined && (typeof rawMs !== "number" || !Number.isFinite(rawMs))) return undefined;
  const createdAt = typeof value["createdAt"] === "string" && value["createdAt"] !== ""
    ? value["createdAt"]
    : new Date(0).toISOString();
  return {
    fingerprint,
    chapterPath,
    createdAt,
    untilChapter: rawChapter === undefined ? undefined : rawChapter,
    untilMs: rawMs === undefined ? undefined : rawMs
  };
}

/** 读取忽略记录并保留版本号；读取与版本必须来自同一快照（readVersionedFile 已重试）。 */
async function readSnoozeFile(realm: WorkspaceRealm, maxBytes: number): Promise<SnoozeFileRead> {
  let target;
  try {
    target = await realm.fs.resolve(CONSISTENCY_SNOOZE_FILE, { cwd: realm.cwd });
  } catch {
    return { state: "skipped", reason: "路径无法解析" };
  }
  if (!realm.fs.contains(realm.root, target)) return { state: "missing" };
  try {
    const file = await readVersionedFile(realm.fs, target, maxBytes);
    return { state: "content", content: file.content, version: file.version };
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      if (error.status === 404) return { state: "missing" };
      if (error.status === 413) return { state: "skipped", reason: `超过 ${String(maxBytes)} 字节上限` };
      if (error.status === 415) return { state: "skipped", reason: "不是普通文件或不是有效的 UTF-8 文本" };
      return { state: "skipped", reason: "文件正在被修改" };
    }
    return { state: "skipped", reason: "读取失败" };
  }
}

async function loadSnoozes(realm: WorkspaceRealm, maxBytes: number): Promise<SnoozeLoad> {
  const read = await readSnoozeFile(realm, maxBytes);
  if (read.state === "missing") return { records: [], skipped: [], corrupt: false, version: undefined };
  if (read.state === "skipped") {
    return {
      records: [],
      skipped: [`忽略记录无法读取（${read.reason}），已按无忽略记录继续。`],
      corrupt: true,
      version: undefined
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(read.content) as unknown;
  } catch {
    return {
      records: [],
      skipped: ["忽略记录 .oh-story/consistency-snooze.json 不是合法 JSON，已按无忽略记录继续。"],
      corrupt: true,
      version: read.version
    };
  }
  if (!isRecord(value) || !Array.isArray(value["items"])) {
    return {
      records: [],
      skipped: ["忽略记录 .oh-story/consistency-snooze.json 结构不合法，已按无忽略记录继续。"],
      corrupt: true,
      version: read.version
    };
  }
  if (value["schemaVersion"] !== CONSISTENCY_SNOOZE_SCHEMA_VERSION) {
    return {
      records: [],
      skipped: ["忽略记录 schemaVersion 不是 1，已按无忽略记录继续。"],
      corrupt: true,
      version: read.version
    };
  }
  const records: ConsistencySnoozeRecord[] = [];
  let dropped = 0;
  for (const item of value["items"]) {
    const record = asSnoozeRecord(item);
    if (record === undefined) dropped += 1;
    else records.push(record);
  }
  return {
    records,
    skipped: dropped === 0 ? [] : [`忽略记录中有 ${String(dropped)} 条结构不合法，已跳过。`],
    corrupt: false,
    version: read.version
  };
}

function isSnoozed(
  record: ConsistencySnoozeRecord,
  finding: ConsistencyFinding,
  chapter: ConsistencyChapter,
  now: number
): boolean {
  if (record.fingerprint !== finding.id) return false;
  if (record.chapterPath !== chapter.path) return false;
  if (record.untilChapter !== undefined && chapter.ordinal !== null && chapter.ordinal > record.untilChapter) {
    return false;
  }
  if (record.untilMs !== undefined && now > record.untilMs) return false;
  return true;
}

function counts(findings: readonly ConsistencyFinding[], snoozed: number): ConsistencyReport["counts"] {
  return {
    P1: findings.filter((finding) => finding.level === "P1").length,
    P2: findings.filter((finding) => finding.level === "P2").length,
    snoozed
  };
}

export async function checkConsistency(
  realm: WorkspaceRealm,
  options: ConsistencyCheckOptions = {}
): Promise<ConsistencyReport> {
  const maxBytes = options.maxBytes ?? CONSISTENCY_DEFAULT_MAX_BYTES;
  const detection = await detectConsistencyBook(realm);
  const index = await loadConsistencyIndex(realm, detection.root, { maxBytes });
  const chapters = await listConsistencyChapters(realm, detection.root);
  const selected = selectConsistencyChapter(
    chapters,
    options.chapter,
    index.tracking?.lastChapter ?? null
  );
  const skipped = [...index.skipped];
  let findings: ConsistencyFinding[] = [];
  let snoozedCount = 0;

  if (chapters.length === 0) {
    skipped.push("没有找到章节文件（正文/第N章*.md），没有可检查的正文。");
  } else if (selected === null) {
    skipped.push("没有选出可检查的章节。");
  } else {
    const read = await readWorkspaceText(realm, selected.path, maxBytes);
    if (read.kind === "content") {
      const result = runConsistencyRules({
        chapterPath: selected.path,
        chapterText: read.content,
        chapterOrdinal: selected.ordinal,
        index
      });
      const ledgerBook = detection.root === "" ? basenameOf(realm.cwd) : detection.root;
      const ledger = await listStateLedger(realm, ledgerBook);
      const exceptions = await loadExceptions(realm, maxBytes);
      skipped.push(...exceptions.skipped);
      const ledgerResult = runStateLedgerRules({
        chapterPath: selected.path,
        chapterText: read.content,
        ledger,
        exceptions: exceptions.records
      });
      const seen = new Set<string>();
      findings = [...result.findings, ...ledgerResult.findings].filter((finding) => {
        if (seen.has(finding.id)) return false;
        seen.add(finding.id);
        return true;
      });
      skipped.push(...result.skipped, ...ledgerResult.skipped);
    } else {
      const reason = read.kind === "missing" ? "文件不存在" : read.reason;
      skipped.push(`章节无法读取：${selected.path}（${reason}），本章跳过。`);
    }

    const snoozes = await loadSnoozes(realm, maxBytes);
    skipped.push(...snoozes.skipped);
    const chapter: ConsistencyChapter = toReportChapter(selected);
    const now = Date.now();
    const kept = findings.filter((finding) => !snoozes.records.some((record) => isSnoozed(record, finding, chapter, now)));
    snoozedCount = findings.length - kept.length;
    findings = kept;
  }

  const uniqueSkipped = [...new Set(skipped)];
  const reportChapter = selected === null ? null : toReportChapter(selected);
  return {
    schemaVersion: CONSISTENCY_SCHEMA_VERSION,
    rulesetVersion: CONSISTENCY_RULESET_VERSION,
    generatedAt: new Date().toISOString(),
    readOnly: true,
    book: {
      title: index.title,
      root: index.root,
      settingFiles: index.settingFiles,
      entities: index.entities.length,
      relations: index.relationCount,
      timeline: index.tracking?.events.length ?? 0,
      trackingStateRevision: index.tracking?.stateRevision ?? null,
      trackingLastChapter: index.tracking?.lastChapter ?? null
    },
    chapter: reportChapter,
    chapters: chapters.map(toReportChapter),
    findings,
    counts: counts(findings, snoozedCount),
    skipped: uniqueSkipped
  };
}

function validateSnoozeInput(input: ConsistencySnoozeInput): void {
  const fingerprint = input.fingerprint.trim();
  if (fingerprint === "" || fingerprint.length > FINGERPRINT_MAX_LENGTH) {
    throw new WorkspaceHttpError(400, `fingerprint 必须是 1-${String(FINGERPRINT_MAX_LENGTH)} 个字符的字符串。`);
  }
  if (!safeWorkspacePath(input.chapterPath)) {
    throw new WorkspaceHttpError(400, "chapterPath 必须是工作区内的相对路径。");
  }
  if (input.untilChapter !== undefined
    && (!Number.isSafeInteger(input.untilChapter) || input.untilChapter < 0)) {
    throw new WorkspaceHttpError(400, "untilChapter 必须是非负整数。");
  }
  if (input.untilMs !== undefined && !Number.isFinite(input.untilMs)) {
    throw new WorkspaceHttpError(400, "untilMs 必须是有限数字。");
  }
}

async function loadExceptions(realm: WorkspaceRealm, maxBytes: number): Promise<{ records: ConsistencyException[]; skipped: string[] }> {
  const read = await readWorkspaceText(realm, CONSISTENCY_EXCEPTIONS_FILE, maxBytes);
  if (read.kind === "missing") return { records: [], skipped: [] };
  if (read.kind !== "content") return { records: [], skipped: [`一致性例外无法读取（${read.reason}），已按无例外继续。`] };
  try {
    const value = JSON.parse(read.content) as { items?: unknown };
    if (!Array.isArray(value.items)) return { records: [], skipped: ["一致性例外结构不合法，已按无例外继续。"] };
    const records: ConsistencyException[] = [];
    for (const item of value.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.chapterPath !== "string" || typeof record.quote !== "string" || typeof record.reason !== "string") continue;
      records.push({
        id: typeof record.id === "string" ? record.id : createHash("sha256").update(`${record.chapterPath}
${record.quote}`).digest("hex").slice(0, 16),
        chapterPath: record.chapterPath,
        quote: record.quote,
        reason: record.reason,
        createdAt: typeof record.createdAt === "string" ? record.createdAt : ""
      });
    }
    return { records, skipped: [] };
  } catch {
    return { records: [], skipped: ["一致性例外不是合法 JSON，已按无例外继续。"] };
  }
}

export async function listConsistencyExceptions(realm: WorkspaceRealm, maxBytes: number = CONSISTENCY_DEFAULT_MAX_BYTES): Promise<ConsistencyException[]> {
  return (await loadExceptions(realm, maxBytes)).records;
}

export async function addConsistencyException(
  realm: WorkspaceRealm,
  input: { readonly chapterPath: unknown; readonly quote: unknown; readonly reason: unknown; readonly confirm: unknown },
  maxBytes: number = CONSISTENCY_DEFAULT_MAX_BYTES
): Promise<{ readonly added: boolean; readonly total: number }> {
  if (input.confirm !== true) throw new WorkspaceHttpError(400, "登记一致性例外需要显式确认（confirm: true）。");
  const chapterPath = typeof input.chapterPath === "string" ? input.chapterPath.trim() : "";
  const quote = typeof input.quote === "string" ? input.quote.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (chapterPath === "" || !safeWorkspacePath(chapterPath)) throw new WorkspaceHttpError(400, "chapterPath 必须是工作区相对路径。");
  if (quote === "" || quote.length > 200) throw new WorkspaceHttpError(400, "quote 必须非空且不超过 200 字。");
  if (reason === "" || reason.length > 300) throw new WorkspaceHttpError(400, "reason 必须非空且不超过 300 字。");
  const chapter = await readWorkspaceText(realm, chapterPath, maxBytes);
  if (chapter.kind !== "content" || !chapter.content.includes(quote)) throw new WorkspaceHttpError(400, "quote 没有出现在目标章节里，必须逐字引用。");
  const loaded = await loadExceptions(realm, maxBytes);
  if (loaded.records.some((record) => record.chapterPath === chapterPath && record.quote === quote)) {
    return { added: false, total: loaded.records.length };
  }
  const record: ConsistencyException = {
    id: createHash("sha256").update(`${chapterPath}
${quote}`).digest("hex").slice(0, 16),
    chapterPath, quote, reason, createdAt: new Date().toISOString()
  };
  const target = await realm.fs.resolve(CONSISTENCY_EXCEPTIONS_FILE, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new WorkspaceHttpError(403, "例外文件路径离开了工作区。");
  const items = [...loaded.records, record].slice(-500);
  await realm.fs.writeText(
    target,
    `${JSON.stringify({ schemaVersion: CONSISTENCY_SCHEMA_VERSION, updatedAt: new Date().toISOString(), items }, null, 2)}
`,
    undefined,
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session })
  );
  return { added: true, total: items.length };
}

export async function snoozeConsistencyFinding(
  realm: WorkspaceRealm,
  input: ConsistencySnoozeInput,
  maxBytes: number = CONSISTENCY_DEFAULT_MAX_BYTES
): Promise<ConsistencySnoozeResult> {
  validateSnoozeInput(input);
  const loaded = await loadSnoozes(realm, maxBytes);
  if (loaded.corrupt) {
    throw new WorkspaceHttpError(
      409,
      "忽略记录 .oh-story/consistency-snooze.json 已损坏，为避免覆盖数据，请先修复或删除该文件。"
    );
  }
  const fingerprint = input.fingerprint.trim();
  const existing = loaded.records.find((record) => record.fingerprint === fingerprint);
  if (existing !== undefined) {
    return { path: CONSISTENCY_SNOOZE_FILE, added: false, total: loaded.records.length };
  }
  const record: ConsistencySnoozeRecord = {
    fingerprint,
    chapterPath: input.chapterPath,
    createdAt: new Date().toISOString(),
    untilChapter: input.untilChapter,
    untilMs: input.untilMs
  };
  const items = [...loaded.records, record].slice(-SNOOZE_MAX_ITEMS);
  const payload: ConsistencySnoozeFile = {
    schemaVersion: CONSISTENCY_SNOOZE_SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
    items
  };
  let target;
  try {
    target = await realm.fs.resolve(CONSISTENCY_SNOOZE_FILE, { cwd: realm.cwd });
  } catch {
    throw new WorkspaceHttpError(500, "无法解析忽略记录路径。");
  }
  if (!realm.fs.contains(realm.root, target)) {
    throw new WorkspaceHttpError(403, "忽略记录路径离开了工作区。");
  }
  try {
    await realm.fs.writeText(
      target,
      `${JSON.stringify(payload, null, 2)}\n`,
      loaded.version === undefined
        ? { kind: "createIfAbsent" }
        : { kind: "replaceIfVersion", version: loaded.version },
      undefined,
      realm.sandboxPolicy.resolve({ session: realm.agent.session })
    );
  } catch (error) {
    const mapped = mapFsError(error);
    if (mapped !== undefined) {
      // 读取后文件被其他操作改写（或并发创建）时固定 409，让客户端重读后重试。
      if (mapped.status === 412) {
        throw new WorkspaceHttpError(409, "忽略记录已被其他操作修改，请重试。");
      }
      throw mapped;
    }
    // 未知错误只回固定文案：Node fs 的错误原文可能带工作区绝对路径。
    throw new WorkspaceHttpError(500, "写入忽略记录失败。");
  }
  return { path: CONSISTENCY_SNOOZE_FILE, added: true, total: items.length };
}
