/**
 * 一致性检查的结构化索引。
 *
 * 数据源（务必保持边界）：
 *   1. `设定/` 下的 Markdown（经 analysis.parseBookTree 复用实体/关系/时间线解析能力）；
 *   2. `追踪/_tracking-state.json`（权威角色状态、地点、时间线与揭示顺序）；
 *   3. v2 新增：本书同名拆书 sidecar（`.oh-story/analysis/<书名>.json`）——只在文件可读、
 *      `schemaVersion` 匹配 STATE_SCHEMA_VERSION 时启用，用其实体 aliases 扩展别名歧义
 *      索引；缺失/损坏/schema 过期一律静默降级（只记 skipped，不新增报错、不阻塞规则 1/2）。
 *      其他书的 sidecar（文件名不匹配）绝不读取——v1 的跨书误报教训仍然有效。
 *      sidecar 的 location 实体不进入地点索引（地点冲突规则强依赖 追踪/语境抑制，
 *      sidecar 的类型判定是启发式的，宁可漏报不误报）。
 *
 * 解析器是确定性启发式：单文件读取失败只跳过并记录原因，不中断整轮检查；
 * 没有 `设定/`、没有追踪或追踪损坏都返回空索引 + skipped 说明，绝不 500。
 */
import type { BookDocInput, BookSidecar, EntityType } from "./analysis.js";
import { parseBookTree } from "./analysis.js";
import type { FsDirEntry, FsTarget } from "@deepseek-ai/dsh-fs";
import {
  CONSISTENCY_MAX_CHAPTERS,
  CONSISTENCY_MAX_SETTING_FILES,
  type ConsistencyEvidence
} from "./consistency-contract.js";
import { readAnalysisSidecar, type AnalysisSidecarSource } from "./consistency-sidecar.js";
import {
  discoverBookDirectories,
  WorkspaceHttpError,
  type WorkspaceRealm
} from "../workspace-route.js";

export const CONSISTENCY_SETTING_DIRECTORY = "设定";
export const CONSISTENCY_TRACKING_FILE = "追踪/_tracking-state.json";
export const CONSISTENCY_ACTIVE_BOOK_FILE = ".active-book";
export const CONSISTENCY_CHAPTER_DIRECTORY = "正文";
export const CONSISTENCY_DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

const ACTIVE_BOOK_MAX_BYTES = 4 * 1024;
const SETTING_WALK_DEPTH = 6;
const SETTING_SCAN_LIMIT = 2_000;
/** 正文/ 下一层书名目录的枚举上限，避免超长连载目录拖慢检查。 */
const NESTED_BOOK_DIRECTORY_LIMIT = 200;
const TRACKING_LINE_WINDOW = 80;
const MAX_ENTITY_NAME_LENGTH = 16;
const MAX_ALIAS_LENGTH = 12;
// 与 analysis.ts 的命名守卫同源：名称里出现这些字符的一定不是实体名。
const NAME_PUNCT = /[\s，。；：？！、“”‘’（）()【】[\]{}<>《》#*@\\/|=_+]/u;
const SECTION_TITLE = /^(?:角色|人物|档案|势力|门派|家族|组织|宗门|帮派|世界观|地理|地点|地图|力量|境界|功法|修炼|规则|铁律|戒律|文风|概要|总结|报告|梗概|设定|导读|前言|附录|目录|关系|别名|背景|体系|总览|一览|介绍|群像)$/u;
const ALIAS_HEADING = /^##\s*别名\s*$/u;
const HEADING_ANY = /^#{1,6}\s+/u;
const H1_HEADING = /^#\s+(.+?)\s*$/u;
const CHAPTER_FILE = /^第0*(\d+)章/u;
const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const FRONT_MATTER_NAME = /^name\s*[:：]\s*(.+?)\s*$/mu;
const UNKNOWN_LOCATIONS = new Set(["", "未明确", "未知", "不详", "不明", "无"]);

type TextRead =
  | { readonly kind: "content"; readonly content: string; readonly bytes: number }
  | { readonly kind: "missing" }
  | { readonly kind: "skipped"; readonly reason: string };

export interface ConsistencyAliasOwner {
  readonly name: string;
  readonly evidence: readonly ConsistencyEvidence[];
}

export interface ConsistencyAliasIndex {
  readonly alias: string;
  readonly owners: readonly ConsistencyAliasOwner[];
  /** owners 大于一个，或别名撞上另一个 canonical 名。 */
  readonly ambiguous: boolean;
  readonly evidence: readonly ConsistencyEvidence[];
}

export interface ConsistencyLocationIndex {
  readonly name: string;
  readonly evidence: readonly ConsistencyEvidence[];
}

export interface ConsistencyCharacterState {
  readonly name: string;
  readonly location: string | undefined;
  /** 1-based line in the tracking file. */
  readonly locationLine: number;
}

export interface ConsistencyTimelineEvent {
  readonly id: string;
  readonly objectiveFact: string;
  /** 1-based line of `objective_fact` in the tracking file. */
  readonly factLine: number;
  readonly revealChapter: number | null;
}

export interface ConsistencyTrackingIndex {
  /** Workspace-relative path. */
  readonly path: string;
  readonly bookTitle: string | undefined;
  readonly lastChapter: number | null;
  readonly stateRevision: number | null;
  readonly characters: readonly ConsistencyCharacterState[];
  readonly events: readonly ConsistencyTimelineEvent[];
}

export interface ConsistencyBookIndex {
  /** Workspace-relative project root; "" means the workspace root. */
  readonly root: string;
  readonly title: string;
  readonly settingFiles: number;
  readonly entities: readonly { readonly name: string; readonly type: EntityType }[];
  readonly aliases: readonly ConsistencyAliasIndex[];
  readonly locations: readonly ConsistencyLocationIndex[];
  readonly relationCount: number;
  readonly tracking: ConsistencyTrackingIndex | null;
  readonly skipped: readonly string[];
}

export interface ConsistencyBookDetection {
  readonly root: string;
  readonly candidates: readonly string[];
  readonly activeBookState: "valid" | "absent";
}

export interface ConsistencyChapterFile {
  /** Workspace-relative path. */
  readonly path: string;
  readonly ordinal: number | null;
  readonly title: string;
}

interface EntityDraft {
  name: string;
  type: EntityType;
  evidence: ConsistencyEvidence[];
  aliases: { alias: string; evidence: ConsistencyEvidence }[];
  /** true=实体只来自拆书 sidecar（设定文档没认领）；地点索引据此排除 sidecar 实体。 */
  fromSidecar: boolean;
}

// 以下小工具导出给 consistency-sidecar.ts 复用（同一命名守卫与坐标约定，勿各自复制）。
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

export function basenameOf(path: string): string {
  const parts = path.split(/[\\/]+/u).filter((part) => part !== "");
  return parts.at(-1) ?? "";
}

function joinPath(root: string, relative: string): string {
  return root === "" ? relative : `${root}/${relative}`;
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, "zh-Hans-CN");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

async function resolveInside(realm: WorkspaceRealm, relative: string): Promise<FsTarget | undefined> {
  try {
    const target = await realm.fs.resolve(relative, { cwd: realm.cwd });
    return realm.fs.contains(realm.root, target) ? target : undefined;
  } catch {
    return undefined;
  }
}

/** 读取一个工作区相对文本文件；不存在/超限/非 UTF-8 都以可记录状态返回。 */
export async function readWorkspaceText(
  realm: WorkspaceRealm,
  relative: string,
  maxBytes: number
): Promise<TextRead> {
  let target;
  try {
    target = await realm.fs.resolve(relative, { cwd: realm.cwd });
  } catch {
    return { kind: "skipped", reason: "路径无法解析" };
  }
  if (!realm.fs.contains(realm.root, target)) return { kind: "missing" };
  let info;
  try {
    info = await realm.fs.stat(target);
  } catch {
    return { kind: "skipped", reason: "无法读取文件状态" };
  }
  if (info === undefined) return { kind: "missing" };
  if (info.type !== "file") return { kind: "skipped", reason: "不是普通文件" };
  if (info.size !== undefined && info.size > maxBytes) {
    return { kind: "skipped", reason: `超过 ${String(maxBytes)} 字节上限` };
  }
  let bytes: Uint8Array;
  try {
    bytes = await realm.fs.readBytes(target, undefined, maxBytes);
  } catch (error) {
    const reason = error instanceof Error && /TOO_LARGE|TOO_BIG/iu.test(error.message)
      ? `超过 ${String(maxBytes)} 字节上限`
      : "读取失败";
    return { kind: "skipped", reason };
  }
  try {
    return {
      kind: "content",
      content: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      bytes: bytes.byteLength
    };
  } catch {
    return { kind: "skipped", reason: "不是有效的 UTF-8 文本" };
  }
}

async function isDirectory(realm: WorkspaceRealm, relative: string): Promise<boolean> {
  const target = await resolveInside(realm, relative);
  if (target === undefined) return false;
  try {
    return (await realm.fs.stat(target))?.type === "directory";
  } catch {
    return false;
  }
}

/** 列目录；路径不可解析/越界/读取失败都返回 undefined，由调用方决定降级方式。 */
async function listEntries(realm: WorkspaceRealm, relative: string): Promise<FsDirEntry[] | undefined> {
  try {
    const target = await realm.fs.resolve(relative, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return undefined;
    return await realm.fs.listDir(target);
  } catch {
    return undefined;
  }
}

/** 把 `正文/` 下的文件名解析成章节；不符合 `第N章*.md` 的文件一律忽略。 */
function chapterFromEntry(realm: WorkspaceRealm, directory: string, entry: FsDirEntry): ConsistencyChapterFile | undefined {
  if (entry.type !== "file" || !entry.name.endsWith(".md") || !realm.fs.contains(realm.root, entry.target)) {
    return undefined;
  }
  const title = entry.name.slice(0, -3);
  const match = CHAPTER_FILE.exec(title);
  if (match?.[1] === undefined) return undefined;
  const ordinal = Number(match[1]);
  if (!Number.isSafeInteger(ordinal) || ordinal < 0) return undefined;
  return {
    path: directory === "" ? entry.name : `${directory}/${entry.name}`,
    ordinal,
    title
  };
}

async function collectChapterFiles(
  realm: WorkspaceRealm,
  directory: string,
  chapters: ConsistencyChapterFile[]
): Promise<void> {
  const entries = await listEntries(realm, directory);
  if (entries === undefined) return;
  for (const entry of entries) {
    const chapter = chapterFromEntry(realm, directory, entry);
    if (chapter !== undefined) chapters.push(chapter);
  }
}

/**
 * `正文/<书名>/第N章.md`（一层）布局：书正文在 正文/ 子目录里、设定/追踪在工作区根。
 * 只枚举一层，避免把深层目录当章节；受路径包含约束。
 */
async function collectNestedChapterFiles(
  realm: WorkspaceRealm,
  directory: string,
  chapters: ConsistencyChapterFile[]
): Promise<void> {
  const entries = await listEntries(realm, directory);
  if (entries === undefined) return;
  let probed = 0;
  for (const entry of entries) {
    if (entry.type !== "directory" || entry.name.startsWith(".")) continue;
    if (probed >= NESTED_BOOK_DIRECTORY_LIMIT) return;
    probed += 1;
    if (!realm.fs.contains(realm.root, entry.target)) continue;
    await collectChapterFiles(realm, `${directory}/${entry.name}`, chapters);
  }
}

/** 根级 `正文/` 的章节布局：直接章节与一层嵌套书目录分开报，供多书归一判定使用。 */
interface ChapterLayoutProbe {
  /** `正文/` 直接含 `第N章*.md` 文件（根级布局的强信号）。 */
  readonly hasRootChapters: boolean;
  /** `正文/` 下一层有章节文件的子目录名（`正文/<书名|卷>/第N章.md` 布局）。 */
  readonly nestedChapterBookNames: readonly string[];
}

/** 根级 `正文/` 是否有直接或一层嵌套的章节文件；空目录不算。 */
async function probeChapterLayout(realm: WorkspaceRealm): Promise<ChapterLayoutProbe> {
  const entries = await listEntries(realm, CONSISTENCY_CHAPTER_DIRECTORY);
  if (entries === undefined) return { hasRootChapters: false, nestedChapterBookNames: [] };
  let hasRootChapters = false;
  const nested: string[] = [];
  let probed = 0;
  for (const entry of entries) {
    if (chapterFromEntry(realm, CONSISTENCY_CHAPTER_DIRECTORY, entry) !== undefined) {
      hasRootChapters = true;
      continue;
    }
    if (entry.type !== "directory" || entry.name.startsWith(".")) continue;
    if (probed >= NESTED_BOOK_DIRECTORY_LIMIT) break;
    probed += 1;
    if (!realm.fs.contains(realm.root, entry.target)) continue;
    const children = await listEntries(realm, `${CONSISTENCY_CHAPTER_DIRECTORY}/${entry.name}`);
    if (children?.some((child) => chapterFromEntry(realm, "", child) !== undefined)) nested.push(entry.name);
  }
  return { hasRootChapters, nestedChapterBookNames: nested };
}

/** `.active-book` 优先；没有时只在候选唯一的情况下选中，多书一律显式报错。 */
export async function detectConsistencyBook(realm: WorkspaceRealm): Promise<ConsistencyBookDetection> {
  const active = await readWorkspaceText(realm, CONSISTENCY_ACTIVE_BOOK_FILE, ACTIVE_BOOK_MAX_BYTES);
  if (active.kind === "skipped") {
    throw new WorkspaceHttpError(409, `.active-book 无法读取（${active.reason}），请修正后重试。`);
  }
  if (active.kind === "content") {
    const raw = active.content.trim().replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
    const invalid = raw === ""
      || raw.startsWith("/")
      || raw.includes("\\")
      || /^[A-Za-z]:/u.test(raw)
      || raw.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
    if (invalid || !await isDirectory(realm, raw)) {
      throw new WorkspaceHttpError(
        409,
        ".active-book 存在但无效（内容为空、指向工作区外或目录不存在），请修正或删除后重试。"
      );
    }
    return { root: raw, candidates: [raw], activeBookState: "valid" };
  }

  const bookDirectories: string[] = await discoverBookDirectories(realm).catch(() => []);
  const layout = await probeChapterLayout(realm);
  /*
   * 混排归一规则：`正文/<书名>/` 嵌套章节目录若与一级书目录同名，其章节归属那本书
   * （同名归一），不再把工作区根拉成另一本书的候选——否则“嵌套 正文/<书>/ 与 <书>/正文/
   * 混排”会误报多书 409。嵌套目录名没有对应书目录时保持 v1 行为（单书嵌套布局，根即书）。
   */
  const nestedOwned = layout.nestedChapterBookNames.some((name) => bookDirectories.includes(name));
  const candidates = new Set<string>();
  for (const name of bookDirectories) candidates.add(name);
  // 工作区根只有在确实是“根级书”（根级 设定/追踪，或 正文/ 直接有章节，或存在不归属
  // 任何书目录的嵌套章节）时才算候选；空 正文/ 目录不能被当成一本书与真实书目录并列。
  if (await isDirectory(realm, CONSISTENCY_SETTING_DIRECTORY)
    || await isDirectory(realm, "追踪")
    || layout.hasRootChapters
    || (layout.nestedChapterBookNames.length > 0 && !nestedOwned)) {
    candidates.add("");
  }
  const sorted = [...candidates].sort(compareText);
  if (sorted.length > 1) {
    const labels = sorted.map((root) => root === "" ? "工作区根" : root).join("、");
    throw new WorkspaceHttpError(
      409,
      `工作区存在多本书（${labels}），无法确定当前书。请在 .active-book 写入当前书目录的相对路径后重试。`
    );
  }
  return { root: sorted[0] ?? "", candidates: sorted, activeBookState: "absent" };
}

/** 递归收集 `设定/` 下的 Markdown；返回工作区相对路径，证据可直接打开。 */
async function collectSettingDocs(
  realm: WorkspaceRealm,
  root: string,
  maxBytes: number,
  skipped: string[]
): Promise<BookDocInput[]> {
  const base = joinPath(root, CONSISTENCY_SETTING_DIRECTORY);
  if (!await isDirectory(realm, base)) return [];
  const docs: BookDocInput[] = [];
  const queue: { path: string; depth: number }[] = [{ path: base, depth: 0 }];
  let seen = 0;
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (current.depth > SETTING_WALK_DEPTH) {
      skipped.push(`设定目录层级超过 ${String(SETTING_WALK_DEPTH)} 层，已跳过：${current.path}`);
      continue;
    }
    let entries;
    try {
      const target = await realm.fs.resolve(current.path, { cwd: realm.cwd });
      if (!realm.fs.contains(realm.root, target)) continue;
      entries = await realm.fs.listDir(target);
    } catch {
      skipped.push(`设定目录读取失败，已跳过：${current.path}`);
      continue;
    }
    for (const entry of entries) {
      seen += 1;
      if (seen > SETTING_SCAN_LIMIT) {
        skipped.push(`设定目录条目超过 ${String(SETTING_SCAN_LIMIT)} 个，其余未扫描。`);
        return docs;
      }
      if (!realm.fs.contains(realm.root, entry.target)) continue;
      const childPath = `${current.path}/${entry.name}`;
      if (entry.type === "directory") {
        if (!entry.name.startsWith(".")) queue.push({ path: childPath, depth: current.depth + 1 });
        continue;
      }
      if (entry.type !== "file" || !entry.name.endsWith(".md") || entry.name.startsWith(".")) continue;
      if (docs.length >= CONSISTENCY_MAX_SETTING_FILES) {
        skipped.push(`设定文件超过 ${String(CONSISTENCY_MAX_SETTING_FILES)} 个，其余未读取。`);
        return docs;
      }
      const read = await readWorkspaceText(realm, childPath, maxBytes);
      if (read.kind !== "content") {
        const reason = read.kind === "missing" ? "文件不存在" : read.reason;
        skipped.push(`设定文件已跳过：${childPath}（${reason}）`);
        continue;
      }
      docs.push({ path: childPath, content: read.content, bytes: read.bytes, version: "" });
    }
  }
  return docs;
}

export function validEntityName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_ENTITY_NAME_LENGTH) return false;
  if (NAME_PUNCT.test(name) || SECTION_TITLE.test(name)) return false;
  // 角色总览/人物列表这类分组文档标题不是实体名。
  if (/(?:角色|人物|一览|列表|介绍|群像|总览|索引|档案)$/u.test(name)) return false;
  if (/[第卷章节]\s*\d|\d+\s*[章节卷回]/u.test(name)) return false;
  return true;
}

/** 单字别名（“晨”“爷”）在中文里几乎无法可靠消歧，v1 直接忽略。 */
export function validAlias(alias: string): boolean {
  if (alias.length < 2 || alias.length > MAX_ALIAS_LENGTH) return false;
  return !NAME_PUNCT.test(alias);
}

function stripListMarker(text: string): string {
  return text.replace(/^\s*(?:[-*+]|[(（]?\d+[.、)）])\s*/u, "").trim();
}

function stripParenthetical(text: string): string {
  return text.replace(/[（(][^）)]*[）)]\s*$/u, "").trim();
}

export function stripInlineMarkdown(text: string): string {
  return text
    .replace(/`([^`]*)`/gu, "$1")
    .replace(/\*\*([^*]*)\*\*/gu, "$1")
    .replace(/[*_~]/gu, "")
    .trim();
}

/** 从 `设定/角色|地点/` 文档里补出名字与别名（front matter `name:` > 一级标题 > 文件名）。 */
function docEntityName(relative: string, content: string): string | undefined {
  const front = FRONT_MATTER.exec(content)?.[1];
  const fromFront = front === undefined ? undefined : FRONT_MATTER_NAME.exec(front)?.[1]?.trim();
  const candidates = [fromFront, ...content.split(/\r?\n/u).map((line) => H1_HEADING.exec(line)?.[1]?.trim())];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === "") continue;
    const cleaned = stripParenthetical(stripInlineMarkdown(candidate));
    if (validEntityName(cleaned)) return cleaned;
  }
  const file = basenameOf(relative).replace(/\.md$/u, "");
  return validEntityName(file) ? file : undefined;
}

function aliasSectionLines(content: string): { text: string; line: number }[] {
  const lines = content.split(/\r?\n/u);
  const start = lines.findIndex((line) => ALIAS_HEADING.test(line));
  if (start < 0) return [];
  const result: { text: string; line: number }[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    if (HEADING_ANY.test(raw)) break;
    const text = stripInlineMarkdown(stripParenthetical(stripListMarker(raw)));
    if (text === "" || /^(?:无|暂无|没有|沒有)/u.test(text)) continue;
    // 「抖手账号名：退伍老人李林」这类行取冒号后的称呼。
    const colon = Math.max(text.lastIndexOf("："), text.lastIndexOf(":"));
    const value = colon >= 0 ? text.slice(colon + 1).trim() : text;
    for (const alias of value.split(/[、，,／/｜|;；\s]+/u)) {
      const cleaned = stripInlineMarkdown(alias).replace(/[。；;.\s]+$/u, "");
      if (validAlias(cleaned)) result.push({ text: cleaned, line: index + 1 });
    }
  }
  return result;
}

function buildEntityDrafts(
  root: string,
  docs: readonly BookDocInput[],
  sidecar: BookSidecar,
  external: AnalysisSidecarSource | null
): EntityDraft[] {
  const drafts = new Map<string, EntityDraft>();
  const upsert = (name: string, type: EntityType): EntityDraft => {
    const existing = drafts.get(name);
    if (existing !== undefined) {
      // 地点目录是更强的类型信号；sidecar 把地点误判成 concept 时以地点为准。
      if (type === "location" && existing.type !== "location") existing.type = "location";
      return existing;
    }
    const draft: EntityDraft = { name, type, evidence: [], aliases: [], fromSidecar: false };
    drafts.set(name, draft);
    return draft;
  };

  for (const entity of sidecar.entities) {
    if (!validEntityName(entity.name)) continue;
    const draft = upsert(entity.name, entity.type);
    for (const evidence of entity.evidence) {
      draft.evidence.push(evidence);
    }
    for (const alias of entity.aliases) {
      const cleaned = stripInlineMarkdown(alias).replace(/[（(].*$/u, "").trim();
      if (!validAlias(cleaned)) continue;
      const evidence = entity.evidence[0] ?? { path: "", line: 1 };
      draft.aliases.push({ alias: cleaned, evidence });
    }
  }

  for (const doc of docs) {
    const relative = doc.path;
    const inRoleDirectory = relative.includes(`${root === "" ? "" : `${root}/`}${CONSISTENCY_SETTING_DIRECTORY}/角色/`)
      || relative.includes(`${root === "" ? "" : `${root}/`}${CONSISTENCY_SETTING_DIRECTORY}/人物/`);
    const inLocationDirectory = /(?:地点|地理|地图)\//u.test(relative);
    if (!inRoleDirectory && !inLocationDirectory) continue;
    const name = docEntityName(relative, doc.content);
    if (name === undefined) continue;
    const draft = upsert(name, inLocationDirectory ? "location" : "character");
    const lines = doc.content.split(/\r?\n/u);
    const headingLine = lines.findIndex((line) => H1_HEADING.test(line));
    draft.evidence.push({ path: relative, line: headingLine + 1 });
    for (const alias of aliasSectionLines(doc.content)) {
      if (alias.text === name) continue;
      draft.aliases.push({ alias: alias.text, evidence: { path: relative, line: alias.line } });
    }
  }

  // v2 第三证据源：本书 sidecar 实体（设定文档优先，同名时只补别名，fromSidecar 不翻 true）。
  if (external !== null) {
    for (const entity of external.entities) {
      const existing = drafts.get(entity.name);
      if (existing !== undefined) {
        existing.aliases.push(...entity.aliases);
        continue;
      }
      drafts.set(entity.name, {
        name: entity.name,
        type: entity.type,
        evidence: [...entity.evidence],
        aliases: [...entity.aliases],
        fromSidecar: true
      });
    }
  }
  return [...drafts.values()];
}

function buildAliasIndex(drafts: readonly EntityDraft[]): ConsistencyAliasIndex[] {
  const owners = new Map<string, Map<string, ConsistencyEvidence[]>>();
  const aliasEvidence = new Map<string, ConsistencyEvidence[]>();
  const addOwner = (alias: string, owner: string, evidence: ConsistencyEvidence): void => {
    const bucket = owners.get(alias) ?? new Map<string, ConsistencyEvidence[]>();
    const list = bucket.get(owner) ?? [];
    list.push(evidence);
    bucket.set(owner, list);
    owners.set(alias, bucket);
    const aliasList = aliasEvidence.get(alias) ?? [];
    aliasList.push(evidence);
    aliasEvidence.set(alias, aliasList);
  };
  for (const draft of drafts) {
    for (const alias of draft.aliases) addOwner(alias.alias, draft.name, alias.evidence);
  }
  // 别名撞上另一个实体的 canonical 名：canonical 实体也登记为 owner。
  for (const draft of drafts) {
    if (!owners.has(draft.name)) continue;
    const evidence = draft.evidence[0] ?? { path: "", line: 1 };
    addOwner(draft.name, draft.name, evidence);
  }

  const result: ConsistencyAliasIndex[] = [];
  for (const [alias, bucket] of owners) {
    if (!validAlias(alias)) continue;
    const ownerList = [...bucket.entries()]
      .map(([name, evidence]) => ({ name, evidence }))
      .sort((left, right) => compareText(left.name, right.name));
    if (ownerList.length === 0) continue;
    // 只有一个 owner 且别名就是自己 canonical 名的情况不构成歧义。
    if (ownerList.length === 1 && ownerList[0]?.name === alias) continue;
    const ambiguous = ownerList.length > 1;
    if (!ambiguous) continue;
    result.push({
      alias,
      owners: ownerList,
      ambiguous,
      evidence: aliasEvidence.get(alias) ?? []
    });
  }
  return result.sort((left, right) => compareText(left.alias, right.alias));
}

function findJsonFieldLine(lines: readonly string[], key: string, field: string): number {
  const keyPattern = new RegExp(`"${escapeRegExp(key)}"\\s*:`, "u");
  const start = lines.findIndex((line) => keyPattern.test(line));
  if (start < 0) return 1;
  const end = Math.min(lines.length, start + TRACKING_LINE_WINDOW);
  for (let index = start; index < end; index += 1) {
    if ((lines[index] ?? "").includes(`"${field}"`)) return index + 1;
  }
  return start + 1;
}

function parseTracking(
  path: string,
  content: string,
  skipped: string[]
): ConsistencyTrackingIndex | null {
  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch {
    skipped.push("追踪/_tracking-state.json 不是合法 JSON，角色位置与提前揭示检查已跳过。");
    return null;
  }
  if (!isRecord(value)) {
    skipped.push("追踪/_tracking-state.json 顶层不是对象，角色位置与提前揭示检查已跳过。");
    return null;
  }
  const lines = content.split(/\r?\n/u);
  const rawLast = value["last_committed_chapter"];
  const rawRevision = value["state_revision"];
  const bookTitle = typeof value["book_title"] === "string" ? value["book_title"].trim() : "";

  const characters: ConsistencyCharacterState[] = [];
  const rawCharacters = value["characters"];
  if (isRecord(rawCharacters)) {
    for (const [name, raw] of Object.entries(rawCharacters)) {
      if (!isRecord(raw)) continue;
      const rawLocation = raw["location"];
      const location = typeof rawLocation === "string" ? rawLocation.trim() : "";
      if (UNKNOWN_LOCATIONS.has(location)) {
        characters.push({ name, location: undefined, locationLine: 1 });
        continue;
      }
      characters.push({
        name,
        location,
        locationLine: findJsonFieldLine(lines, name, "location")
      });
    }
  }

  const events: ConsistencyTimelineEvent[] = [];
  const rawTimeline = value["timeline"];
  if (isRecord(rawTimeline)) {
    for (const [key, raw] of Object.entries(rawTimeline)) {
      if (!isRecord(raw)) continue;
      const fact = typeof raw["objective_fact"] === "string" ? raw["objective_fact"].trim() : "";
      if (fact === "") continue;
      const id = typeof raw["id"] === "string" && raw["id"] !== "" ? raw["id"] : key;
      events.push({
        id,
        objectiveFact: fact,
        factLine: findJsonFieldLine(lines, id, "objective_fact"),
        revealChapter: finiteInteger(raw["reveal_chapter"])
      });
    }
  }

  return {
    path,
    bookTitle: bookTitle === "" ? undefined : bookTitle,
    lastChapter: finiteInteger(rawLast),
    stateRevision: finiteInteger(rawRevision),
    characters: characters.sort((left, right) => compareText(left.name, right.name)),
    events: events.sort((left, right) => compareText(left.id, right.id))
  };
}

async function readTracking(
  realm: WorkspaceRealm,
  root: string,
  maxBytes: number,
  skipped: string[]
): Promise<ConsistencyTrackingIndex | null> {
  /*
   * 只有 `正文/<书名>` 布局（书正文在 正文/ 子目录、设定/追踪在工作区根）才允许回退根级追踪。
   * `书名/正文/` 布局（root="书名"）缺自己的追踪时必须返回 null：工作区根的追踪属于另一本书，
   * 拿来当本书权威会产生假 P2 和另一本书的书名。
   */
  const candidates = root === ""
    ? [CONSISTENCY_TRACKING_FILE]
    : root.startsWith(`${CONSISTENCY_CHAPTER_DIRECTORY}/`)
      ? [joinPath(root, CONSISTENCY_TRACKING_FILE), CONSISTENCY_TRACKING_FILE]
      : [joinPath(root, CONSISTENCY_TRACKING_FILE)];
  for (const path of candidates) {
    const read = await readWorkspaceText(realm, path, maxBytes);
    if (read.kind === "content") return parseTracking(path, read.content, skipped);
    if (read.kind === "skipped") {
      skipped.push(`追踪文件无法读取：${path}（${read.reason}），角色位置与提前揭示检查已跳过。`);
      return null;
    }
  }
  skipped.push(`没有找到 ${joinPath(root, CONSISTENCY_TRACKING_FILE)}，角色位置与提前揭示检查已跳过。`);
  return null;
}

export interface LoadConsistencyIndexOptions {
  readonly maxBytes?: number | undefined;
}

export async function loadConsistencyIndex(
  realm: WorkspaceRealm,
  root: string,
  options: LoadConsistencyIndexOptions = {}
): Promise<ConsistencyBookIndex> {
  const maxBytes = options.maxBytes ?? CONSISTENCY_DEFAULT_MAX_BYTES;
  const skipped: string[] = [];
  const docs = await collectSettingDocs(realm, root, maxBytes, skipped);
  if (docs.length === 0) {
    skipped.push("没有找到可读取的 设定/ Markdown，设定索引为空（别名与地点检查不会触发）。");
  }
  let sidecar: BookSidecar;
  try {
    sidecar = parseBookTree(root === "" ? basenameOf(realm.cwd) : basenameOf(root), docs);
  } catch {
    skipped.push("设定解析失败，设定索引为空。");
    sidecar = {
      book: "",
      parsedAt: new Date(0).toISOString(),
      sourceFiles: [],
      entities: [],
      relations: [],
      timeline: [],
      foreshadows: [],
      scenes: []
    };
  }
  // v2 第三证据源：本书同名拆书 sidecar（缺失/损坏静默降级，见 readAnalysisSidecar）。
  const sidecarSource = await readAnalysisSidecar(realm, root, maxBytes, skipped);
  const drafts = buildEntityDrafts(root, docs, sidecar, sidecarSource);
  const entities = drafts
    .map((draft) => ({ name: draft.name, type: draft.type }))
    .sort((left, right) => compareText(left.name, right.name));
  const aliases = buildAliasIndex(drafts);
  const locations = drafts
    // sidecar 的 location 实体不进地点冲突索引：类型判定是启发式的，宁可漏报（见头注释）。
    .filter((draft) => draft.type === "location" && !draft.fromSidecar)
    .map((draft) => ({ name: draft.name, evidence: draft.evidence }))
    .sort((left, right) => compareText(left.name, right.name));
  if (locations.length === 0) {
    skipped.push("设定里没有识别到地点实体，地点冲突检查不会触发。");
  }
  const tracking = await readTracking(realm, root, maxBytes, skipped);
  const fallbackTitle = root === "" ? basenameOf(realm.cwd) : basenameOf(root);
  const title = tracking?.bookTitle ?? fallbackTitle;
  return {
    root,
    title: title === "" ? "当前书" : title,
    settingFiles: docs.length,
    entities,
    aliases,
    locations,
    relationCount: sidecar.relations.length + (sidecarSource?.relationCount ?? 0),
    tracking,
    skipped
  };
}

/** 正文/ 下的 `第N章*.md`（含一层 `正文/<书名|卷>/`）；没有 正文/ 时回退到书根。 */
export async function listConsistencyChapters(
  realm: WorkspaceRealm,
  root: string
): Promise<ConsistencyChapterFile[]> {
  const storyDirectory = joinPath(root, CONSISTENCY_CHAPTER_DIRECTORY);
  const hasStoryDirectory = await isDirectory(realm, storyDirectory);
  const directory = hasStoryDirectory ? storyDirectory : root;
  if (directory === "" && !await isDirectory(realm, "")) return [];
  const chapters: ConsistencyChapterFile[] = [];
  await collectChapterFiles(realm, directory, chapters);
  // 单书放在 正文/<书名>/ 或 正文/<卷>/ 时也纳入（一层），受路径包含约束。
  if (hasStoryDirectory) await collectNestedChapterFiles(realm, storyDirectory, chapters);
  chapters.sort((left, right) => (left.ordinal ?? 0) - (right.ordinal ?? 0) || compareText(left.path, right.path));
  // 超长连载只保留最近的章节，默认章（最新章）才不会被截掉。
  return chapters.length > CONSISTENCY_MAX_CHAPTERS
    ? chapters.slice(-CONSISTENCY_MAX_CHAPTERS)
    : chapters;
}

/** `chapter` 可传工作区相对路径、`正文/` 前缀或章节文件名；找不到必须显式 404。 */
export function selectConsistencyChapter(
  chapters: readonly ConsistencyChapterFile[],
  requested: string | undefined,
  lastChapter: number | null
): ConsistencyChapterFile | null {
  if (requested !== undefined) {
    const normalized = requested.trim().replace(/\\/gu, "/").replace(/^(?:\.\/)+/u, "");
    if (normalized === "") throw new WorkspaceHttpError(400, "chapter 不能为空字符串。");
    const exact = chapters.find((chapter) => chapter.path === normalized);
    const bySuffix = chapters.filter((chapter) => chapter.path.endsWith(`/${normalized}`));
    const byFile = chapters.filter((chapter) => chapter.path === normalized || basenameOf(chapter.path) === normalized);
    const selected = exact ?? bySuffix[0] ?? byFile[0];
    if (selected === undefined) {
      throw new WorkspaceHttpError(404, `没有找到章节：${requested}`);
    }
    return selected;
  }
  if (chapters.length === 0) return null;
  if (lastChapter !== null) {
    const next = chapters.find((chapter) => chapter.ordinal === lastChapter + 1);
    if (next !== undefined) return next;
  }
  return chapters.at(-1) ?? null;
}
