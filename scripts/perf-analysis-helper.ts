/* global process */

// 拆书解析基准助手:由 scripts/perf-scale.mjs 以 tsx 子进程方式调用(主脚本是 .mjs,
// 无法直接 import 仓库 TS)。这里跑真实的 parseBookTree 管线
// (packages/dsh-plugin/src/services/analysis.ts,解析规则与产品零漂移),对 perf-scale
// 合成的「拆文库/<书>/」树做 收集 → 提取 → 序列化 三段计时,并向 stdout 输出一份 JSON 统计。
// 助手只读工作区,不落盘 sidecar;writeSidecar 的序列化成本单独计入 serializeMs,
// 以便口径「解析耗时 = parseMs = collectMs + extractMs」与预算(2s)对齐。

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import {
  parseBookTree,
  type BookDocInput,
  type ParseFailure
} from "../packages/dsh-plugin/src/services/analysis.js";
import { STATE_SCHEMA_VERSION } from "../packages/dsh-plugin/src/services/state-contract.js";

const LIBRARY_ROOT = "拆文库";
const PROGRESS_FILE = "_progress.md";
// 单文件大小上限与 analysis.ts 的 A4 写联动(WRITE_HOOK_MAX_BYTES)同口径;
// perf-scale 合成语料远小于该值,触发即记 too-large 失败。
const MAX_FILE_BYTES = 2_097_152;
const HELPER_SCHEMA_VERSION = 1;

interface DocCollect {
  readonly files: BookDocInput[];
  readonly failures: ParseFailure[];
}

interface BookStats {
  readonly book: string;
  readonly files: number;
  readonly failures: readonly ParseFailure[];
  readonly collectMs: number;
  readonly extractMs: number;
  readonly parseMs: number;
  readonly serializeMs: number;
  readonly counts: Record<"entities" | "relations" | "timeline" | "foreshadows" | "scenes", number>;
}

interface HelperReport {
  readonly schemaVersion: number;
  readonly tool: "perf-analysis-helper";
  readonly generatedAt: string;
  readonly root: string;
  readonly books: readonly BookStats[];
  readonly totals: {
    readonly books: number;
    readonly files: number;
    readonly failures: number;
    readonly collectMs: number;
    readonly extractMs: number;
    readonly parseMs: number;
    readonly serializeMs: number;
    readonly records: Record<"entities" | "relations" | "timeline" | "foreshadows" | "scenes" | "total", number>;
  };
}

interface HelperOptions {
  readonly root: string;
  readonly json: boolean;
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseHelperArgs(argv: readonly string[]): HelperOptions {
  let root = "";
  let json = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--root") {
      const value = argv[index + 1];
      if (value === undefined || value === "") throw new Error("--root requires a value");
      root = value;
      index += 1;
    } else if (arg === "--json") {
      json = true;
    } else {
      throw new Error(`unknown argument: ${String(arg)}`);
    }
  }
  if (root === "") throw new Error("--root is required");
  return { root, json };
}

/** 递归收集一本书的 md,镜像 analysis.ts collectBookFiles:跳过隐藏文件与 _progress.md,路径用 / 分隔。 */
async function collectBookDocs(root: string, book: string): Promise<DocCollect> {
  const files: BookDocInput[] = [];
  const failures: ParseFailure[] = [];
  const bookRoot = path.join(root, LIBRARY_ROOT, book);
  let info;
  try {
    info = await stat(bookRoot);
  } catch (error) {
    failures.push({ path: `${LIBRARY_ROOT}/${book}`, reason: "read-error", message: textOf(error) });
    return { files, failures };
  }
  if (!info.isDirectory()) {
    failures.push({ path: `${LIBRARY_ROOT}/${book}`, reason: "read-error", message: "拆书目录不是目录。" });
    return { files, failures };
  }
  const walk = async (directory: string, rel: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      // 与 collectBookFiles 一致:目录列举失败记一条 read-error,不拖垮全书。
      failures.push({ path: rel, reason: "read-error", message: textOf(error) });
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const childRel = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(path.join(directory, entry.name), childRel);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === PROGRESS_FILE) continue;
      const doc = await readDocFile(path.join(directory, entry.name), childRel);
      if ("content" in doc) files.push(doc);
      else failures.push(doc);
    }
  };
  await walk(bookRoot, `${LIBRARY_ROOT}/${book}`);
  files.sort((left, right) => (left.path < right.path ? -1 : 1));
  return { files, failures };
}

/** 单文件读取:大小上限 + fatal UTF-8 解码,失败按 ParseFailureReason 归因(与 readTextFile 语义对齐)。 */
async function readDocFile(absolutePath: string, relPath: string): Promise<BookDocInput | ParseFailure> {
  let info;
  try {
    info = await stat(absolutePath);
  } catch (error) {
    return { path: relPath, reason: "read-error", message: textOf(error) };
  }
  if (info.size > MAX_FILE_BYTES) return { path: relPath, reason: "too-large" };
  let bytes: Buffer;
  try {
    bytes = await readFile(absolutePath);
  } catch (error) {
    return { path: relPath, reason: "read-error", message: textOf(error) };
  }
  try {
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // 基准环境没有宿主 fs 的 version,用 mtime 毫秒补齐 sourceFiles 的形状(version 仅做相等比较)。
    return { path: relPath, content, bytes: bytes.byteLength, version: String(Math.round(info.mtimeMs)) };
  } catch {
    return { path: relPath, reason: "not-utf8" };
  }
}

/** 单书计时:collect(走树+读文件)与 extract(parseBookTree)分开计,parseMs = 两者之和。 */
async function measureBook(root: string, book: string): Promise<BookStats> {
  const collectStart = performance.now();
  const { files, failures } = await collectBookDocs(root, book);
  const collectMs = performance.now() - collectStart;
  const extractStart = performance.now();
  const sidecar = parseBookTree(book, files, failures);
  const extractMs = performance.now() - extractStart;
  // writeSidecar 会 JSON.stringify(…, null, 2) 落盘;这里只计序列化成本,不写文件。
  const serializeStart = performance.now();
  JSON.stringify({ ...sidecar, schemaVersion: STATE_SCHEMA_VERSION }, null, 2);
  const serializeMs = performance.now() - serializeStart;
  return {
    book,
    files: files.length,
    failures,
    collectMs: roundMs(collectMs),
    extractMs: roundMs(extractMs),
    parseMs: roundMs(collectMs + extractMs),
    serializeMs: roundMs(serializeMs),
    counts: {
      entities: sidecar.entities.length,
      relations: sidecar.relations.length,
      timeline: sidecar.timeline.length,
      foreshadows: sidecar.foreshadows.length,
      scenes: sidecar.scenes.length
    }
  };
}

async function listAnalysisBooks(root: string): Promise<string[]> {
  const entries = await readdir(path.join(root, LIBRARY_ROOT), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
}

function sumBookStats(stats: readonly BookStats[]): HelperReport["totals"] {
  const records = { entities: 0, relations: 0, timeline: 0, foreshadows: 0, scenes: 0, total: 0 };
  const totals = { books: stats.length, files: 0, failures: 0, collectMs: 0, extractMs: 0, parseMs: 0, serializeMs: 0 };
  for (const stat of stats) {
    totals.files += stat.files;
    totals.failures += stat.failures.length;
    totals.collectMs = roundMs(totals.collectMs + stat.collectMs);
    totals.extractMs = roundMs(totals.extractMs + stat.extractMs);
    totals.parseMs = roundMs(totals.parseMs + stat.parseMs);
    totals.serializeMs = roundMs(totals.serializeMs + stat.serializeMs);
    for (const kind of ["entities", "relations", "timeline", "foreshadows", "scenes"] as const) {
      records[kind] += stat.counts[kind];
    }
  }
  records.total = records.entities + records.relations + records.timeline + records.foreshadows + records.scenes;
  return { ...totals, records };
}

function humanSummary(report: HelperReport): string {
  const totals = report.totals;
  return [
    `books=${totals.books} files=${totals.files} failures=${totals.failures}`,
    `collectMs=${totals.collectMs} extractMs=${totals.extractMs} parseMs=${totals.parseMs} serializeMs=${totals.serializeMs}`,
    `records=${totals.records.total} (${JSON.stringify({ ...totals.records, total: undefined })})`
  ].join("\n") + "\n";
}

async function main(argv: readonly string[]): Promise<number> {
  let options: HelperOptions;
  try {
    options = parseHelperArgs(argv);
  } catch (error) {
    process.stderr.write(`perf-analysis-helper: ${textOf(error)}\nUsage: tsx scripts/perf-analysis-helper.ts --root <dir> [--json]\n`);
    return 2;
  }
  try {
    // 与 parseAllBooks 一致:顺序逐书解析,不做并行。
    const books = await listAnalysisBooks(options.root);
    const stats: BookStats[] = [];
    for (const book of books) stats.push(await measureBook(options.root, book));
    const report: HelperReport = {
      schemaVersion: HELPER_SCHEMA_VERSION,
      tool: "perf-analysis-helper",
      generatedAt: new Date().toISOString(),
      root: options.root,
      books: stats,
      totals: sumBookStats(stats)
    };
    process.stdout.write(options.json ? `${JSON.stringify(report)}\n` : humanSummary(report));
    return 0;
  } catch (error) {
    process.stderr.write(`perf-analysis-helper: ${textOf(error)}\n`);
    return 2;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
