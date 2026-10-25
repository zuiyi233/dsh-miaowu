import { open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import {
  FLEET_BACKUP_STALE_DAYS,
  FLEET_MAX_CHAPTERS,
  type FleetIssue,
  type FleetIssueLevel,
  type FleetWorkspaceSummary,
} from "./fleet-contract.js";

/**
 * Read-only scanner for one registered workspace root.
 *
 * The fleet never uses the DSH sandboxed `ctx.fs` (a fleet crosses workspace
 * fences on purpose) and never writes anything. Every read is first resolved
 * with `realpath` and checked against the registered root, so a symlink cannot
 * pull content from outside the workspace. Only known metadata files and the
 * names of `正文/` Markdown files are inspected; prose content is never read.
 */

const SHELF_PATH = ".oh-story/shelf.json";
const RUNS_PATH = ".oh-story/tasks/runs.json";
const CANDIDATES_PATH = ".oh-story/tasks/candidates.json";
const BACKUP_DIR = ".oh-story/backup";
const INDEX_META_PATH = ".oh-story/index/meta.json";
const TRACKING_PATH = "追踪/_tracking-state.json";
const STORY_DIRECTORY = "正文";
const TRACKING_DIRECTORY = "追踪";
const METADATA_MAX_BYTES = 4 * 1024 * 1024;
const TASKS_MAX_BYTES = 2 * 1024 * 1024;
const DAY_MS = 86_400_000;
const BOOK_NAME_MAX_LENGTH = 128;
/** Upper bound on root-level directory probes, matching continuity's root scan. */
const BOOK_CANDIDATE_LIMIT = 200;
/** Bounds per-book tracking probes so one huge library cannot stall the fleet. */
const TRACKING_BOOK_LIMIT = 20;
const WORK_KINDS: ReadonlySet<string> = new Set(["novel", "drama", "game", "video"]);
const STORY_DIRECTORIES = ["正文", "大纲", "设定", "追踪", "对标", "参考资料"] as const;
const BOOK_MARKERS = ["正文", "追踪"] as const;
const BOOK_MARKER_SET: ReadonlySet<string> = new Set(BOOK_MARKERS);
const RESERVED_ROOT_DIRECTORIES: ReadonlySet<string> = new Set([
  ...STORY_DIRECTORIES,
  "有声剧",
  "输入",
  "项目开发",
  "设定集",
  "剧集",
  "交付",
  "创作者决策",
  "审查",
  "game-adaptations",
  "video-recaps",
]);
const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set(["pending", "running", "awaiting_user"]);
const BACKUP_NAME = /^(?:bundle|snapshot|full)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/u;

/** Minimal structural view of `node:fs/promises` types; tests supply a stub. */
export interface FleetStats {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface FleetDirent {
  readonly name: string;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

export interface FleetFileSystem {
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<FleetStats>;
  readdir(path: string): Promise<readonly FleetDirent[]>;
  /** Read UTF-8 text, rejecting files larger than `maxBytes`. */
  readText(path: string, maxBytes: number): Promise<string>;
}

export interface FleetWorkspaceRoot {
  readonly id: string;
  readonly title: string;
  readonly rootLabel: string;
  /** Absolute workspace directory from the registry. Never returned to clients. */
  readonly path: string;
}

export interface FleetScanOptions {
  readonly now?: number;
  readonly fileSystem?: FleetFileSystem;
  readonly maxChapters?: number;
}

export class FleetWorkspaceUnreadableError extends Error {
  constructor() {
    super("fleet workspace root is unreadable");
    this.name = "FleetWorkspaceUnreadableError";
  }
}

export const nodeFleetFileSystem: FleetFileSystem = {
  realpath: (path) => realpath(path),
  stat: (path) => stat(path),
  readdir: (path) => readdir(path, { withFileTypes: true }),
  readText: async (path, maxBytes) => {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes + 1, 0);
      if (bytesRead > maxBytes) throw new Error("FLEET_FILE_TOO_LARGE");
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  },
};

/** True when `candidate` is `root` itself or lives below it (no traversal). */
export function isContained(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  if (rel === "") return true;
  if (isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${sep}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function errorCode(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  return typeof error["code"] === "string" ? error["code"] : undefined;
}

function isMissingError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

function parseJsonText(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

type ReadFailure = { readonly state: "absent" | "unreadable" | "invalid" };
type TextRead = { readonly state: "ok"; readonly text: string } | ReadFailure;
type JsonRead = { readonly state: "ok"; readonly value: unknown } | ReadFailure;
type DirectoryRead = { readonly state: "ok"; readonly real: string } | { readonly state: "absent" | "unreadable" };

async function readTextFile(
  fs: FleetFileSystem,
  rootReal: string,
  segments: readonly string[],
  maxBytes: number
): Promise<TextRead> {
  const absolute = join(rootReal, ...segments);
  let real: string;
  try {
    real = await fs.realpath(absolute);
  } catch (error) {
    return { state: isMissingError(error) ? "absent" : "unreadable" };
  }
  if (!isContained(rootReal, real)) return { state: "unreadable" };
  let info: FleetStats;
  try {
    info = await fs.stat(real);
  } catch {
    return { state: "unreadable" };
  }
  if (!info.isFile()) return { state: "unreadable" };
  if (info.size > maxBytes) return { state: "unreadable" };
  try {
    return { state: "ok", text: await fs.readText(real, maxBytes) };
  } catch {
    return { state: "unreadable" };
  }
}

async function readJsonFile(
  fs: FleetFileSystem,
  rootReal: string,
  segments: readonly string[],
  maxBytes: number
): Promise<JsonRead> {
  const read = await readTextFile(fs, rootReal, segments, maxBytes);
  if (read.state !== "ok") return read;
  const parsed = parseJsonText(read.text);
  return parsed.ok ? { state: "ok", value: parsed.value } : { state: "invalid" };
}

async function resolveDirectory(
  fs: FleetFileSystem,
  rootReal: string,
  absolute: string
): Promise<DirectoryRead> {
  let real: string;
  try {
    real = await fs.realpath(absolute);
  } catch (error) {
    return { state: isMissingError(error) ? "absent" : "unreadable" };
  }
  if (!isContained(rootReal, real)) return { state: "unreadable" };
  let info: FleetStats;
  try {
    info = await fs.stat(real);
  } catch {
    return { state: "unreadable" };
  }
  return info.isDirectory() ? { state: "ok", real } : { state: "absent" };
}

function isBookName(name: string): boolean {
  return name !== ""
    && name !== "."
    && name !== ".."
    && !name.startsWith(".")
    && name.length <= BOOK_NAME_MAX_LENGTH
    && !RESERVED_ROOT_DIRECTORIES.has(name);
}

/**
 * Book discovery mirrors `workspace-route.ts`: a strong marker (a `正文/` or
 * `追踪/` child) or two of the remaining story directories. Only one level is
 * probed and symlinked candidates are never followed.
 */
async function discoverBookDirectories(
  fs: FleetFileSystem,
  rootReal: string,
  onUnreadable: (id: string) => void
): Promise<string[]> {
  let entries: readonly FleetDirent[];
  try {
    entries = await fs.readdir(rootReal);
  } catch {
    throw new FleetWorkspaceUnreadableError();
  }
  const books: string[] = [];
  let candidates = 0;
  for (const entry of entries) {
    if (candidates >= BOOK_CANDIDATE_LIMIT) break;
    if (!entry.isDirectory() || entry.isSymbolicLink() || !isBookName(entry.name)) continue;
    candidates += 1;
    const absolute = join(rootReal, entry.name);
    let real: string;
    try {
      real = await fs.realpath(absolute);
    } catch (error) {
      if (!isMissingError(error)) onUnreadable(`${entry.name}/`);
      continue;
    }
    if (!isContained(rootReal, real)) {
      onUnreadable(`${entry.name}/`);
      continue;
    }
    let children: readonly FleetDirent[];
    try {
      children = await fs.readdir(real);
    } catch {
      onUnreadable(`${entry.name}/`);
      continue;
    }
    const directories = new Set(
      children.filter((child) => child.isDirectory() && !child.isSymbolicLink()).map((child) => child.name)
    );
    const strong = BOOK_MARKERS.some((marker) => directories.has(marker));
    const weak = STORY_DIRECTORIES
      .filter((directory) => !BOOK_MARKER_SET.has(directory))
      .filter((directory) => directories.has(directory)).length >= 2;
    if (strong || weak) books.push(entry.name);
  }
  return books.sort((left, right) => left.localeCompare(right, "zh-Hans-CN"));
}

function countShelfBooks(entries: readonly unknown[]): number {
  let count = 0;
  for (const item of entries) {
    if (!isRecord(item)) continue;
    if (typeof item["id"] !== "string" || item["id"] === "") continue;
    if (typeof item["name"] !== "string" || item["name"] === "") continue;
    if (typeof item["path"] !== "string" || item["path"] === "") continue;
    if (typeof item["kind"] !== "string" || !WORK_KINDS.has(item["kind"])) continue;
    if (!isFiniteNumber(item["updatedAt"])) continue;
    // Soft-deleted works sit in the recycle bin; archived works are still works.
    if (isFiniteNumber(item["deletedAt"])) continue;
    count += 1;
  }
  return count;
}

/** Parse the local-time stamp used by `formatBackupTimestamp` in backup.ts. */
function backupTimeFromName(name: string): number | undefined {
  const match = BACKUP_NAME.exec(name);
  if (match === null) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  if ([year, month, day, hour, minute, second].some((part) => part === undefined)) return undefined;
  const value = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second)
  ).getTime();
  return Number.isFinite(value) ? value : undefined;
}

type TrackingRead = { readonly state: "ok" | "missing" | "invalid" | "unreadable" };

async function readTracking(
  fs: FleetFileSystem,
  rootReal: string,
  segments: readonly string[]
): Promise<TrackingRead> {
  const read = await readJsonFile(fs, rootReal, segments, METADATA_MAX_BYTES);
  if (read.state === "absent") return { state: "missing" };
  if (read.state === "unreadable") return { state: "unreadable" };
  if (read.state !== "ok") return { state: "invalid" };
  if (!isRecord(read.value)) return { state: "invalid" };
  const last = read.value["last_committed_chapter"];
  const revision = read.value["state_revision"];
  if (last !== undefined && !isFiniteNumber(last)) return { state: "invalid" };
  if (revision !== undefined && !isFiniteNumber(revision)) return { state: "invalid" };
  return { state: "ok" };
}

function pushIssue(
  issues: FleetIssue[],
  id: string,
  level: FleetIssueLevel,
  title: string,
  detail: string
): void {
  issues.push({ id, level, title, detail });
}

/** Scan one workspace root. Throws only when the root itself is unreadable. */
export async function scanFleetWorkspace(
  root: FleetWorkspaceRoot,
  options: FleetScanOptions = {}
): Promise<FleetWorkspaceSummary> {
  const fs = options.fileSystem ?? nodeFleetFileSystem;
  const now = options.now ?? Date.now();
  const maxChapters = options.maxChapters ?? FLEET_MAX_CHAPTERS;

  let rootReal: string;
  try {
    rootReal = await fs.realpath(root.path);
  } catch {
    throw new FleetWorkspaceUnreadableError();
  }
  const rootInfo = await fs.stat(rootReal).catch(() => undefined);
  if (rootInfo === undefined || !rootInfo.isDirectory()) throw new FleetWorkspaceUnreadableError();

  const skipped = new Set<string>();
  const unreadable = new Set<string>();
  const issues: FleetIssue[] = [];
  let partial = false;
  const skip = (id: string): void => {
    skipped.add(id);
    partial = true;
  };
  const skipUnreadable = (id: string): void => {
    skip(id);
    unreadable.add(id);
  };

  const discoveredBooks = await discoverBookDirectories(fs, rootReal, skipUnreadable);

  let books = 0;
  let booksFromDiscovery = false;
  const shelf = await readTextFile(fs, rootReal, [".oh-story", "shelf.json"], METADATA_MAX_BYTES);
  if (shelf.state === "ok") {
    const parsed = parseJsonText(shelf.text);
    if (!parsed.ok || !isRecord(parsed.value) || !Array.isArray(parsed.value["entries"])) {
      skip(SHELF_PATH);
      pushIssue(issues, "shelf-invalid", "P1", "书架索引损坏", `${SHELF_PATH} 不是可解析的书架记录。`);
    } else {
      books = countShelfBooks(parsed.value["entries"]);
    }
  } else if (shelf.state === "unreadable") {
    skipUnreadable(SHELF_PATH);
  } else {
    // 书架尚未建立索引时按目录发现回退；具体数量在章节统计后确定，
    // 空 正文/ 或没有章节的书目录不算一本书。
    booksFromDiscovery = true;
  }

  let chapters = 0;
  interface ChapterTally {
    readonly truncated: boolean;
    readonly found: boolean;
    /** 仅根级 正文/ 使用：直接章节算 1 本，每个有章节的子目录各算 1 本。 */
    readonly books: number;
  }
  /**
   * 数一个目录的直接 `.md`；nested=true 时再数一层子目录的直接 `.md`
   * （`正文/<书名>/第N章.md`、`正文/<卷>/第N章.md`）。
   */
  const countChapters = async (absolute: string, id: string, nested: boolean): Promise<ChapterTally> => {
    const directory = await resolveDirectory(fs, rootReal, absolute);
    if (directory.state === "absent") return { truncated: false, found: false, books: 0 };
    if (directory.state !== "ok") {
      skipUnreadable(id);
      return { truncated: false, found: false, books: 0 };
    }
    let entries: readonly FleetDirent[];
    try {
      entries = await fs.readdir(directory.real);
    } catch {
      skipUnreadable(id);
      return { truncated: false, found: false, books: 0 };
    }
    let found = false;
    const countFiles = (list: readonly FleetDirent[]): boolean => {
      for (const entry of list) {
        if (!entry.isFile() || entry.isSymbolicLink()) continue;
        if (!entry.name.toLowerCase().endsWith(".md")) continue;
        chapters += 1;
        found = true;
        if (chapters > maxChapters) {
          chapters = maxChapters;
          return true;
        }
      }
      return false;
    };
    if (countFiles(entries)) return { truncated: true, found, books: found && nested ? 1 : 0 };
    const directBooks = nested && found ? 1 : 0;
    let nestedBooks = 0;
    if (nested) {
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
        const childDirectory = await resolveDirectory(fs, rootReal, join(directory.real, entry.name));
        if (childDirectory.state === "absent") continue;
        if (childDirectory.state !== "ok") {
          skipUnreadable(`${id}/${entry.name}`);
          continue;
        }
        let childEntries: readonly FleetDirent[];
        try {
          childEntries = await fs.readdir(childDirectory.real);
        } catch {
          skipUnreadable(`${id}/${entry.name}`);
          continue;
        }
        const before = chapters;
        const childTruncated = countFiles(childEntries);
        if (chapters > before) nestedBooks += 1;
        if (childTruncated) return { truncated: true, found, books: directBooks + nestedBooks };
      }
    }
    return { truncated: false, found, books: directBooks + nestedBooks };
  };
  const rootChapters = await countChapters(join(rootReal, STORY_DIRECTORY), STORY_DIRECTORY, true);
  let truncated = rootChapters.truncated;
  let booksWithChapters = 0;
  if (!truncated) {
    for (const book of discoveredBooks) {
      // 根级 正文/ 已单独统计过，不能再把 discoveredBooks 里的 "正文" 当作书名。
      if (book === STORY_DIRECTORY) continue;
      const tally = await countChapters(join(rootReal, book, STORY_DIRECTORY), `${book}/${STORY_DIRECTORY}`, false);
      if (tally.found) booksWithChapters += 1;
      if (tally.truncated) {
        truncated = true;
        break;
      }
    }
  }
  if (booksFromDiscovery) books = rootChapters.books + booksWithChapters;

  let activeRuns = 0;
  let pausedRuns = 0;
  const runs = await readJsonFile(fs, rootReal, [".oh-story", "tasks", "runs.json"], TASKS_MAX_BYTES);
  if (runs.state === "ok") {
    if (!Array.isArray(runs.value)) {
      skip(RUNS_PATH);
      pushIssue(issues, "tasks-invalid", "P1", "任务状态损坏", `${RUNS_PATH} 不是有效数组。`);
    } else {
      for (const item of runs.value) {
        if (!isRecord(item) || typeof item["status"] !== "string") continue;
        if (item["status"] === "paused") pausedRuns += 1;
        else if (ACTIVE_RUN_STATUSES.has(item["status"])) activeRuns += 1;
      }
    }
  } else if (runs.state === "invalid") {
    skip(RUNS_PATH);
    pushIssue(issues, "tasks-invalid", "P1", "任务状态损坏", `${RUNS_PATH} 不是有效 JSON。`);
  } else if (runs.state === "unreadable") {
    skipUnreadable(RUNS_PATH);
  }

  let pendingCandidates = 0;
  const candidates = await readJsonFile(
    fs,
    rootReal,
    [".oh-story", "tasks", "candidates.json"],
    TASKS_MAX_BYTES
  );
  if (candidates.state === "ok") {
    if (!Array.isArray(candidates.value)) {
      skip(CANDIDATES_PATH);
      pushIssue(issues, "candidates-invalid", "P1", "候选状态损坏", `${CANDIDATES_PATH} 不是有效数组。`);
    } else {
      for (const item of candidates.value) {
        if (!isRecord(item)) continue;
        if (item["status"] === "proposed") pendingCandidates += 1;
      }
    }
  } else if (candidates.state === "invalid") {
    skip(CANDIDATES_PATH);
    pushIssue(issues, "candidates-invalid", "P1", "候选状态损坏", `${CANDIDATES_PATH} 不是有效 JSON。`);
  } else if (candidates.state === "unreadable") {
    skipUnreadable(CANDIDATES_PATH);
  }

  let searchIndex = false;
  const indexMeta = await readJsonFile(fs, rootReal, [".oh-story", "index", "meta.json"], METADATA_MAX_BYTES);
  if (indexMeta.state === "ok") {
    if (isRecord(indexMeta.value)) searchIndex = true;
    else skip(INDEX_META_PATH);
  } else if (indexMeta.state === "invalid") {
    skip(INDEX_META_PATH);
  } else if (indexMeta.state === "unreadable") {
    skipUnreadable(INDEX_META_PATH);
  }

  let backupCount = 0;
  let lastBackupAt: number | null = null;
  const backupDirectory = await resolveDirectory(fs, rootReal, join(rootReal, ".oh-story", "backup"));
  if (backupDirectory.state === "unreadable") {
    skipUnreadable(BACKUP_DIR);
  } else if (backupDirectory.state === "ok") {
    let entries: readonly FleetDirent[];
    try {
      entries = await fs.readdir(backupDirectory.real);
    } catch {
      entries = [];
      skipUnreadable(BACKUP_DIR);
    }
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.toLowerCase().endsWith(".json")) continue;
      backupCount += 1;
      let createdAt = backupTimeFromName(entry.name);
      if (createdAt === undefined) {
        const info = await fs.stat(join(backupDirectory.real, entry.name)).catch(() => undefined);
        createdAt = info?.mtimeMs;
        if (createdAt === undefined) skipUnreadable(`${BACKUP_DIR}/${entry.name}`);
      }
      if (createdAt !== undefined && (lastBackupAt === null || createdAt > lastBackupAt)) {
        lastBackupAt = createdAt;
      }
    }
  }
  const backupAgeDays = lastBackupAt === null
    ? null
    : Math.max(0, Math.floor((now - lastBackupAt) / DAY_MS));

  let tracking = false;
  let trackingInvalid = false;
  let trackingUnprobed = false;
  const applyTracking = (read: TrackingRead, id: string): void => {
    if (read.state === "ok") tracking = true;
    else if (read.state === "invalid") {
      trackingInvalid = true;
      skip(id);
    } else if (read.state === "unreadable") {
      skipUnreadable(id);
    }
  };
  const rootTrackingPath = `${TRACKING_DIRECTORY}/_tracking-state.json`;
  applyTracking(
    await readTracking(fs, rootReal, [TRACKING_DIRECTORY, "_tracking-state.json"]),
    rootTrackingPath
  );
  if (!tracking) {
    for (const book of discoveredBooks.slice(0, TRACKING_BOOK_LIMIT)) {
      const bookTrackingPath = `${book}/${TRACKING_DIRECTORY}/_tracking-state.json`;
      applyTracking(
        await readTracking(fs, rootReal, [book, TRACKING_DIRECTORY, "_tracking-state.json"]),
        bookTrackingPath
      );
      if (tracking) break;
    }
    // 超过探测预算且仍未命中：明确标注“未全量探测”，并抑制无解释的 tracking-missing。
    if (!tracking && discoveredBooks.length > TRACKING_BOOK_LIMIT) {
      trackingUnprobed = true;
      skip("tracking-unprobed");
    }
  }

  if (unreadable.size > 0) {
    const ids = [...unreadable].sort((left, right) => left.localeCompare(right, "zh-Hans-CN"));
    const listed = ids.slice(0, 6).join("、");
    pushIssue(
      issues,
      "metadata-unreadable",
      "P2",
      "部分元数据不可读",
      `未读取：${listed}${ids.length > 6 ? " 等" : ""}。`
    );
  }
  if (trackingInvalid) {
    pushIssue(issues, "tracking-invalid", "P1", "追踪状态损坏", `${TRACKING_DIRECTORY}/_tracking-state.json 无法解析或字段非法。`);
  }
  if (pausedRuns > 0) {
    pushIssue(issues, "run-paused", "P1", "有暂停的任务", `${pausedRuns} 个任务处于 paused。`);
  }
  if (pendingCandidates > 0) {
    pushIssue(issues, "candidate-pending", "P2", "有待确认的候选", `${pendingCandidates} 个候选等待确认。`);
  }

  const creative = books > 0 || chapters > 0;
  if (creative) {
    if (backupCount === 0) {
      pushIssue(issues, "backup-missing", "P1", "缺少备份", "创作项目还没有备份包。");
    } else if (backupAgeDays !== null && backupAgeDays > FLEET_BACKUP_STALE_DAYS) {
      pushIssue(issues, "backup-stale", "P2", "备份已过期", `最近备份在 ${backupAgeDays} 天前（超过 ${FLEET_BACKUP_STALE_DAYS} 天）。`);
    }
    if (!searchIndex) {
      pushIssue(issues, "search-index-missing", "P2", "检索索引缺失", `未发现可用的 ${INDEX_META_PATH}。`);
    }
  }
  if (chapters > 0 && !tracking && !trackingInvalid && !trackingUnprobed) {
    pushIssue(issues, "tracking-missing", "P2", "追踪状态缺失", `已有正文，但未找到 ${TRACKING_PATH}。`);
  }
  if (truncated) {
    pushIssue(
      issues,
      "chapters-truncated",
      "P2",
      "章节数达到扫描上限",
      `只统计前 ${maxChapters} 个 Markdown 文件名。`
    );
  }

  return {
    id: root.id,
    title: root.title,
    rootLabel: root.rootLabel,
    status: partial ? "partial" : "ok",
    books,
    chapters,
    backupCount,
    lastBackupAt,
    backupAgeDays,
    activeRuns,
    pausedRuns,
    pendingCandidates,
    searchIndex,
    tracking,
    issues,
    skipped: [...skipped],
  };
}
