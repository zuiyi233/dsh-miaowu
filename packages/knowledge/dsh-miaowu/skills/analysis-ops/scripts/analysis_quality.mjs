#!/usr/bin/env node
/**
 * analysis_quality: 拆文质量分与「能不能当对标」判定。
 *
 * 结构分只读 `拆文库/{书名}/` 产物，按可核验的信号打分（阶段、摘要覆盖、EM/RH、证据行、
 * 报告小节、文风、角色/设定）。模型可读拆文产物后写 `.oh-story/analysis-quality/{书名}.json`
 * 提供信息密度/可迁移性/可信度（0–100），脚本按 60/40 合并结构分与模型分并标来源。
 *
 * 用法：node analysis_quality.mjs --root <工作区> [--json] [--dry-run]
 */

import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const LIBRARY_DIR = "拆文库";
export const QUALITY_DIR = path.join(".oh-story", "analysis-quality");
export const MODEL_QUALITY_FILE_SUFFIX = ".json";
const MODEL_DIMENSIONS = { informationDensity: 0.4, transferability: 0.35, credibility: 0.25 };
export const STAGES = ["stage1", "stage2", "stage3", "stage4", "stage5", "stage6"];
const MAX_READ = 200 * 1024;

class UsageError extends Error {}

async function readHead(file, cap = MAX_READ) {
  let handle;
  try { handle = await open(file, "r"); } catch { return null; }
  try {
    const info = await handle.stat();
    const size = Math.min(info.size, cap);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return buffer.toString("utf8").replace(/^\ufeff/u, "");
  } catch { return null; } finally { await handle.close(); }
}

async function list(dir) {
  try { return await readdir(dir, { withFileTypes: true }); } catch { return []; }
}

async function exists(file) {
  try { await stat(file); return true; } catch { return false; }
}

async function countFiles(dir, suffix) {
  let count = 0;
  for (const entry of await list(dir)) {
    if (entry.isFile() && entry.name.endsWith(suffix)) count += 1;
    else if (entry.isDirectory()) count += await countFiles(path.join(dir, entry.name), suffix);
  }
  return count;
}

function parseProgress(text) {
  const stages = new Map();
  if (!text) return stages;
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^\|\s*(stage\d)\s*\|\s*([^|]+?)\s*\|/u);
    if (match) stages.set(match[1], match[2].trim());
  }
  return stages;
}

function parseChapterCount(text) {
  if (!text) return 0;
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
  return Math.max(0, lines.length - 1);
}

function ratio(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return 0;
  return Math.max(0, Math.min(1, numerator / denominator));
}

const REPORT_SECTIONS = [
  /##\s*基本信息/u, /##\s*核心发现/u, /##\s*读者在追什么/u, /##\s*伏笔与冲突/u,
  /##\s*写法技巧/u, /##\s*文风一句话/u, /##\s*不建议模仿/u
];


function parseModelQuality(text) {
  if (!text) return null;
  let payload;
  try { payload = JSON.parse(text); } catch { return null; }
  if (typeof payload !== "object" || payload === null) return null;
  const parts = {};
  for (const key of Object.keys(MODEL_DIMENSIONS)) {
    const value = payload[key];
    if (!Number.isFinite(value)) continue;
    parts[key] = Math.max(0, Math.min(100, Math.round(value)));
  }
  if (Object.keys(parts).length === 0) return null;
  const weightTotal = Object.keys(parts).reduce((sum, key) => sum + MODEL_DIMENSIONS[key], 0);
  const score = Math.round(Object.entries(parts).reduce((sum, [key, value]) => sum + value * MODEL_DIMENSIONS[key], 0) / weightTotal);
  return {
    score,
    parts,
    rationale: typeof payload.rationale === "string" ? payload.rationale : "",
    confidence: ["high", "medium", "low"].includes(payload.confidence) ? payload.confidence : "medium"
  };
}

/** 质量分：阶段 30、摘要覆盖 20、结构产物 20、证据 10、报告 10、文风 6、角色/设定 4。 */
export async function scoreBook(root, name) {
  const dir = path.join(root, LIBRARY_DIR, name);
  const progress = parseProgress(await readHead(path.join(dir, "_progress.md")));
  const chapters = parseChapterCount(await readHead(path.join(dir, "chapter_index.csv")));
  const summaries = await countFiles(path.join(dir, "章节"), "摘要.md");
  const deep = await countFiles(path.join(dir, "章节"), "深度拆解.md");
  const emotion = (await readHead(path.join(dir, "剧情", "情绪模块.md"))) ?? "";
  const rhythm = (await readHead(path.join(dir, "剧情", "节奏.md"))) ?? "";
  const report = (await readHead(path.join(dir, "拆文报告.md"))) ?? "";
  const style = (await readHead(path.join(dir, "文风.md"))) ?? "";
  const summaryTexts = [];
  for (const entry of await list(path.join(dir, "章节"))) {
    if (entry.isFile() && entry.name.endsWith("摘要.md")) {
      const text = await readHead(path.join(dir, "章节", entry.name));
      if (text) summaryTexts.push(text);
    }
  }
  const emCount = (emotion.match(/^###\s*EM-\d+/gmu) ?? []).length || (emotion.match(/EM-\d+/gu) ?? []).length;
  const rhCount = new Set(rhythm.match(/(?:RH|TR)-\d+/gu) ?? []).size;
  const evidenceLines = summaryTexts.reduce((sum, text) => sum + (text.match(/^\*\*证据\*\*/gmu) ?? []).length, 0);
  const completedStages = STAGES.filter((stage) => progress.get(stage) === "completed").length;
  const reportSections = REPORT_SECTIONS.filter((pattern) => pattern.test(report)).length;
  const styleUsable = /文风可用\s*[:：]\s*是/u.test(style);
  const styleMetrics = [/段长/u, /对话/u, /句长|单句/u, /章名/u].filter((pattern) => pattern.test(style)).length;
  const characters = await countFiles(path.join(dir, "角色"), ".md");
  const settings = await countFiles(path.join(dir, "设定"), ".md");
  const model = parseModelQuality(await readHead(path.join(root, QUALITY_DIR, `${name}${MODEL_QUALITY_FILE_SUFFIX}`)));

  const parts = {
    stages: 30 * (completedStages / STAGES.length),
    coverage: 20 * ratio(summaries, chapters),
    structure: 20 * ((Math.min(emCount, 3) / 3) * 0.5 + (Math.min(rhCount, 3) / 3) * 0.5),
    evidence: 10 * ratio(evidenceLines, Math.max(1, Math.min(summaries, chapters))),
    report: 10 * (reportSections / REPORT_SECTIONS.length),
    style: 6 * ((styleUsable ? 1 : 0) * 0.6 + ratio(styleMetrics, 4) * 0.4),
    corpus: 4 * (ratio(characters, 2) * 0.5 + ratio(settings, 2) * 0.5)
  };
  const structureScore = Math.round(Object.values(parts).reduce((sum, value) => sum + value, 0));
  const score = model === null ? structureScore : Math.round(structureScore * 0.6 + model.score * 0.4);
  const usableAsBenchmark = score >= 60 && summaries >= Math.min(3, chapters) && reportSections >= 5 && (model === null || model.score >= 50);
  const usableAsMain = usableAsBenchmark && styleUsable;
  return {
    name,
    score,
    structureScore,
    scoreSource: model === null ? "structure" : "model",
    modelScore: model?.score ?? null,
    model,
    parts: Object.fromEntries(Object.entries(parts).map(([key, value]) => [key, Math.round(value * 10) / 10])),
    usableAsBenchmark,
    usableAsMain,
    facts: {
      chapters, summaries, deep,
      completedStages, emCount, rhCount, evidenceLines, reportSections,
      styleUsable, styleMetrics, characters, settings
    }
  };
}

function renderMarkdown(payload) {
  const lines = [
    "# 拆文质量分",
    "",
    "| 书名 | 分数 | 来源 | 结构/模型 | 可当对标 | 可当主对标 | 阶段 | 摘要 | EM/RH | 报告小节 |",
    "|---|---|---|---|---|---|---|---|---|---|"
  ];
  for (const book of payload.books) {
    const source = book.scoreSource === "model" ? "模型+结构" : "仅结构";
    const split = book.modelScore === null ? `${book.structureScore}/—` : `${book.structureScore}/${book.modelScore}`;
    lines.push(`| ${book.name} | ${book.score} | ${source} | ${split} | ${book.usableAsBenchmark ? "是" : "否"} | ${book.usableAsMain ? "是" : "否"} | ${book.facts.completedStages}/6 | ${book.facts.summaries}/${book.facts.chapters} | ${book.facts.emCount}/${book.facts.rhCount} | ${book.facts.reportSections}/7 |`);
  }
  lines.push("");
  const weak = payload.books.filter((book) => !book.usableAsBenchmark);
  if (weak.length > 0) {
    lines.push("## 还当不了对标", "");
    for (const book of weak) {
      const gaps = [];
      if (book.facts.completedStages < 3) gaps.push(`阶段 ${book.facts.completedStages}/6`);
      if (book.facts.summaries < book.facts.chapters) gaps.push("摘要未覆盖全部章节");
      if (book.facts.reportSections < 5) gaps.push(`报告缺小节（${book.facts.reportSections}/7）`);
      if (book.modelScore !== null && book.modelScore < 50) gaps.push(`模型质量分 ${book.modelScore} < 50`);
      lines.push(`- ${book.name}：${gaps.join("；") || "综合分不足"} → 先跑 \`/story-long-analyze\` 补拆。`);
    }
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

function usage() {
  return "Usage:\n  node analysis_quality.mjs --root <工作区> [--json] [--dry-run]\n";
}

export async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) { process.stdout.write(usage()); return 0; }
  if (!args.root) throw new UsageError("--root 是必填参数");
  const root = path.resolve(args.root);
  let entries;
  try { entries = await readdir(path.join(root, LIBRARY_DIR), { withFileTypes: true }); } catch {
    throw new UsageError(`没有找到 ${LIBRARY_DIR}/：${root}`);
  }
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (names.length === 0) throw new UsageError(`${LIBRARY_DIR}/ 里没有书目录`);
  const books = [];
  for (const name of names) books.push(await scoreBook(root, name));
  const payload = { schemaVersion: SCHEMA_VERSION, tool: "analysis-quality", books };
  const markdown = renderMarkdown(payload);
  if (!args.dryRun) {
    const dir = path.join(root, QUALITY_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "质量分.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "质量分.md"), markdown, "utf8");
  }
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : markdown);
  return 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n\n${usage()}`); return 1; }
    process.stderr.write(`analysis_quality 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
