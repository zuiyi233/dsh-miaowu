#!/usr/bin/env node
/**
 * analysis_plan: 拆文库体检、补拆排期与成本估算。
 *
 * 只读 `拆文库/{书名}/` 的元数据（概要、chapter_index.csv、_progress.md、产物文件计数），
 * 写 `.oh-story/analysis-plan/排期.json` 与 `排期.md`。不读原文、不跑模型。
 *
 * 用法：
 *   node analysis_plan.mjs --root <工作区> [--batch-size 30] [--json] [--dry-run] [--budget-only]
 */

import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const LIBRARY_DIR = "拆文库";
export const PLAN_DIR = path.join(".oh-story", "analysis-plan");
export const STAGES = ["stage1", "stage2", "stage3", "stage4", "stage5", "stage6"];
const MAX_READ = 200 * 1024;

class UsageError extends Error {}

function stripBom(value) {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

async function readHead(file, cap = MAX_READ) {
  let handle;
  try { handle = await open(file, "r"); } catch { return null; }
  try {
    const info = await handle.stat();
    const size = Math.min(info.size, cap);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return stripBom(buffer.toString("utf8"));
  } catch { return null; } finally { await handle.close(); }
}

function findLine(text, pattern) {
  if (!text) return null;
  for (const line of text.split(/\r?\n/u)) if (pattern.test(line)) return line.trim();
  return null;
}

export function parseSummary(text) {
  const result = { chapters: 0, wordsWan: 0, genre: "", volumes: [] };
  if (!text) return result;
  const chapters = findLine(text, /总章数\s*[:：]\s*\d+/u);
  if (chapters) result.chapters = Number(chapters.match(/总章数\s*[:：]\s*(\d+)/u)?.[1] ?? 0);
  const words = findLine(text, /总字数\s*[:：]\s*[\d.]+\s*万/u);
  if (words) result.wordsWan = Number(words.match(/([\d.]+)/u)?.[1] ?? 0);
  const genre = findLine(text, /^\s*题材\s*[:：]/u);
  if (genre) result.genre = genre.replace(/^\s*题材\s*[:：]\s*/u, "").trim();
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim()).filter(Boolean);
    if (cells.length !== 3) continue;
    const range = cells[1].match(/第\s*(\d+)\s*[-–—~至]\s*(\d+)\s*章/u);
    if (range) result.volumes.push({ name: cells[0], start: Number(range[1]), end: Number(range[2]) });
  }
  return result;
}

export function parseChapterIndex(text) {
  if (!text) return { chapters: 0, chars: 0 };
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
  if (lines.length < 2) return { chapters: 0, chars: 0 };
  const header = stripBom(lines[0]).split(",").map((cell) => cell.trim().toLowerCase());
  const charsIndex = header.indexOf("char_count");
  let chapters = 0;
  let chars = 0;
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    if (cells.length < 2) continue;
    chapters += 1;
    if (charsIndex >= 0) chars += Number(cells[charsIndex] ?? 0) || 0;
  }
  return { chapters, chars };
}

export function parseProgress(text) {
  const stages = new Map();
  let finalState = "";
  if (!text) return { stages, finalState };
  const stateLine = findLine(text, /最终状态\s*[:：]/u);
  if (stateLine) finalState = stateLine.replace(/^.*最终状态\s*[:：]\s*/u, "").trim();
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^\|\s*(stage\d)\s*\|\s*([^|]+?)\s*\|/u);
    if (match) stages.set(match[1], match[2].trim());
  }
  return { stages, finalState };
}

async function countFiles(dir, suffix) {
  let count = 0;
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(suffix)) count += 1;
    else if (entry.isDirectory()) count += await countFiles(path.join(dir, entry.name), suffix);
  }
  return count;
}

async function exists(file) {
  try { await stat(file); return true; } catch { return false; }
}

/** 估算：中文按 ~1.6 字/token，每批有固定开销。 */
export function estimateCost({ chapters, chars, missingStages, batchSize }) {
  const batches = chapters > 0 ? Math.ceil(chapters / batchSize) : 0;
  const charPerChapter = chapters > 0 ? chars / chapters : 0;
  const tokens = batches * 2000 + chapters * charPerChapter * 0.62 + missingStages.length * 4000;
  const minutes = batches * 6 + missingStages.length * 3;
  return { batches, estimatedTokens: Math.round(tokens), estimatedMinutes: Math.round(minutes) };
}

export async function inspectBook(root, name, batchSize) {
  const dir = path.join(root, LIBRARY_DIR, name);
  const summary = parseSummary(await readHead(path.join(dir, "概要.md")));
  const index = parseChapterIndex(await readHead(path.join(dir, "chapter_index.csv")));
  const progress = parseProgress(await readHead(path.join(dir, "_progress.md")));
  const chapters = summary.chapters || index.chapters;
  const chars = index.chars || Math.round(summary.wordsWan * 10000);
  const summaries = await countFiles(path.join(dir, "章节"), "摘要.md");
  const deep = await countFiles(path.join(dir, "章节"), "深度拆解.md");
  const missingStages = STAGES.filter((stage) => progress.stages.get(stage) !== "completed");
  if (summaries < chapters) {
    // stage2 未覆盖全部章节时，即使标记 completed 也算缺口（拆文样本/半成品）。
    if (!missingStages.includes("stage2")) missingStages.push("stage2");
  }
  const cost = estimateCost({ chapters, chars, missingStages, batchSize });
  return {
    name,
    chapters,
    chars,
    wordsWan: summary.wordsWan || Math.round(chars / 10000),
    genre: summary.genre,
    finalState: progress.finalState,
    stages: STAGES.map((stage) => ({ stage, status: progress.stages.get(stage) ?? "missing" })),
    missingStages,
    coverage: { summaries, deep, ratio: chapters > 0 ? Number((summaries / chapters).toFixed(3)) : 0 },
    hasReport: await exists(path.join(dir, "拆文报告.md")),
    hasStyle: await exists(path.join(dir, "文风.md")),
    ...cost
  };
}

function renderMarkdown(payload) {
  const lines = [
    "# 拆文补拆排期",
    "",
    `共 ${payload.books.length} 本；需要补拆 ${payload.books.filter((book) => book.missingStages.length > 0).length} 本。`,
    "",
    "| 书名 | 章数 | 字数(万) | 已拆摘要 | 缺口 | 批次 | 估算 token | 估算分钟 |",
    "|---|---|---|---|---|---|---|---|"
  ];
  for (const book of payload.books) {
    lines.push(`| ${book.name} | ${book.chapters} | ${book.wordsWan} | ${book.coverage.summaries}/${book.chapters} | ${book.missingStages.join(",") || "无"} | ${book.batches} | ${book.estimatedTokens} | ${book.estimatedMinutes} |`);
  }
  lines.push("", `合计估算：${payload.totals.estimatedTokens} token / ${payload.totals.estimatedMinutes} 分钟（按每批 ${payload.batchSize} 章）。`);
  const todo = payload.books.filter((book) => book.missingStages.length > 0);
  if (todo.length > 0) {
    lines.push("", "## 建议顺序", "");
    for (const book of [...todo].sort((a, b) => a.estimatedTokens - b.estimatedTokens)) {
      lines.push(`- ${book.name}：先补 ${book.missingStages.join("、")}，约 ${book.batches} 批 / ${book.estimatedTokens} token。`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function parseArgs(argv) {
  const args = { root: "", batchSize: 30, json: false, dryRun: false, budgetOnly: false, help: false };
  for (let index = 2; index < argv.length; index += 1) {
    const token = argv[index];
    const [flag, inline] = token.includes("=") ? token.split("=", 2) : [token, null];
    const value = () => {
      if (inline !== null) return inline;
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("-")) throw new UsageError(`${flag} 需要一个值`);
      index += 1;
      return next;
    };
    switch (flag) {
      case "--root": args.root = value(); break;
      case "--batch-size": args.batchSize = Number(value()); break;
      case "--json": args.json = true; break;
      case "--dry-run": args.dryRun = true; break;
      case "--budget-only": args.budgetOnly = true; break;
      case "--help": args.help = true; break;
      default: throw new UsageError(`未知参数：${flag}`);
    }
  }
  return args;
}

function usage() {
  return [
    "Usage:",
    "  node analysis_plan.mjs --root <工作区> [--batch-size 30] [--json] [--dry-run] [--budget-only]",
    "",
    "Reads 拆文库/ metadata only; writes .oh-story/analysis-plan/.",
    ""
  ].join("\n");
}

export async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) { process.stdout.write(usage()); return 0; }
  if (!args.root) throw new UsageError("--root 是必填参数");
  if (!Number.isFinite(args.batchSize) || args.batchSize < 1) throw new UsageError("--batch-size 必须是正数");
  const root = path.resolve(args.root);
  let entries;
  try {
    entries = await readdir(path.join(root, LIBRARY_DIR), { withFileTypes: true });
  } catch {
    throw new UsageError(`没有找到 ${LIBRARY_DIR}/：${root}`);
  }
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (names.length === 0) throw new UsageError(`${LIBRARY_DIR}/ 里没有书目录`);
  const books = [];
  for (const name of names) books.push(await inspectBook(root, name, args.batchSize));
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    tool: "analysis-plan",
    batchSize: args.batchSize,
    books,
    totals: {
      estimatedTokens: books.reduce((sum, book) => sum + book.estimatedTokens, 0),
      estimatedMinutes: books.reduce((sum, book) => sum + book.estimatedMinutes, 0)
    }
  };
  const markdown = renderMarkdown(payload);
  if (!args.dryRun) {
    const dir = path.join(root, PLAN_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "排期.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "排期.md"), markdown, "utf8");
  }
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : markdown);
  if (!args.dryRun && !args.json) process.stdout.write(`\n写出：${PLAN_DIR}/排期.md\n`);
  return 0;
}

async function main() {
  try {
    return await run(process.argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${usage()}`);
      return 1;
    }
    process.stderr.write(`analysis_plan 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
