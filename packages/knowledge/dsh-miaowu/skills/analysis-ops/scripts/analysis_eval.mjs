#!/usr/bin/env node
/**
 * analysis_eval: 拆书质量的确定性评估与基线回归。
 *
 * 只读 `拆文库/{书名}/` 的拆文产物（阶段、章节索引、摘要、报告、角色、设定、剧情），
 * 明确禁止读取 `原文/`。输出 `.oh-story/analysis-quality/eval.json` + `eval.md`；
 * `--baseline` 指向上一份 eval.json 时逐书对比指标。
 *
 * 用法：node analysis_eval.mjs --root <工作区> [--baseline <eval.json>] [--answers <answers.json>] [--json] [--dry-run]
 *
 * answers.json：{ books: [{ name, score?: 0-100, notes?: string }] }，用于把人工抽样分
 * 与结构分/模型分对照，输出分歧；不写回拆文产物。
 */

import { createHash } from "node:crypto";
import { mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION as QUALITY_SCHEMA_VERSION, scoreBook } from "./analysis_quality.mjs";

export const SCHEMA_VERSION = 1;
export const TOOL = "analysis-eval";
export const LIBRARY_DIR = "拆文库";
export const QUALITY_DIR = path.join(".oh-story", "analysis-quality");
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

async function filesWith(dir, suffix) {
  const out = [];
  for (const entry of await list(dir)) {
    if (entry.isFile() && entry.name.endsWith(suffix)) out.push(entry.name);
    else if (entry.isDirectory()) out.push(...(await filesWith(path.join(dir, entry.name), suffix)).map((name) => path.join(entry.name, name)));
  }
  return out;
}

async function hashOf(file) {
  const text = await readHead(file, 1024 * 1024);
  return text === null ? null : createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function ratio(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return 0;
  return Math.max(0, Math.min(1, numerator / denominator));
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function locatorLines(text) {
  return (text.match(/原文\/原文\.txt:L\d+(?:-L\d+)?/gu) ?? []).length;
}

function chapterMentions(text) {
  const values = [];
  for (const match of text.matchAll(/第\s*(\d+)\s*章/gu)) values.push(Number(match[1]));
  return values;
}

function countInversions(chapters) {
  let inversions = 0;
  for (let index = 1; index < chapters.length; index += 1) {
    if (chapters[index] < chapters[index - 1]) inversions += 1;
  }
  return inversions;
}

async function characterFacts(dir) {
  const names = new Map();
  let aliasCollisions = 0;
  for (const file of await filesWith(path.join(dir, "角色"), ".md")) {
    const text = await readHead(path.join(dir, "角色", file));
    if (text === null) continue;
    for (const match of text.matchAll(/^#\s+(.+)$/gmu)) names.set(match[1].trim(), (names.get(match[1].trim()) ?? 0) + 1);
    for (const match of text.matchAll(/别名\s*[:：]\s*(.+)$/gmu)) {
      for (const alias of match[1].split(/[、,，/]/u).map((item) => item.trim()).filter(Boolean)) {
        names.set(alias, (names.get(alias) ?? 0) + 1);
      }
    }
  }
  for (const count of names.values()) if (count > 1) aliasCollisions += 1;
  return { names: names.size, aliasCollisions };
}

async function transferability(root, name) {
  let hits = 0;
  for (const file of await filesWith(path.join(root, ".oh-story", "benchmark"), ".json")) {
    const text = await readHead(path.join(root, ".oh-story", "benchmark", file));
    if (text !== null && text.includes(name)) hits += 1;
  }
  for (const file of await filesWith(path.join(root, ".oh-story", "benchmark"), ".md")) {
    const text = await readHead(path.join(root, ".oh-story", "benchmark", file));
    if (text !== null && text.includes(name)) hits += 1;
  }
  return hits;
}

async function evaluateBook(root, name) {
  const dir = path.join(root, LIBRARY_DIR, name);
  const base = await scoreBook(root, name);
  const summaryFiles = (await filesWith(path.join(dir, "章节"), "摘要.md"));
  let summaryChars = 0;
  let summaryLocators = 0;
  for (const file of summaryFiles) {
    const text = await readHead(path.join(dir, "章节", file));
    if (text === null) continue;
    summaryChars += text.length;
    summaryLocators += locatorLines(text);
  }
  const report = (await readHead(path.join(dir, "拆文报告.md"))) ?? "";
  const storyLine = (await readHead(path.join(dir, "剧情", "故事线.md"))) ?? "";
  const foreshadowText = [(await readHead(path.join(dir, "剧情", "伏笔.md"))) ?? "", report].join("\n");
  const foregroundIds = (foreshadowText.match(/F-\d+|\bF\d+\b/gu) ?? []).map((item) => item.replace(/^-/u, ""));
  const foreSeen = new Set();
  let foreDup = 0;
  for (const id of foregroundIds) {
    if (foreSeen.has(id)) foreDup += 1;
    foreSeen.add(id);
  }
  const characters = await characterFacts(dir);
  const timeline = chapterMentions(storyLine);
  const metrics = {
    coverage: {
      chapters: base.facts.chapters,
      summaries: base.facts.summaries,
      deepDives: base.facts.deep,
      completedStages: base.facts.completedStages,
      reportSections: base.facts.reportSections,
      characters: base.facts.characters,
      settings: base.facts.settings
    },
    evidenceDensity: round(summaryChars === 0 ? 0 : (summaryLocators * 1000) / summaryChars),
    credibility: {
      sampled: Math.min(20, summaryFiles.length),
      withLocator: Math.min(summaryLocators, 20),
      ratio: round(ratio(Math.min(summaryLocators, 20), Math.min(20, summaryFiles.length)))
    },
    selfConsistency: {
      aliasCollisions: characters.aliasCollisions,
      timelineMentions: timeline.length,
      timelineInversions: countInversions(timeline),
      foreshadowDuplicates: foreDup
    },
    informationDensity: base.modelScore,
    transferability: {
      benchmarkMentions: await transferability(root, name),
      usableAsBenchmark: base.usableAsBenchmark,
      usableAsMain: base.usableAsMain
    }
  };
  return {
    name,
    hash: await hashOf(path.join(dir, "chapter_index.csv")),
    score: base.score,
    structureScore: base.structureScore,
    modelScore: base.modelScore,
    usableAsBenchmark: base.usableAsBenchmark,
    usableAsMain: base.usableAsMain,
    metrics
  };
}

function deltas(current, baseline) {
  if (!baseline) return undefined;
  const previous = new Map(baseline.books.map((book) => [book.name, book]));
  const out = {};
  for (const book of current) {
    const before = previous.get(book.name);
    if (!before) { out[book.name] = { status: "new" }; continue; }
    out[book.name] = {
      status: before.hash !== book.hash ? "changed" : "same",
      score: book.score - before.score,
      evidenceDensity: round(book.metrics.evidenceDensity - before.metrics.evidenceDensity),
      credibility: round(book.metrics.credibility.ratio - before.metrics.credibility.ratio),
      aliasCollisions: book.metrics.selfConsistency.aliasCollisions - before.metrics.selfConsistency.aliasCollisions,
      timelineInversions: book.metrics.selfConsistency.timelineInversions - before.metrics.selfConsistency.timelineInversions,
      foreshadowDuplicates: book.metrics.selfConsistency.foreshadowDuplicates - before.metrics.selfConsistency.foreshadowDuplicates
    };
  }
  return { comparedAt: baseline.generatedAt ?? null, books: out };
}

function renderMarkdown(payload) {
  const lines = [
    "# 拆书质量评估",
    "",
    `生成时间：${payload.generatedAt}`,
    "",
    "| 书名 | 分数 | 结构/模型 | 覆盖 | 证据密度 | 可信度 | 别名冲突 | 时间线倒置 | 伏笔重复 |",
    "|---|---|---|---|---|---|---|---|---|"
  ];
  for (const book of payload.books) {
    const m = book.metrics;
    lines.push(`| ${book.name} | ${book.score} | ${book.structureScore}/${book.modelScore ?? "—"} | ${m.coverage.summaries}/${m.coverage.chapters} 章 · 阶段 ${m.coverage.completedStages}/6 | ${m.evidenceDensity}/千字 | ${m.credibility.withLocator}/${m.credibility.sampled} | ${m.selfConsistency.aliasCollisions} | ${m.selfConsistency.timelineInversions} | ${m.selfConsistency.foreshadowDuplicates} |`);
  }
  if (payload.deltas?.books) {
    lines.push("", "## 与基线对比", "", "| 书名 | 状态 | 分数 Δ | 证据密度 Δ | 可信度 Δ |", "|---|---|---|---|---|");
    for (const [name, delta] of Object.entries(payload.deltas.books)) {
      lines.push(`| ${name} | ${delta.status} | ${delta.score ?? "—"} | ${delta.evidenceDensity ?? "—"} | ${delta.credibility ?? "—"} |`);
    }
  }
  if (payload.calibration?.length > 0) {
    lines.push("", "## 人工校准", "", "| 书名 | 人工分 | 结构分 | 模型分 | 与结构差 | 分歧 | 备注 |", "|---|---|---|---|---|---|---|");
    for (const item of payload.calibration) {
      lines.push(`| ${item.name} | ${item.humanScore} | ${item.structureScore ?? "—"} | ${item.modelScore ?? "—"} | ${item.deltaStructure ?? "—"} | ${item.diverged ? "是" : "否"} | ${item.notes} |`);
    }
  }
  lines.push("", "> 评估只读拆文产物，不读 `原文/`；信息密度来自已有模型 rubric 记录，未跑模型时为 null。", "");
  return lines.join("\n");
}

export function parseArgs(argv) {
  const args = { root: "", baseline: "", answers: "", json: false, dryRun: false, help: false };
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
      case "--baseline": args.baseline = value(); break;
      case "--answers": args.answers = value(); break;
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
    process.stdout.write("Usage:\n  node analysis_eval.mjs --root <工作区> [--baseline <eval.json>] [--answers <answers.json>] [--json] [--dry-run]\n");
    return 0;
  }
  if (!args.root) throw new UsageError("--root 是必填参数");
  const root = path.resolve(args.root);
  let entries;
  try { entries = await readdir(path.join(root, LIBRARY_DIR), { withFileTypes: true }); } catch {
    throw new UsageError(`没有找到 ${LIBRARY_DIR}/：${root}`);
  }
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (names.length === 0) throw new UsageError(`${LIBRARY_DIR}/ 里没有书目录`);
  const books = [];
  for (const name of names) books.push(await evaluateBook(root, name));
  let baseline = null;
  if (args.baseline !== "") {
    const text = await readHead(path.resolve(args.baseline), 4 * 1024 * 1024);
    if (text === null) throw new UsageError(`读不到基线：${args.baseline}`);
    try { baseline = JSON.parse(text); } catch { throw new UsageError(`基线不是合法 JSON：${args.baseline}`); }
  }
  let calibration = null;
  if (args.answers !== "") {
    const text = await readHead(path.resolve(args.answers), 4 * 1024 * 1024);
    if (text === null) throw new UsageError(`读不到人工答案：${args.answers}`);
    let answers;
    try { answers = JSON.parse(text); } catch { throw new UsageError(`人工答案不是合法 JSON：${args.answers}`); }
    if (!Array.isArray(answers?.books)) throw new UsageError("人工答案缺少 books 数组");
    calibration = answers.books.filter((item) => typeof item?.name === "string" && Number.isFinite(item?.score)).map((item) => {
      const book = books.find((entry) => entry.name === item.name);
      const human = Math.max(0, Math.min(100, Math.round(item.score)));
      return {
        name: item.name,
        humanScore: human,
        modelScore: book?.modelScore ?? null,
        structureScore: book?.structureScore ?? null,
        deltaModel: book?.modelScore === null || book?.modelScore === undefined ? null : human - book.modelScore,
        deltaStructure: book?.structureScore === undefined ? null : human - book.structureScore,
        diverged: book?.structureScore === undefined ? true : Math.abs(human - book.structureScore) >= 20,
        notes: typeof item.notes === "string" ? item.notes : ""
      };
    });
  }
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    tool: TOOL,
    qualitySchemaVersion: QUALITY_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    books,
    deltas: deltas(books, baseline),
    calibration
  };
  const markdown = renderMarkdown(payload);
  if (!args.dryRun) {
    const dir = path.join(root, QUALITY_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "eval.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "eval.md"), markdown, "utf8");
  }
  if (args.json) process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  else process.stdout.write(markdown);
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await run(process.argv);
  } catch (error) {
    if (error instanceof UsageError) process.stderr.write(`analysis_eval: ${error.message}\n`);
    else process.stderr.write(`analysis_eval: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
