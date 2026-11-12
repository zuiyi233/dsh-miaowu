/**
 * A3 拆书结果结构化:把「拆文库/{书名}/」Markdown 文档树解析为可查询的 sidecar JSON。
 *
 * 设计取舍(与 NarraLume/Scriverse 对照):
 * - NarraLume ImportAnalysis 是"导入分析产出候选";这里是"拆书文档树产出结构化 sidecar",
 *   同样落盘为 JSON、可查询,证据引用同样锚定原文位置(Scriverse 用行 ID, NarraLume 用
 *   [P#] 段号,这里用源 md 路径 + 1-based 行号,人读可直接打开)。
 * - 无本地数据库:sidecar 落 `.oh-story/analysis/{书名}.json`(git 已忽略),走 DSH fs 读写。
 * - 解析器是 rule-based 确定性启发式:规则命中不了就跳过,不误报;未知结构不抛错。
 *   提取器与其规则常量在 analysis-extract.ts(纯文本抽取,无 IO),本文件从它 re-export。
 * - 原子写:DSH FileSystem 没有 rename 原语,writeText 本身是"原子创建或替换",
 *   因此 parse 直接 writeText 覆盖即原子幂等写,不需要 .partial 中转。
 *
 * 批次 A(数据可信度)新增:
 * - A1 失败清单:单文件读取/目录遍历失败记入 sidecar.failures(带原因),不再静默跳过;
 * - A2 增量解析:POST parse 接受可选 { book?, mode? },auto 模式按 sourceFiles 的
 *   bytes+version 判等跳过未变书;orphans 只报告不删除(DSH fs 无删除 API);
 * - A3 schema 校验:sidecar.schemaVersion 必须匹配 STATE_SCHEMA_VERSION,过期书在
 *   query 响应里以 staleBooks 报告;sidecar 是派生数据,升版走重新解析 drop-and-rebuild;
 * - A4 写联动:编辑器保存「拆文库/<书>/」文件后,后台增量重解析该书。
 *
 * 批次 B(查询与展示)新增:
 * - B1 分页:query 支持 limit(缺省 200、上限 1000)/offset(≥0),非法值 400;
 *   响应 { hits, total, staleBooks },total 为分页前命中总数;
 * - B2 拼音双通道:querySidecar 各 kind 匹配字段加拼音通道——纯 ASCII 查询先全拼
 *   includes 再首字母 startsWith(防误报爆炸),任一文本通道命中为 text、仅拼音命中为 pinyin;
 * - B3 时间线排序:extractTimeline 按「第N章/幕/回/节」序数升序在前(中文数字整数合成),
 *   无序数的保持文档序排后(见 analysis-extract.ts)。
 *
 * 批次 C(实体合并质量)新增:
 * - 别名等价归并:X 的某别名等于 Y 的 name(X≠Y)→ X 并入 Y,迭代到不动点(环路/自并有防护),
 *   Y 记录 mergedFrom;详见 analysis-extract.ts 的 mergeAliasEquivalents;
 * - 疑似清单:sidecar.suspicions 列出同 type、名长 ≥3、编辑距离 ≤1 的实体对——
 *   只提示不自动合并(宁漏不误),evidence 取双方首条证据。
 *
 * 纵深三件新增:
 * - 覆盖率:sidecar.coverage 统计「有明确 scope 的二级分节中未产出任何记录的节」
 *   (analysis-extract.ts 的 computeCoverage),parse 摘要带 sections/extracted 概要;
 * - 重解析 diff:重算(auto 命中变化或 force)时与旧 sidecar 对比产出 sidecar.lastDiff,
 *   首次解析缺省,skipped 不动 diff(parse 摘要如实带上次落盘值);
 * - Markdown 报告:GET /oh-story/analysis/report?book= 返回 text/markdown 四节报告,
 *   渲染纯函数见 analysis-report.ts(renderBookReport)。
 */
import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FileSystem, FsTarget } from "@deepseek-ai/dsh-fs";
import {
  send,
  workspaceRealm,
  WorkspaceHttpError,
  type WorkspaceRealm,
  type WorkspaceRouteOptions
} from "../workspace-route.js";
import { onWorkspaceWrite, registerWorkspaceExtension } from "./registry.js";
import { pinyinInitials, pinyinize } from "./pinyin-map.js";
import { STATE_SCHEMA_VERSION } from "./state-contract.js";
import {
  computeCoverage,
  extractEntities,
  extractForeshadows,
  extractRelations,
  extractScenes,
  extractTimeline,
  findSuspiciousPairs,
  mergeAliasEquivalents,
  mergeEntities,
  type AnalysisEntity,
  type AnalysisForeshadow,
  type AnalysisRelation,
  type AnalysisScene,
  type AnalysisTimelineItem,
  type BookDocInput,
  type CoverageReport,
  type SuspiciousPair
} from "./analysis-extract.js";
import {
  coverageSummary,
  diffSidecars,
  isEmptyDiff,
  renderBookReport,
  type SidecarDiff
} from "./analysis-report.js";

// 提取器与其规则常量已拆至 analysis-extract.ts;这里 re-export 保持既有导入面不变。
export {
  extractEntities,
  extractForeshadows,
  extractRelations,
  extractScenes,
  extractTimeline
} from "./analysis-extract.js";
export type {
  AnalysisEntity,
  AnalysisForeshadow,
  AnalysisRelation,
  AnalysisScene,
  AnalysisTimelineItem,
  BookDocInput,
  CoverageReport,
  EntityType,
  EvidenceRef,
  ForeshadowStatus,
  SuspiciousPair
} from "./analysis-extract.js";
export { renderBookReport } from "./analysis-report.js";
export type { ForeshadowStatusChange, SidecarDiff } from "./analysis-report.js";

export const ANALYSIS_EXTENSION_NAME = "oh-story-analysis";
/** 路由层 resolve 出的会话沙箱策略;writeText 第 5 参要它,真机缺省会 403。 */
type AnalysisWritePolicy = ReturnType<WorkspaceRealm["sandboxPolicy"]["resolve"]>;
const LIBRARY_ROOT = "拆文库";
const ANALYSIS_ROOT = ".oh-story/analysis";
const PROGRESS_FILE = "_progress.md";

export interface BookSourceFile {
  readonly path: string;
  readonly bytes: number;
  readonly version: string;
}

export type ParseFailureReason = "too-large" | "not-utf8" | "read-error";

export interface ParseFailure {
  readonly path: string;
  readonly reason: ParseFailureReason;
  readonly message?: string | undefined;
}

export interface BookSidecar {
  readonly book: string;
  readonly parsedAt: string;
  readonly sourceFiles: readonly BookSourceFile[];
  readonly entities: readonly AnalysisEntity[];
  readonly relations: readonly AnalysisRelation[];
  readonly timeline: readonly AnalysisTimelineItem[];
  readonly foreshadows: readonly AnalysisForeshadow[];
  readonly scenes: readonly AnalysisScene[];
  /** A1:单文件读取/目录遍历失败清单;无失败时缺省,不占字段。 */
  readonly failures?: readonly ParseFailure[];
  /** 批次 C:疑似同一实体对(同 type、名长≥3、编辑距离≤1);只提示不自动合并,空清单不占字段。 */
  readonly suspicions?: readonly SuspiciousPair[];
  /** 纵深:覆盖率指标(有明确 scope 的二级分节中未产出记录的节);无分节文档缺省不占字段。 */
  readonly coverage?: CoverageReport;
  /** 纵深:本次重算相对上一版 sidecar 的 diff;首次解析缺省不占字段。 */
  readonly lastDiff?: SidecarDiff;
}

export interface BookSummary {
  readonly book: string;
  readonly entityCount: number;
  readonly relationCount: number;
  readonly timelineCount: number;
  readonly foreshadowCount: number;
  readonly sceneCount: number;
}

export type ParseMode = "auto" | "force";

export interface ParseOptions {
  /** 只解析这一本书;缺省为全书。 */
  readonly book?: string | undefined;
  /** auto=按 sourceFiles 判等跳过未变书;force=无条件重解析。缺省 auto。 */
  readonly mode?: ParseMode;
}

/** 单书解析回报:BookSummary 加上本次增量语义(changed/skipped 互斥)与覆盖率/重解析 diff 概要。 */
export interface ParseBookReport extends BookSummary {
  readonly changed: boolean;
  readonly skipped: boolean;
  readonly failureCount: number;
  /** 纵深:覆盖率概要;sidecar 无 coverage(无分节文档)时为 {sections:0, extracted:0}。 */
  readonly coverage: { readonly sections: number; readonly extracted: number };
  /** 纵深:本次重算的 diff;首次解析缺省;skipped 的书如实带上次落盘的 diff。 */
  readonly lastDiff?: SidecarDiff;
}

export interface ParseAllResult {
  readonly books: readonly ParseBookReport[];
  /** sidecar 还在而「拆文库/<书>/」目录已消失的书名;只报告不删除。 */
  readonly orphans: readonly string[];
}

export type AnalysisKind = "entity" | "relation" | "timeline" | "foreshadow" | "scene";

export type QueryHitVia = "text" | "pinyin";

export interface QueryHit {
  readonly book: string;
  readonly kind: AnalysisKind;
  /** B2:命中通道——任一文本通道命中为 text,仅拼音通道命中为 pinyin;空查询恒为 text。 */
  readonly via: QueryHitVia;
  readonly record:
    | AnalysisEntity
    | AnalysisRelation
    | AnalysisTimelineItem
    | AnalysisForeshadow
    | AnalysisScene;
}

export interface QueryResult {
  readonly hits: QueryHit[];
  /** B1:分页前命中总数;hits 是 limit/offset 截断后的窗口。 */
  readonly total: number;
  /** A3:schema 过期被跳过的书名清单;重建靠 POST parse 的 auto 重建。 */
  readonly staleBooks: string[];
}

/** 测试用内存 fs 只需实现这六个方法;真实 FileSystem 结构兼容,可直接传入。 */
export type AnalysisFs = Pick<
  FileSystem,
  "resolve" | "contains" | "stat" | "listDir" | "readBytes" | "writeText"
>;

export function parseBookTree(
  book: string,
  files: readonly BookDocInput[],
  failures: readonly ParseFailure[] = []
): BookSidecar {
  const docs = files.filter((file) => file.path.endsWith(".md") && !file.path.endsWith(PROGRESS_FILE));
  // 批次 C:先完全同名合并,再别名等价归并(迭代到不动点);疑似清单对归并后实体集
  // 两两判定,只提示不合并(宁漏不误)。
  const entities = mergeAliasEquivalents(mergeEntities(extractEntities(docs)));
  const suspicions = findSuspiciousPairs(entities);
  const relations = extractRelations(docs);
  const timeline = extractTimeline(docs);
  const foreshadows = extractForeshadows(docs);
  const scenes = extractScenes(docs);
  // 纵深:覆盖率——合并/归并后的累加证据反查所在二级节,任一证据行落入即算命中。
  const coverage = computeCoverage(docs, [
    ...entities.flatMap((item) => item.evidence),
    ...relations.flatMap((item) => item.evidence),
    ...timeline.flatMap((item) => item.evidence),
    ...foreshadows.flatMap((item) => item.evidence),
    ...scenes.flatMap((item) => item.evidence)
  ]);
  return {
    book,
    parsedAt: new Date().toISOString(),
    sourceFiles: docs.map((file) => ({ path: file.path, bytes: file.bytes, version: file.version })),
    entities,
    relations,
    timeline,
    foreshadows,
    scenes,
    // A1/C:失败与疑似清单只在非空时落盘,空清单不占字段(对旧 sidecar 消费方零扰动)。
    ...(failures.length > 0 ? { failures: [...failures] } : {}),
    ...(suspicions.length > 0 ? { suspicions } : {}),
    // 纵深:coverage 只在有分节文档时落盘(无分节文档无指标意义)。
    ...(coverage.sections > 0 ? { coverage } : {})
  };
}

export function summarizeBook(sidecar: BookSidecar): BookSummary {
  return {
    book: sidecar.book,
    entityCount: sidecar.entities.length,
    relationCount: sidecar.relations.length,
    timelineCount: sidecar.timeline.length,
    foreshadowCount: sidecar.foreshadows.length,
    sceneCount: sidecar.scenes.length
  };
}

const KIND_VALUES: readonly AnalysisKind[] = ["entity", "relation", "timeline", "foreshadow", "scene"];

export function isAnalysisKind(value: string): value is AnalysisKind {
  return (KIND_VALUES as readonly string[]).includes(value);
}

// —— B1 分页口径(对齐 search.ts 的 DEFAULT_LIMIT/MAX_LIMIT) ——
export const QUERY_DEFAULT_LIMIT = 200;
export const QUERY_MAX_LIMIT = 1000;

/**
 * B1:limit/offset URL 参数解析。缺省/空串回落默认(对齐 search.ts parseLimit 口径);
 * 非法值显式 400——比 search.ts 的静默回落严格:拆书查询的分页错误属于调用方 bug,要暴露。
 */
export function parseQueryPaging(rawLimit: string | null, rawOffset: string | null): { limit: number; offset: number } {
  const limit = rawLimit === null || rawLimit === "" ? QUERY_DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new WorkspaceHttpError(400, "limit 必须是正整数。");
  const offset = rawOffset === null || rawOffset === "" ? 0 : Number(rawOffset);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new WorkspaceHttpError(400, "offset 必须是非负整数。");
  return { limit: Math.min(limit, QUERY_MAX_LIMIT), offset };
}

/** 拼音查询通道只在 query 纯可打印 ASCII 时启用:中英混合的拼音化语义不明,宁可不用(漏报好过误报)。码点判断避开 no-control-regex。 */
function isPrintableAscii(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

export function querySidecar(
  sidecar: BookSidecar,
  kind: AnalysisKind | "all" | undefined,
  query: string
): QueryHit[] {
  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const ascii = trimmed !== "" && isPrintableAscii(trimmed);
  const fullPinyin = ascii ? pinyinize(trimmed) : "";
  const initials = ascii ? pinyinInitials(trimmed) : "";
  // B2:通道优先级=文本子串 > 全拼 includes > 首字母 startsWith;首字母用 startsWith
  // 防误报爆炸(任意中部双字母组合都能蹭中)。空查询=全量返回,与既有子串语义一致,恒标 text。
  const hitVia = (fields: readonly (string | undefined)[]): QueryHitVia | undefined => {
    if (needle === "") return "text";
    for (const field of fields) {
      if ((field ?? "").toLowerCase().includes(needle)) return "text";
    }
    if (fullPinyin !== "") {
      for (const field of fields) {
        if (pinyinize(field ?? "").includes(fullPinyin)) return "pinyin";
      }
    }
    if (initials !== "") {
      for (const field of fields) {
        if (pinyinInitials(field ?? "").startsWith(initials)) return "pinyin";
      }
    }
    return undefined;
  };
  const want = (candidate: AnalysisKind): boolean => kind === undefined || kind === "all" || kind === candidate;
  const hits: QueryHit[] = [];
  const collect = (kindName: AnalysisKind, via: QueryHitVia | undefined, record: QueryHit["record"]): void => {
    if (via !== undefined) hits.push({ book: sidecar.book, kind: kindName, via, record });
  };
  if (want("entity")) {
    for (const record of sidecar.entities) {
      collect("entity", hitVia([record.name, ...record.aliases, record.type]), record);
    }
  }
  if (want("relation")) {
    for (const record of sidecar.relations) {
      collect("relation", hitVia([record.from, record.to, record.kind]), record);
    }
  }
  if (want("timeline")) {
    for (const record of sidecar.timeline) {
      collect("timeline", hitVia([record.label, record.at]), record);
    }
  }
  if (want("foreshadow")) {
    for (const record of sidecar.foreshadows) {
      collect("foreshadow", hitVia([record.title, record.note, record.status]), record);
    }
  }
  if (want("scene")) {
    for (const record of sidecar.scenes) {
      collect("scene", hitVia([record.title]), record);
    }
  }
  return hits;
}

type RealmRoot = Parameters<AnalysisFs["contains"]>[0];
type DirTarget = Parameters<AnalysisFs["listDir"]>[0];

async function resolveInside(fs: AnalysisFs, cwd: string, root: RealmRoot, rel: string): Promise<FsTarget> {
  const target = await fs.resolve(rel, { cwd });
  if (!fs.contains(root, target)) throw new WorkspaceHttpError(403, "文件路径离开了 DSH 工作目录。");
  return target;
}

interface TextFile {
  readonly content: string;
  readonly bytes: number;
  readonly version: string;
}

async function readTextFile(fs: AnalysisFs, target: FsTarget, maxBytes: number): Promise<TextFile> {
  const info = await fs.stat(target);
  if (info?.type !== "file") throw new WorkspaceHttpError(404, "文件不存在。");
  if (info.size !== undefined && info.size > maxBytes) throw new WorkspaceHttpError(413, "文件超过工作台大小限制。");
  const bytes = await fs.readBytes(target, undefined, maxBytes);
  try {
    return { content: new TextDecoder("utf-8", { fatal: true }).decode(bytes), bytes: bytes.byteLength, version: String(info.version) };
  } catch {
    throw new WorkspaceHttpError(415, "文件不是有效的 UTF-8 文本。");
  }
}

/** A1:读取失败按 WorkspaceHttpError 状态码归因;非 HTTP 语义的异常(如 stat/listDir 故障)兜底 read-error。 */
function failureOf(path: string, error: unknown): ParseFailure {
  let reason: ParseFailureReason = "read-error";
  if (error instanceof WorkspaceHttpError) {
    if (error.status === 413) reason = "too-large";
    else if (error.status === 415) reason = "not-utf8";
  }
  const message = error instanceof Error && error.message !== "" ? error.message : undefined;
  return message === undefined ? { path, reason } : { path, reason, message };
}

/**
 * 递归收集一本书的 md(跳过 _progress.md 与隐藏文件)。
 * A1:失败不再静默跳过——单文件读取失败(含其 stat)与目录列举失败都记入 failures,
 * 其余文件照常解析;全书仍产出 sidecar,失败随 sidecar 落盘可见。
 */
async function collectBookFiles(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot,
  book: string,
  maxBytes: number
): Promise<{ files: BookDocInput[]; failures: ParseFailure[] }> {
  const bookRoot = await resolveInside(fs, cwd, root, `${LIBRARY_ROOT}/${book}`);
  const files: BookDocInput[] = [];
  const failures: ParseFailure[] = [];
  let info;
  try {
    info = await fs.stat(bookRoot);
  } catch (error) {
    failures.push(failureOf(`${LIBRARY_ROOT}/${book}`, error));
    return { files, failures };
  }
  if (info?.type !== "directory") return { files, failures };
  const walk = async (target: DirTarget, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.listDir(target);
    } catch (error) {
      // 目录列举失败:该子树整体放弃并记一条 read-error,不拖垮全书解析。
      failures.push(failureOf(rel, error));
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const childRel = `${rel}/${entry.name}`;
      if (entry.type === "directory") {
        await walk(entry.target, childRel);
        continue;
      }
      if (!entry.name.endsWith(".md") || entry.name === PROGRESS_FILE) continue;
      try {
        const file = await readTextFile(fs, entry.target, maxBytes);
        files.push({ path: childRel, content: file.content, bytes: file.bytes, version: file.version });
      } catch (error) {
        failures.push(failureOf(childRel, error));
      }
    }
  };
  await walk(bookRoot, `${LIBRARY_ROOT}/${book}`);
  return { files: files.sort((left, right) => (left.path < right.path ? -1 : 1)), failures };
}

export async function listAnalysisBooks(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot
): Promise<string[]> {
  const library = await resolveInside(fs, cwd, root, LIBRARY_ROOT);
  const info = await fs.stat(library);
  if (info === undefined) return [];
  if (info.type !== "directory") throw new WorkspaceHttpError(415, "拆文库不是目录。");
  const books: string[] = [];
  for (const entry of await fs.listDir(library)) {
    if (entry.type === "directory" && !entry.name.startsWith(".")) books.push(entry.name);
  }
  return books.sort();
}

export async function writeSidecar(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot,
  sidecar: BookSidecar,
  writePolicy?: AnalysisWritePolicy
): Promise<string> {
  const path = `${ANALYSIS_ROOT}/${sidecar.book}.json`;
  const target = await resolveInside(fs, cwd, root, path);
  // 沙箱策略必须随写透传(与 workspace-route/audiobook 同模式):真机宿主对缺
  // 省策略的插件写入按默认拒绝(403「当前 DSH 权限不允许修改该文件」),隔离
  // 冒烟宿主的后端宽松才掩盖了这一点(真机走查实测)。
  await fs.writeText(target, `${JSON.stringify({ ...sidecar, schemaVersion: STATE_SCHEMA_VERSION }, null, 2)}\n`, undefined, undefined, writePolicy);
  return path;
}

/** 只验形状不验版本:用于把「schema 过期」从「彻底损坏」里分类出来。 */
function sidecarShape(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.book === "string" &&
    Array.isArray(record.entities) &&
    Array.isArray(record.relations) &&
    Array.isArray(record.timeline) &&
    Array.isArray(record.foreshadows) &&
    Array.isArray(record.scenes)
  );
}

/**
 * A3:schemaVersion 必须与 STATE_SCHEMA_VERSION 一致,不匹配视为损坏(readSidecar → undefined)。
 * failures 对缺失容忍,出现则必须是数组。
 * 本轮只加可选字段不升版本;sidecar 是派生数据,未来升版走重新解析 drop-and-rebuild,
 * 不进 state-migrations。
 */
function validSidecar(value: unknown): value is BookSidecar {
  if (!sidecarShape(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    record.schemaVersion === STATE_SCHEMA_VERSION &&
    (record.failures === undefined || Array.isArray(record.failures)) &&
    (record.suspicions === undefined || Array.isArray(record.suspicions))
  );
}

/** schema 过期:形状像一本 sidecar,但版本不是本构建写出的版本(缺 schemaVersion 视为 legacy 0)。 */
function staleSidecar(value: unknown): boolean {
  return sidecarShape(value) && (value as Record<string, unknown>).schemaVersion !== STATE_SCHEMA_VERSION;
}

type SidecarLoad =
  | { readonly status: "ok"; readonly sidecar: BookSidecar }
  | { readonly status: "stale" }
  | { readonly status: "corrupt" }
  | { readonly status: "missing" };

async function loadSidecar(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot,
  book: string,
  maxBytes: number
): Promise<SidecarLoad> {
  let value: unknown;
  try {
    const target = await resolveInside(fs, cwd, root, `${ANALYSIS_ROOT}/${book}.json`);
    const file = await readTextFile(fs, target, maxBytes);
    value = JSON.parse(file.content) as unknown;
  } catch (error) {
    // 文件不存在是常态(missing);其余读取失败与 JSON 解析失败按 corrupt 处理。
    if (error instanceof WorkspaceHttpError && error.status === 404) return { status: "missing" };
    return { status: "corrupt" };
  }
  if (validSidecar(value)) return { status: "ok", sidecar: value };
  if (staleSidecar(value)) return { status: "stale" };
  return { status: "corrupt" };
}

/** 非 ok 的 sidecar 一律降级为 undefined:查询视为空,parse 可覆盖重建。 */
export async function readSidecar(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot,
  book: string,
  maxBytes: number
): Promise<BookSidecar | undefined> {
  const loaded = await loadSidecar(fs, cwd, root, book, maxBytes);
  return loaded.status === "ok" ? loaded.sidecar : undefined;
}

export async function listSidecarBooks(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot
): Promise<string[]> {
  try {
    const directory = await resolveInside(fs, cwd, root, ANALYSIS_ROOT);
    if ((await fs.stat(directory))?.type !== "directory") return [];
    const books: string[] = [];
    for (const entry of await fs.listDir(directory)) {
      if (entry.type === "file" && entry.name.endsWith(".json")) books.push(entry.name.slice(0, -5));
    }
    return books.sort();
  } catch {
    return [];
  }
}

/**
 * 与 sidecar.sourceFiles 逐项对表:路径集合一致且每文件 bytes+version 相等才算未变。
 * version 用相等比较不比大小——宿主 fs 的 version 不保证单调,宁可重算不漏算。
 */
function sidecarUpToDate(sidecar: BookSidecar, files: readonly BookDocInput[]): boolean {
  if (sidecar.sourceFiles.length !== files.length) return false;
  const recorded = new Map(sidecar.sourceFiles.map((file) => [file.path, file]));
  for (const file of files) {
    const known = recorded.get(file.path);
    if (known === undefined || known.bytes !== file.bytes || known.version !== file.version) return false;
  }
  return true;
}

async function parseSingleBook(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot,
  book: string,
  maxBytes: number,
  mode: ParseMode,
  writePolicy?: AnalysisWritePolicy
): Promise<ParseBookReport> {
  const { files, failures } = await collectBookFiles(fs, cwd, root, book, maxBytes);
  // 旧 sidecar 一次读入:auto 跳过判定与重算 diff 都要用(force 也读,只为 diff 基线)。
  const existing = await readSidecar(fs, cwd, root, book, maxBytes);
  if (mode === "auto" && existing !== undefined && failures.length === 0 && sidecarUpToDate(existing, files)) {
    // auto 跳过条件:文件集合与 bytes+version 完全一致,且本次扫描无失败。
    // failures 非空强制视为 changed——失败重试语义,不让暂时读不出的文件把结果冻结在旧值。
    // skipped:sidecar 一字不动,摘要如实带上次落盘的 diff 与覆盖率。
    return {
      ...summarizeBook(existing),
      changed: false,
      skipped: true,
      failureCount: existing.failures?.length ?? 0,
      coverage: coverageSummary(existing),
      ...(existing.lastDiff === undefined ? {} : { lastDiff: existing.lastDiff })
    };
  }
  const sidecar = parseBookTree(book, files, failures);
  // 纵深:重算(auto 命中变化或 force)与旧版对比产出 lastDiff;首次解析或零变化时不落字段。
  const diff = existing === undefined ? undefined : diffSidecars(existing, sidecar);
  const withDiff = diff === undefined || isEmptyDiff(diff) ? sidecar : { ...sidecar, lastDiff: diff };
  await writeSidecar(fs, cwd, root, withDiff, writePolicy);
  return {
    ...summarizeBook(withDiff),
    changed: true,
    skipped: false,
    failureCount: withDiff.failures?.length ?? 0,
    coverage: coverageSummary(withDiff),
    ...(withDiff.lastDiff === undefined ? {} : { lastDiff: withDiff.lastDiff })
  };
}

export async function parseAllBooks(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot,
  maxBytes: number,
  options: ParseOptions = {},
  writePolicy?: AnalysisWritePolicy
): Promise<ParseAllResult> {
  const mode = options.mode ?? "auto";
  const libraryBooks = await listAnalysisBooks(fs, cwd, root);
  if (options.book !== undefined) {
    if (!safeBookName(options.book)) throw new WorkspaceHttpError(400, "book 参数非法。");
    if (!libraryBooks.includes(options.book)) throw new WorkspaceHttpError(404, "拆文库下没有这本书。");
  }
  const targets = options.book === undefined ? libraryBooks : [options.book];
  const books: ParseBookReport[] = [];
  for (const book of targets) {
    books.push(await parseSingleBook(fs, cwd, root, book, maxBytes, mode, writePolicy));
  }
  // orphans:sidecar 存在而「拆文库/<书>/」已消失的书。只报告不删除(DSH fs 无删除 API)。
  const orphans = (await listSidecarBooks(fs, cwd, root)).filter((name) => !libraryBooks.includes(name));
  return { books, orphans };
}

export async function queryAnalysis(
  fs: AnalysisFs,
  cwd: string,
  root: RealmRoot,
  book: string | undefined,
  kind: AnalysisKind | "all",
  query: string,
  maxBytes: number,
  limit: number = QUERY_DEFAULT_LIMIT,
  offset: number = 0
): Promise<QueryResult> {
  // 服务层防御与路由 400 同语义:直接调用方传非法值也显式失败,不静默修正。
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new WorkspaceHttpError(400, "limit 必须是正整数。");
  if (!Number.isSafeInteger(offset) || offset < 0) throw new WorkspaceHttpError(400, "offset 必须是非负整数。");
  const names = book === undefined ? await listSidecarBooks(fs, cwd, root) : [book];
  const allHits: QueryHit[] = [];
  const staleBooks: string[] = [];
  for (const name of names) {
    const loaded = await loadSidecar(fs, cwd, root, name, maxBytes);
    if (loaded.status === "ok") allHits.push(...querySidecar(loaded.sidecar, kind, query));
    else if (loaded.status === "stale") staleBooks.push(name);
  }
  // B1:total 为分页前总数;hits 是 [offset, offset+limit) 窗口(offset 越过总数自然为空)。
  return {
    hits: allHits.slice(offset, offset + Math.min(limit, QUERY_MAX_LIMIT)),
    total: allHits.length,
    staleBooks
  };
}

function safeBookName(book: string): boolean {
  return book !== "" && !book.includes("/") && !book.includes("\\") && book !== "." && book !== "..";
}

/** POST /parse 兼容空请求体(客户端 fetch 无 body):空体视为 {},非空体必须是 JSON 对象。 */
async function optionalJsonBody(request: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Uint8Array>) {
    const value = Buffer.from(chunk);
    size += value.byteLength;
    if (size > maxBytes) throw new WorkspaceHttpError(413, "请求内容过大。");
    chunks.push(value);
  }
  if (chunks.length === 0) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new WorkspaceHttpError(400, "请求必须是 JSON 对象。");
  }
}

/** report 路由的 markdown 响应:头部口径对齐 send();错误仍由 WorkspaceHttpError 统一通道处理。 */
function sendMarkdown(response: ServerResponse, body: string): void {
  const payload = `${body}\n`;
  response.writeHead(200, {
    "content-type": "text/markdown; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(payload);
}

async function handleAnalysis(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse,
  options: WorkspaceRouteOptions
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/oh-story/analysis/parse" && request.method === "POST") {
    const realm = await workspaceRealm(context, url);
    // A2:可选 JSON body { book?, mode? };空 body 保持旧行为(全书 auto)。
    const body = await optionalJsonBody(request, options.maxBytes);
    let book: string | undefined;
    if (body.book !== undefined) {
      if (typeof body.book !== "string") throw new WorkspaceHttpError(400, "book 必须是字符串。");
      book = body.book === "" ? undefined : body.book;
    }
    let mode: ParseMode = "auto";
    if (body.mode !== undefined) {
      if (body.mode !== "auto" && body.mode !== "force") throw new WorkspaceHttpError(400, "mode 必须是 auto 或 force。");
      mode = body.mode;
    }
    const result = await parseAllBooks(realm.fs, realm.cwd, realm.root, options.maxBytes, { book, mode }, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
    send(response, 200, { books: result.books, orphans: result.orphans });
    return true;
  }
  if (url.pathname === "/oh-story/analysis/query" && request.method === "GET") {
    const realm = await workspaceRealm(context, url);
    const kindParam = url.searchParams.get("kind") ?? "all";
    if (!isAnalysisKind(kindParam) && kindParam !== "all") {
      throw new WorkspaceHttpError(400, "kind 必须是 entity/relation/timeline/foreshadow/scene 之一。");
    }
    const bookParam = url.searchParams.get("book") ?? undefined;
    const book = bookParam === "" ? undefined : bookParam;
    if (book !== undefined && !safeBookName(book)) throw new WorkspaceHttpError(400, "book 参数非法。");
    // B1:limit 缺省 200、上限 1000,offset ≥0;非法值 400(见 parseQueryPaging)。
    const paging = parseQueryPaging(url.searchParams.get("limit"), url.searchParams.get("offset"));
    const result = await queryAnalysis(
      realm.fs,
      realm.cwd,
      realm.root,
      book,
      kindParam,
      url.searchParams.get("q") ?? "",
      options.maxBytes,
      paging.limit,
      paging.offset
    );
    // 响应 { hits, total, staleBooks }——total=分页前命中总数,staleBooks=schema 过期书名。
    send(response, 200, { hits: result.hits, total: result.total, staleBooks: result.staleBooks });
    return true;
  }
  if (url.pathname === "/oh-story/analysis/export" && request.method === "GET") {
    const realm = await workspaceRealm(context, url);
    const book = url.searchParams.get("book") ?? "";
    if (!safeBookName(book)) throw new WorkspaceHttpError(400, "缺少或非法的 book 参数。");
    const sidecar = await readSidecar(realm.fs, realm.cwd, realm.root, book, options.maxBytes);
    if (sidecar === undefined) {
      throw new WorkspaceHttpError(404, "该书尚未解析或 sidecar 已损坏,请先 POST /oh-story/analysis/parse。");
    }
    send(response, 200, sidecar);
    return true;
  }
  if (url.pathname === "/oh-story/analysis/report" && request.method === "GET") {
    const realm = await workspaceRealm(context, url);
    const book = url.searchParams.get("book") ?? "";
    if (!safeBookName(book)) throw new WorkspaceHttpError(400, "缺少或非法的 book 参数。");
    const sidecar = await readSidecar(realm.fs, realm.cwd, realm.root, book, options.maxBytes);
    if (sidecar === undefined) {
      throw new WorkspaceHttpError(404, "该书尚未解析或 sidecar 已损坏,请先 POST /oh-story/analysis/parse。");
    }
    // 纵深:Markdown 报告(人物卡/关系表/时间线/伏笔清单),渲染为纯函数见 analysis-report.ts。
    sendMarkdown(response, renderBookReport(sidecar));
    return true;
  }
  return false;
}

registerWorkspaceExtension({ name: ANALYSIS_EXTENSION_NAME, handle: handleAnalysis });

// —— A4 写联动 ——
//
// 编辑器 CAS 保存(PUT /oh-story/file)成功后经 notifyWorkspaceWrite 广播;事件 path 落在
// 「拆文库/<书>/」下时,对该书做一次后台 auto 增量解析(sourceFiles 判等,未变即跳过)。
//
// 覆盖面限制(有意为之,注释留档):
// - 只有走编辑器保存路线的写入会触发事件;宿主 agent 工具直写、插件内部 writeText 都
//   不经过该事件。这类改动的失效靠拆书面板打开时的 auto 解析兜底——面板刷新会调
//   POST parse,parseSingleBook 比对 sourceFiles 的 bytes+version,变了就重解析。
// - WorkspaceRealm 不携带 maxBytes,这里用与 editorMaxBytes 缺省一致的模块常量;
//   配置抬高上限时,超出部分会以 too-large 记入 failures(A1),面板手动解析
//   (带真实 maxBytes)仍是权威口径。

const WRITE_HOOK_MAX_BYTES = 2_097_152;
const WRITE_REPARSE_DEBOUNCE_MS = 500;

interface BookReparseState {
  timer: ReturnType<typeof setTimeout> | undefined;
  running: boolean;
  rerun: boolean;
}

const bookReparseStates = new Map<string, BookReparseState>();

/** 从写事件路径提取书名:「拆文库/<书>/<文件>」;拆文库根文件不属于任何书。 */
function bookOfWritePath(path: string): string | undefined {
  if (!path.startsWith(`${LIBRARY_ROOT}/`)) return undefined;
  const rest = path.slice(LIBRARY_ROOT.length + 1);
  const slash = rest.indexOf("/");
  return slash <= 0 ? undefined : rest.slice(0, slash);
}

async function runBookReparse(book: string, realm: WorkspaceRealm): Promise<void> {
  const state = bookReparseStates.get(book);
  if (state === undefined) return;
  if (state.running) {
    // per-book in-flight 去重:解析进行中又到达触发,收尾后由当前运行兜底重跑一次。
    state.rerun = true;
    return;
  }
  // 循环而非递归:重跑期间到达的触发就地消化,连续保存不堆叠调用栈。
  for (;;) {
    state.running = true;
    try {
      await parseAllBooks(realm.fs, realm.cwd, realm.root, WRITE_HOOK_MAX_BYTES, { book, mode: "auto" }, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
    } catch (error) {
      // 失败只留痕,绝不影响保存;面板下一次手动解析仍可重建。
      console.error(`[oh-story-analysis] 拆文库「${book}」后台增量重解析失败:`, error);
    } finally {
      state.running = false;
    }
    if (!state.rerun) return;
    state.rerun = false;
  }
}

function scheduleBookReparse(book: string, realm: WorkspaceRealm): void {
  const existing = bookReparseStates.get(book);
  const state: BookReparseState = existing ?? { timer: undefined, running: false, rerun: false };
  if (existing === undefined) bookReparseStates.set(book, state);
  if (state.timer !== undefined) clearTimeout(state.timer);
  // per-book 短 debounce:连续保存合并成一次后台解析;监听器本身同步返回(fire-and-forget)。
  state.timer = setTimeout(() => {
    state.timer = undefined;
    void runBookReparse(book, realm).catch((error: unknown) => {
      console.error(`[oh-story-analysis] 拆文库「${book}」后台重解析异常退出:`, error);
    });
  }, WRITE_REPARSE_DEBOUNCE_MS);
}

onWorkspaceWrite((event) => {
  const book = bookOfWritePath(event.path);
  if (book === undefined) return;
  scheduleBookReparse(book, event.realm);
});

export function registerAnalysisService(): void {
  // 解析服务在模块顶层已注册;保留该函数以兼容占位模块的具名导入。
}
