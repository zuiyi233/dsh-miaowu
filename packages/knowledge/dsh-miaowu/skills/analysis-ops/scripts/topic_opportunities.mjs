#!/usr/bin/env node
/**
 * topic_opportunities: 选题机会图谱。
 *
 * 模型读拆文质量、市场图谱与对标语义评估后，把「哪些题材组合缺位、为什么」写进
 * `.oh-story/market-map/机会评估.json`；本脚本只校验、合并与渲染，不替模型判断。
 *
 * 用法：node topic_opportunities.mjs --root <工作区> [--json] [--dry-run]
 */

import { mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const MARKET_DIR = path.join(".oh-story", "market-map");
export const QUALITY_DIR = path.join(".oh-story", "analysis-quality");
export const BENCHMARK_DIR = path.join(".oh-story", "benchmark");
const MAX_READ = 256 * 1024;

class UsageError extends Error {}

async function readHead(file) {
  let handle;
  try { handle = await open(file, "r"); } catch { return null; }
  try {
    const info = await handle.stat();
    const buffer = Buffer.alloc(Math.min(info.size, MAX_READ));
    await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8").replace(/^\ufeff/u, "");
  } catch { return null; } finally { await handle.close(); }
}

async function readJson(file) {
  const raw = await readHead(file);
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function listDir(dir) {
  try { return await readdir(dir, { withFileTypes: true }); } catch { return []; }
}

function confidence(value) {
  return ["high", "medium", "low"].includes(value) ? value : "medium";
}

function parseOpportunity(text) {
  if (!text) return { gaps: [], saturation: [], warnings: ["未找到 机会评估.json：脚本只汇总现有数据，不替模型判断选题缺口"] };
  let payload;
  try { payload = JSON.parse(text); } catch { return { gaps: [], saturation: [], warnings: ["机会评估.json 不是合法 JSON，已忽略"] }; }
  const warnings = [];
  const gaps = [];
  const seen = new Set();
  for (const item of Array.isArray(payload.gaps) ? payload.gaps : []) {
    if (typeof item !== "object" || item === null) continue;
    const positioning = typeof item.positioning === "string" ? item.positioning.trim() : "";
    const why = typeof item.why === "string" ? item.why.trim() : "";
    if (positioning === "" || why === "") {
      warnings.push("机会评估.json 有缺口项缺 positioning 或 why，已忽略");
      continue;
    }
    if (seen.has(positioning)) {
      warnings.push(`机会评估.json 重复缺口：${positioning}`);
      continue;
    }
    seen.add(positioning);
    gaps.push({
      positioning,
      why,
      evidence: Array.isArray(item.evidence) ? item.evidence.filter((name) => typeof name === "string") : [],
      confidence: confidence(item.confidence)
    });
  }
  const saturation = [];
  for (const item of Array.isArray(payload.saturation) ? payload.saturation : []) {
    if (typeof item !== "object" || item === null) continue;
    const genre = typeof item.genre === "string" ? item.genre.trim() : "";
    const note = typeof item.note === "string" ? item.note.trim() : "";
    if (genre === "" || note === "") continue;
    saturation.push({ genre, note });
  }
  return { gaps, saturation, warnings };
}

export async function buildOpportunities(root) {
  const qualityRaw = await readJson(path.join(root, QUALITY_DIR, "质量分.json"));
  const marketRaw = await readJson(path.join(root, MARKET_DIR, "图谱.json"));
  const semantic = new Map();
  for (const entry of await listDir(path.join(root, BENCHMARK_DIR))) {
    if (!entry.isDirectory()) continue;
    const payload = await readJson(path.join(root, BENCHMARK_DIR, entry.name, "语义评估.json"));
    if (payload === null || typeof payload.books !== "object" || payload.books === null) continue;
    for (const [name, value] of Object.entries(payload.books)) {
      if (typeof value === "object" && value !== null && !semantic.has(name)) semantic.set(name, value);
    }
  }
  const quality = new Map((Array.isArray(qualityRaw?.books) ? qualityRaw.books : []).map((book) => [book.name, book]));
  const market = Array.isArray(marketRaw?.books) ? marketRaw.books : [];
  const books = market.map((book) => ({
    name: book.name,
    genre: book.genre ?? "",
    chapters: book.chapters ?? 0,
    payoffEvery: book.payoffEvery ?? null,
    qualityScore: quality.get(book.name)?.score ?? null,
    qualitySource: quality.get(book.name)?.scoreSource ?? null,
    semanticGenre: typeof semantic.get(book.name)?.genre === "number" ? semantic.get(book.name).genre : null,
    semanticRationale: typeof semantic.get(book.name)?.rationale === "string" ? semantic.get(book.name).rationale : ""
  }));
  const parsed = parseOpportunity(await readHead(path.join(root, MARKET_DIR, "机会评估.json")));
  const warnings = [...parsed.warnings];
  const known = new Set(books.map((book) => book.name));
  for (const gap of parsed.gaps) {
    for (const name of gap.evidence) if (!known.has(name)) warnings.push(`缺口「${gap.positioning}」引用了未知书目：${name}`);
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    books,
    gaps: parsed.gaps,
    saturation: parsed.saturation,
    warnings
  };
}

function renderMarkdown(payload) {
  const lines = [
    "# 选题机会图谱",
    "",
    `> 数据来自 ${MARKET_DIR}/图谱.json、质量分与对标语义评估；缺口判断来自模型写的 机会评估.json。`,
    ""
  ];
  if (payload.books.length > 0) {
    lines.push("## 样本概况", "", "| 书 | 题材 | 章数 | 爽点间隔 | 质量分 | 语义题材分 |", "|---|---|---|---|---|---|");
    for (const book of payload.books) {
      lines.push(`| ${book.name} | ${book.genre} | ${book.chapters} | ${book.payoffEvery ?? "—"} | ${book.qualityScore ?? "—"}${book.qualitySource === "model" ? "（语义）" : ""} | ${book.semanticGenre ?? "—"} |`);
    }
    lines.push("");
  }
  lines.push("## 选题缺口", "");
  if (payload.gaps.length === 0) {
    lines.push("- 没有模型缺口判断；先让模型读样本后写 `.oh-story/market-map/机会评估.json`。", "");
  } else {
    for (const gap of payload.gaps) {
      lines.push(`### ${gap.positioning}`, "", `- 为什么：${gap.why}`, `- 依据：${gap.evidence.join("、") || "（未列书目）"}`, `- 置信度：${gap.confidence}`, "");
    }
  }
  if (payload.saturation.length > 0) {
    lines.push("## 饱和度提示", "");
    for (const item of payload.saturation) lines.push(`- ${item.genre}：${item.note}`);
    lines.push("");
  }
  if (payload.warnings.length > 0) {
    lines.push("## 警告", "");
    for (const warning of payload.warnings) lines.push(`- ${warning}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function parseArgs(argv) {
  const args = { root: "", json: false, dryRun: false, help: false };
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
      case "--json": args.json = true; break;
      case "--dry-run": args.dryRun = true; break;
      case "--help": args.help = true; break;
      default: throw new UsageError(`未知参数：${flag}`);
    }
  }
  return args;
}

export async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write("Usage:\n  node topic_opportunities.mjs --root <工作区> [--json] [--dry-run]\n");
    return 0;
  }
  if (!args.root) throw new UsageError("--root 是必填参数");
  const root = path.resolve(args.root);
  const payload = await buildOpportunities(root);
  const markdown = renderMarkdown(payload);
  if (!args.dryRun) {
    const dir = path.join(root, MARKET_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "机会图谱.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "机会图谱.md"), markdown, "utf8");
  }
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : markdown);
  return 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`topic_opportunities 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
