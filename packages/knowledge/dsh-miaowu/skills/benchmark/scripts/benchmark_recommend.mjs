#!/usr/bin/env node
/**
 * benchmark_recommend: deterministic benchmark-book recommender for the
 * oh-story breakdown pipeline.
 *
 * Reads only metadata from `拆文库/{书名}/` (概要, chapter_index.csv,
 * _progress.md, 拆文报告.md, 文风.md, 剧情/*.md, 角色/, 设定/, 章节/) and the
 * optional analysis sidecar, then:
 *   - scan       gates every book and prints a 补拆 checklist
 *   - recommend  scores, picks 1 main + up to 2 complementary secondary books,
 *                and writes `推荐.json` + `基准卡.md` under
 *                `.oh-story/benchmark/{slug}/` only.
 *
 * Never opens `原文/`, never calls a model, never writes outside
 * `.oh-story/benchmark/`. Same input -> identical bytes.
 *
 * Zero dependencies; ESM; Node 18+.
 */

import { createHash } from "node:crypto";
import { mkdir, open, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
/** `.oh-story/analysis/{book}.json` schema written by the plugin (state-contract.ts). */
export const SIDECAR_SCHEMA_VERSION = 1;
export const LIBRARY_DIR = "拆文库";
export const BENCHMARK_ROOT = path.join(".oh-story", "benchmark");
export const MAX_READ_BYTES = 200 * 1024;
export const SEMANTIC_FILE = "语义评估.json";
export const PLOT_TYPES = [
  "主线", "爱情", "成长", "复仇", "寻宝", "悬疑", "战斗", "权谋", "修炼", "危机", "谜团", "日常", "其他"
];
export const PRESETS = {
  balanced: { genre: 30, framework: 25, rhythm: 20, style: 15, scale: 10 },
  "style-first": { genre: 20, framework: 20, rhythm: 15, style: 35, scale: 10 },
  "structure-first": { genre: 20, framework: 35, rhythm: 25, style: 10, scale: 10 },
  velocity: { genre: 20, framework: 20, rhythm: 30, style: 15, scale: 15 }
};
export const DEFAULT_PROFILE = {
  schemaVersion: SCHEMA_VERSION,
  genre: [],
  platform: "",
  targetChapters: 600,
  targetChapterChars: 2800,
  expectedPayoffEveryChapters: 8,
  preset: "balanced",
  weights: { ...PRESETS.balanced },
  hardGates: { minStage: 3, minChapters: 30, requireStyleForMain: true },
  exclude: []
};

const DIMENSIONS = ["genre", "framework", "rhythm", "style", "scale"];
const PROFILE_KEYS = new Set([
  "schemaVersion", "genre", "platform", "targetChapters", "targetChapterChars",
  "expectedPayoffEveryChapters", "preset", "weights", "hardGates", "exclude"
]);

/** Usage thrown for user-facing argument errors. */
class UsageError extends Error {}

/** Carries a specific process exit code. */
class ExitError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function stripBom(value) {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function round(value) {
  return Math.round(value);
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function ratio(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return 0;
  return clamp01(numerator / denominator);
}

function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Read up to MAX_READ_BYTES of a UTF-8 file; null when missing/unreadable. */
async function readHead(file, cap = MAX_READ_BYTES) {
  let handle;
  try {
    handle = await open(file, "r");
  } catch {
    return null;
  }
  try {
    const info = await handle.stat();
    const size = Math.min(info.size, cap);
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return { text: stripBom(buffer.toString("utf8")), truncated: info.size > cap, bytes: info.size };
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

/** First matching line with its 1-based number. */
function findLine(text, pattern) {
  if (!text) return null;
  const lines = text.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    if (pattern.test(lines[index])) {
      return { line: index + 1, text: lines[index].trim() };
    }
  }
  return null;
}

function evidence(file, hit) {
  return hit ? { file, line: hit.line, text: hit.text } : null;
}

function splitCsvLine(line) {
  const cells = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ",") {
      cells.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

function parseCsv(text) {
  if (!text) return { header: [], rows: [] };
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
  if (lines.length === 0) return { header: [], rows: [] };
  const header = splitCsvLine(lines[0]).map((cell) => cell.toLowerCase());
  const rows = lines.slice(1).map(splitCsvLine);
  return { header, rows };
}

/** Parse 概要.md: totals, genre and the volume table. */
export function parseSummary(text) {
  const result = { totalChapters: 0, totalWordsWan: 0, genre: "", volumes: [] };
  if (!text) return result;
  const chapters = findLine(text, /总章数\s*[:：]\s*\d+/u);
  if (chapters) result.totalChapters = Number(chapters.text.match(/总章数\s*[:：]\s*(\d+)/u)?.[1] ?? 0);
  const words = findLine(text, /总字数\s*[:：]\s*[\d.]+\s*万/u);
  if (words) result.totalWordsWan = Number(words.text.match(/总字数\s*[:：]\s*([\d.]+)/u)?.[1] ?? 0);
  const genre = findLine(text, /^\s*题材\s*[:：]/u);
  if (genre) result.genre = genre.text.replace(/^\s*题材\s*[:：]\s*/u, "").trim();
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.split("|").map((cell) => cell.trim()).filter((cell) => cell !== "");
    if (cells.length !== 3) continue;
    const range = cells[1].match(/第\s*(\d+)\s*[-–—~至]\s*(\d+)\s*章/u) ?? cells[1].match(/第\s*(\d+)\s*章/u);
    if (!range) continue;
    const start = Number(range[1]);
    const end = range.length > 2 ? Number(range[2]) : start;
    const wordsMatch = cells[2].match(/([\d.]+)\s*万/u);
    result.volumes.push({
      name: cells[0],
      start,
      end,
      chapters: Math.max(0, end - start + 1),
      wordsWan: wordsMatch ? Number(wordsMatch[1]) : 0
    });
  }
  result.volumes.sort((a, b) => (a.start - b.start) || (a.name < b.name ? -1 : 1));
  return result;
}

/** Parse chapter_index.csv into ordered chapter facts. */
export function parseChapterIndex(text) {
  const { header, rows } = parseCsv(text);
  const chapterIndex = header.indexOf("chapter");
  const volumeIndex = header.indexOf("volume");
  const charsIndex = header.indexOf("char_count");
  const statusIndex = header.indexOf("status");
  if (header.length === 0 || chapterIndex === -1) return [];
  return rows
    .map((cells) => ({
      chapter: Number(cells[chapterIndex] ?? 0),
      volume: volumeIndex === -1 ? "" : cells[volumeIndex] ?? "",
      chars: charsIndex === -1 ? 0 : Number(cells[charsIndex] ?? 0),
      status: statusIndex === -1 ? "ok" : cells[statusIndex] ?? ""
    }))
    .filter((row) => Number.isFinite(row.chapter) && row.chapter > 0)
    .sort((a, b) => a.chapter - b.chapter);
}

/** Parse the managed stage table of _progress.md. */
export function parseProgress(text) {
  const stages = [];
  if (!text) return { stages, finalState: "" };
  const finalState = findLine(text, /最终状态\s*[:：]/u);
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^\|\s*(stage\d+)\s*\|\s*([^|]+?)\s*\|/u);
    if (match) stages.push({ id: match[1], status: match[2].trim() });
  }
  return {
    stages,
    finalState: finalState ? finalState.text.replace(/^.*最终状态\s*[:：]\s*/u, "").trim() : ""
  };
}

/** Parse 拆文报告.md 基本信息 + 爽点密度. */
export function parseReport(text) {
  const result = { genre: "", platform: "", totalChapters: 0, totalWordsWan: 0, payoffEvery: 0 };
  if (!text) return result;
  const genre = findLine(text, /^\s*题材\s*[:：]/u);
  if (genre) result.genre = genre.text.replace(/^\s*题材\s*[:：]\s*/u, "").trim();
  const platform = findLine(text, /^\s*目标平台\s*[:：]/u);
  if (platform) result.platform = platform.text.replace(/^\s*目标平台\s*[:：]\s*/u, "").trim();
  const chapters = findLine(text, /^\s*总章数\s*[:：]\s*\d+/u);
  if (chapters) result.totalChapters = Number(chapters.text.match(/总章数\s*[:：]\s*(\d+)/u)?.[1] ?? 0);
  const words = findLine(text, /^\s*总字数\s*[:：]\s*[\d.]+\s*万/u);
  if (words) result.totalWordsWan = Number(words.text.match(/([\d.]+)/u)?.[1] ?? 0);
  const payoff = findLine(text, /每\s*[\d.]+\s*章/u);
  if (payoff) result.payoffEvery = Number(payoff.text.match(/每\s*([\d.]+)\s*章/u)?.[1] ?? 0);
  return result;
}

/** Parse 文风.md usability, metric coverage and snippet count. */
export function parseStyle(text) {
  if (!text) return { usable: null, metricHits: 0, snippets: 0 };
  const flag = findLine(text, /文风可用\s*[:：]/u);
  let usable = null;
  if (flag) usable = /文风可用\s*[:：]\s*是/u.test(flag.text) ? true : /文风可用\s*[:：]\s*否/u.test(flag.text) ? false : null;
  const metricGroups = [/段长|段落/u, /对话/u, /句长|单句/u, /章名/u];
  const metricHits = metricGroups.filter((pattern) => pattern.test(text)).length;
  const snippets = (text.match(/^###\s*片段/gu) ?? []).length;
  return { usable, metricHits, snippets };
}

/** Extract reusable tags (EM ids, RH/TR ids, plot-unit types) plus their human labels. */
export function parseTags({ emotionText, rhythmText, plotTexts }) {
  const tags = new Set();
  const labels = {};
  for (const match of emotionText?.matchAll(/^###\s*(EM-\d+)\s*(.+)$/gmu) ?? []) {
    tags.add(match[1]);
    labels[match[1]] = match[2].trim();
  }
  for (const id of emotionText?.match(/EM-\d+/gu) ?? []) tags.add(id);
  for (const id of rhythmText?.match(/(?:RH|TR)-\d+/gu) ?? []) tags.add(id);
  const typePattern = new RegExp("｜\\s*([^|\\n]+?)\\s*\\|", "gu");
  const knownTypes = new Set(PLOT_TYPES);
  for (const text of plotTexts) {
    for (const match of text.matchAll(typePattern)) {
      for (const part of (match[1] ?? "").split(/[\/、,，]/u)) {
        const type = part.trim();
        if (knownTypes.has(type)) tags.add(type);
      }
    }
  }
  return { tags: sortedUnique([...tags]), labels };
}

function semanticScore(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : null;
}

/**
 * 模型产出的语义评估（`.oh-story/benchmark/{slug}/语义评估.json`）：
 * 题材契合 genre 与副对标互补 complement 都由模型判断，脚本只做范围校验与合并。
 */
export function parseSemantic(text) {
  if (!text) {
    return { books: new Map(), warnings: ["未找到 语义评估.json：题材匹配仍是关键词预筛，正式选书前先让模型写语义评估"] };
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { books: new Map(), warnings: ["语义评估.json 不是合法 JSON，已退回关键词预筛"] };
  }
  const books = new Map();
  const warnings = [];
  const entries = typeof payload?.books === "object" && payload.books !== null && !Array.isArray(payload.books) ? payload.books : {};
  for (const [name, value] of Object.entries(entries)) {
    if (typeof value !== "object" || value === null) continue;
    const genre = semanticScore(value.genre);
    const complement = semanticScore(value.complement);
    const framework = semanticScore(value.framework);
    const style = semanticScore(value.style);
    if (genre === null && complement === null && framework === null && style === null) {
      warnings.push(`语义评估.json 的 ${name} 没有可用分数，已忽略`);
      continue;
    }
    books.set(name, {
      genre,
      complement,
      framework,
      style,
      basis: typeof value.basis === "string" && value.basis !== "" ? value.basis : null,
      rationale: typeof value.rationale === "string" ? value.rationale : "",
      confidence: ["high", "medium", "low"].includes(value.confidence) ? value.confidence : "medium"
    });
  }
  if (books.size === 0) warnings.push("语义评估.json 没有可用评分，已退回关键词预筛");
  return { books, warnings };
}

async function loadOpportunities(root) {
  const raw = await readHead(path.join(root, ".oh-story", "market-map", "机会图谱.json"));
  if (raw === null) return { gaps: [], saturation: [], warnings: [] };
  try {
    const payload = JSON.parse(raw.text);
    const gaps = (Array.isArray(payload.gaps) ? payload.gaps : [])
      .filter((gap) => typeof gap?.positioning === "string" && typeof gap?.why === "string")
      .map((gap) => ({
        positioning: gap.positioning,
        why: gap.why,
        evidence: Array.isArray(gap.evidence) ? gap.evidence.filter((name) => typeof name === "string") : [],
        confidence: ["high", "medium", "low"].includes(gap.confidence) ? gap.confidence : "medium"
      }));
    const saturation = (Array.isArray(payload.saturation) ? payload.saturation : [])
      .filter((item) => typeof item?.genre === "string" && typeof item?.note === "string")
      .map((item) => ({ genre: item.genre, note: item.note }));
    return { gaps, saturation, warnings: [] };
  } catch {
    return { gaps: [], saturation: [], warnings: ["机会图谱.json 不是合法 JSON，已忽略选题缺口"] };
  }
}

async function loadSemantic(root, slug) {
  const file = path.join(root, BENCHMARK_ROOT, slug, SEMANTIC_FILE);
  const raw = await readHead(file);
  return raw === null
    ? { books: new Map(), warnings: ["未找到 语义评估.json：题材匹配仍是关键词预筛，正式选书前先让模型写语义评估"], path: file }
    : { ...parseSemantic(raw.text), path: file };
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function coefficientOfVariation(values) {
  if (values.length < 2) return 1;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  if (mean <= 0) return 1;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

function normalizeGenreText(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .split(/[\/、,，|｜;；\s\u3000]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

function genreHits(profileTokens, bookTokens) {
  let matched = 0;
  for (const token of profileTokens) {
    const hit = bookTokens.some((book) => book.includes(token) || token.includes(book));
    if (hit) matched += 1;
  }
  return matched;
}

function jaccard(a, b) {
  const setA = new Set(a);
  const setB = new Set(b);
  const union = new Set([...setA, ...setB]);
  if (union.size === 0) return null;
  let intersection = 0;
  for (const item of setA) if (setB.has(item)) intersection += 1;
  return intersection / union.size;
}

/** 章字数沿全书位置重采样成固定桶的曲线（按中位归一，尺度无关）；章数不足返回 null。 */
export function lengthCurve(chapterChars, buckets = 8) {
  if (!Array.isArray(chapterChars) || chapterChars.length < buckets) return null;
  const overall = median(chapterChars);
  if (!(overall > 0)) return null;
  const curve = [];
  for (let bucket = 0; bucket < buckets; bucket += 1) {
    const start = Math.floor((bucket * chapterChars.length) / buckets);
    const end = Math.max(start + 1, Math.floor(((bucket + 1) * chapterChars.length) / buckets));
    const slice = chapterChars.slice(start, end);
    curve.push(slice.reduce((sum, value) => sum + value, 0) / slice.length / overall);
  }
  return curve;
}

function ratioDistance(a, b, scale) {
  if (!(a > 0) || !(b > 0)) return 0.5;
  return Math.min(1, Math.abs(Math.log(a / b)) / Math.log(scale));
}

/**
 * 两本书的结构差异（0–100）与分项：标签 0.40 / 章节曲线 0.35 / 节奏强度 0.15 / 规模 0.10。
 * 差异越大，越适合当互补副对标；同书或同构书接近 0。
 */
export function structureDifference(a, b) {
  const overlap = jaccard(a.tags, b.tags);
  const tagDiff = overlap === null ? 0.5 : 1 - overlap;
  const curveA = lengthCurve(a.chapterChars ?? []);
  const curveB = lengthCurve(b.chapterChars ?? []);
  let lengthDiff = 0.5;
  if (curveA && curveB) {
    let sum = 0;
    for (let index = 0; index < curveA.length; index += 1) sum += Math.abs(curveA[index] - curveB[index]);
    lengthDiff = Math.min(1, sum / curveA.length);
  }
  const cvA = coefficientOfVariation((a.volumes ?? []).map((volume) => volume.wordsWan).filter((value) => value > 0));
  const cvB = coefficientOfVariation((b.volumes ?? []).map((volume) => volume.wordsWan).filter((value) => value > 0));
  const curveDiff = 0.6 * lengthDiff + 0.4 * Math.min(1, Math.abs(cvA - cvB));
  const paceDiff = 0.5 * ratioDistance(a.report?.payoffEvery, b.report?.payoffEvery, 3)
    + 0.5 * ratioDistance(median(a.chapterChars ?? []), median(b.chapterChars ?? []), 2);
  const scopeDiff = Math.min(1, Math.abs(Math.log10(
    Math.max(1, a.totals?.chapters ?? 1) / Math.max(1, b.totals?.chapters ?? 1)
  )));
  return {
    total: round(100 * (0.40 * tagDiff + 0.35 * curveDiff + 0.15 * paceDiff + 0.10 * scopeDiff)),
    parts: {
      tags: round(tagDiff * 100),
      curve: round(curveDiff * 100),
      pace: round(paceDiff * 100),
      scope: round(scopeDiff * 100)
    }
  };
}

async function listDirectory(dir) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function countMarkdownFiles(dir, { exclude = [] } = {}) {
  const entries = await listDirectory(dir);
  let count = 0;
  for (const entry of entries) {
    if (exclude.includes(entry.name)) continue;
    if (entry.isFile() && entry.name.endsWith(".md")) count += 1;
    else if (entry.isDirectory()) count += await countMarkdownFiles(path.join(dir, entry.name), { exclude });
  }
  return count;
}

async function gatherBook({ library, name, newBookName, workspaceRoot }) {
  const dir = path.join(library, name);
  const files = {
    summary: path.join(dir, "概要.md"),
    chapterIndex: path.join(dir, "chapter_index.csv"),
    progress: path.join(dir, "_progress.md"),
    report: path.join(dir, "拆文报告.md"),
    style: path.join(dir, "文风.md"),
    styleSample: path.join(dir, "_style-sample.txt"),
    emotion: path.join(dir, "剧情", "情绪模块.md"),
    rhythm: path.join(dir, "剧情", "节奏.md"),
    plotDir: path.join(dir, "剧情"),
    chaptersDir: path.join(dir, "章节"),
    charactersDir: path.join(dir, "角色"),
    settingsDir: path.join(dir, "设定"),
    sidecar: path.join(workspaceRoot, ".oh-story", "analysis", `${name}.json`)
  };

  const [summaryRaw, indexRaw, progressRaw, reportRaw, styleRaw, emotionRaw, rhythmRaw, sidecarRaw] = await Promise.all([
    readHead(files.summary),
    readHead(files.chapterIndex),
    readHead(files.progress),
    readHead(files.report),
    readHead(files.style),
    readHead(files.emotion),
    readHead(files.rhythm),
    readHead(files.sidecar)
  ]);

  const summary = parseSummary(summaryRaw?.text);
  const chapters = parseChapterIndex(indexRaw?.text);
  const progress = parseProgress(progressRaw?.text);
  const report = parseReport(reportRaw?.text);
  const style = parseStyle(styleRaw?.text);

  const plotEntries = await listDirectory(files.plotDir);
  const plotTexts = [];
  for (const entry of plotEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    if (["情绪模块.md", "节奏.md", "README.md", "故事线.md"].includes(entry.name)) continue;
    const raw = await readHead(path.join(files.plotDir, entry.name));
    if (raw) plotTexts.push(raw.text);
  }

  const [chapterFiles, characterFiles, settingFiles, styleSampleStat] = await Promise.all([
    countMarkdownFiles(files.chaptersDir),
    countMarkdownFiles(files.charactersDir),
    countMarkdownFiles(files.settingsDir, { exclude: ["_融合草稿"] }),
    stat(files.styleSample).then(() => true).catch(() => false)
  ]);

  let sidecar = null;
  if (sidecarRaw) {
    try {
      const parsed = JSON.parse(sidecarRaw.text);
      sidecar = {
        schemaVersion: Number(parsed.schemaVersion ?? 0),
        entities: Array.isArray(parsed.entities) ? parsed.entities.length : 0,
        foreshadows: Array.isArray(parsed.foreshadows) ? parsed.foreshadows.length : 0
      };
    } catch {
      sidecar = { schemaVersion: -1, entities: 0, foreshadows: 0 };
    }
  }

  const { tags, labels: tagLabels } = parseTags({ emotionText: emotionRaw?.text, rhythmText: rhythmRaw?.text, plotTexts });
  const chapterChars = chapters.map((row) => row.chars).filter((value) => value > 0);
  const semanticBasis = createHash("sha256").update([
    summaryRaw?.text ?? "", reportRaw?.text ?? "", styleRaw?.text ?? "",
    progressRaw?.text ?? "", emotionRaw?.text ?? "", rhythmRaw?.text ?? "",
    String(chapters.length)
  ].join("\n")).digest("hex").slice(0, 16);

  return {
    name,
    dir,
    files: {
      summary: Boolean(summaryRaw),
      chapterIndex: Boolean(indexRaw),
      progress: Boolean(progressRaw),
      report: Boolean(reportRaw),
      style: Boolean(styleRaw),
      styleSample: styleSampleStat,
      emotion: Boolean(emotionRaw),
      rhythm: Boolean(rhythmRaw),
      sidecar: Boolean(sidecar)
    },
    totals: {
      chapters: summary.totalChapters || report.totalChapters || chapters.length,
      wordsWan: summary.totalWordsWan || report.totalWordsWan || Math.round(chapterChars.reduce((sum, value) => sum + value, 0) / 10000),
      chaptersIndexed: chapters.length
    },
    genreText: report.genre || summary.genre,
    platform: report.platform,
    volumes: summary.volumes,
    chapterChars,
    progress,
    stageCount: progress.stages.length,
    completedStages: progress.stages.filter((stage) => stage.status === "completed").length,
    report,
    style,
    styleUsable: Boolean(styleRaw) && style.usable !== false,
    chapterFiles,
    characterFiles,
    settingFiles,
    sidecar,
    tags,
    tagLabels,
    semanticBasis,
    evidence: {
      genre: evidence("拆文报告.md", findLine(reportRaw?.text, /^\s*题材\s*[:：]/u)) ?? evidence("概要.md", findLine(summaryRaw?.text, /^\s*题材\s*[:：]/u)),
      platform: evidence("拆文报告.md", findLine(reportRaw?.text, /^\s*目标平台\s*[:：]/u)),
      chapters: evidence("chapter_index.csv", findLine(indexRaw?.text, /^\d+,/u)),
      payoff: evidence("拆文报告.md", findLine(reportRaw?.text, /每\s*[\d.]+\s*章/u)),
      style: evidence("文风.md", findLine(styleRaw?.text, /文风可用\s*[:：]/u)),
      stages: evidence("_progress.md", findLine(progressRaw?.text, /^\|\s*stage\d+\s*\|/u))
    }
  };
}

async function fileExists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function applyGates(book, { profile, newBookName, workspaceRoot, extraExclude }) {
  const gates = [];
  const exclude = new Set([...profile.exclude, ...extraExclude]);
  if (newBookName && book.name === newBookName) gates.push({ code: "self", detail: "与目标新书同名" });
  const importRecord = path.join(workspaceRoot, book.name, ".story", "work", "导入记录.md");
  if (await fileExists(importRecord)) gates.push({ code: "imported", detail: "工作区存在同名书目录与导入记录，属于导入自拆" });
  if (!book.files.report || book.completedStages < profile.hardGates.minStage) {
    gates.push({ code: "incomplete", detail: `已完成 ${book.completedStages} 个阶段（要求 ${profile.hardGates.minStage} 个），${book.files.report ? "有" : "缺"}拆文报告` });
  }
  if (book.totals.chapters < profile.hardGates.minChapters) {
    gates.push({ code: "short", detail: `${book.totals.chapters} 章 < 门槛 ${profile.hardGates.minChapters} 章` });
  }
  if (book.sidecar && book.sidecar.schemaVersion !== SIDECAR_SCHEMA_VERSION) {
    gates.push({ code: "stale-sidecar", detail: `sidecar schemaVersion=${book.sidecar.schemaVersion}` });
  }
  if (exclude.has(book.name)) gates.push({ code: "excluded", detail: "在排除名单中" });
  return gates;
}

function scoreBand(value, bands) {
  for (const [threshold, score] of bands) if (value >= threshold) return score;
  return 0;
}

function usableSemantic(book, warnings) {
  const semantic = book.semantic;
  if (!semantic) return null;
  if (semantic.basis !== null && semantic.basis !== undefined && semantic.basis !== book.semanticBasis) {
    warnings.push(`语义评估 basis=${semantic.basis} 与当前拆文产物 ${book.semanticBasis} 不一致，已忽略模型分`);
    book.semanticStale = true;
    return null;
  }
  book.semanticStale = false;
  return semantic;
}

export function scoreBook(book, profile) {
  const warnings = [];
  const semantic = usableSemantic(book, warnings);
  const profileGenre = normalizeGenreText(profile.genre.join("/"));
  const bookGenre = normalizeGenreText(book.genreText);
  const semanticGenre = semanticScore(semantic?.genre);
  let genreScore;
  let genreSource;
  if (semanticGenre !== null) {
    genreScore = semanticGenre;
    genreSource = "model";
  } else {
    genreSource = "keyword";
    if (profileGenre.length === 0) {
      genreScore = 50;
      warnings.push("未配置目标题材，题材匹配按 50 分中性处理");
    } else {
      const matched = genreHits(profileGenre, bookGenre);
      const platformHit = profile.platform && book.platform && (book.platform.includes(profile.platform) || profile.platform.includes(book.platform)) ? 1 : 0;
      if (!book.platform) warnings.push("书侧缺目标平台，平台加分记 0");
      genreScore = round(80 * (matched / profileGenre.length) + 20 * platformHit);
      warnings.push("题材分是关键词预筛（没有语义评估），只作粗排");
    }
  }

  const emCount = book.tags.filter((tag) => /^EM-/u.test(tag)).length;
  const rhythmCount = book.tags.filter((tag) => /^(?:RH|TR)-/u.test(tag)).length;
  const stageScore = clamp01(book.completedStages / Math.max(profile.hardGates.minStage, 6));
  const emScore = scoreBand(emCount, [[3, 1], [2, 0.6], [1, 0.3]]);
  const rhythmScore = ratio(rhythmCount, 3);
  const characterScore = ratio(book.characterFiles, 8);
  const settingScore = ratio(book.settingFiles, 6);
  const coverageScore = book.totals.chapters > 0 ? clamp01(ratio(book.chapterFiles, book.totals.chapters) / 0.8) : (book.chapterFiles > 0 ? 1 : 0);
  const entityScore = ratio(book.sidecar?.entities ?? 0, 10);
  const structureFrameworkScore = round(100 * (
    0.30 * stageScore +
    0.15 * emScore +
    0.10 * rhythmScore +
    0.15 * characterScore +
    0.10 * settingScore +
    0.10 * coverageScore +
    0.10 * entityScore
  ));
  const modelFramework = semanticScore(semantic?.framework);
  const frameworkScore = modelFramework === null ? structureFrameworkScore : round(structureFrameworkScore * 0.5 + modelFramework * 0.5);

  const targetChapterChars = profile.targetChapterChars > 0 ? profile.targetChapterChars : 2800;
  const medianChars = median(book.chapterChars);
  const alignScore = medianChars > 0
    ? 1 - Math.min(1, Math.abs(Math.log(medianChars / targetChapterChars)) / Math.log(2))
    : 0.5;
  const payoffEvery = book.report.payoffEvery > 0 ? book.report.payoffEvery : profile.expectedPayoffEveryChapters;
  const payoffScore = 1 - Math.min(1, Math.abs(Math.log(payoffEvery / profile.expectedPayoffEveryChapters)) / Math.log(3));
  const volumeCv = book.volumes.length >= 2
    ? coefficientOfVariation(book.volumes.map((volume) => volume.wordsWan).filter((value) => value > 0))
    : null;
  const volumeScore = volumeCv === null ? 0.5 : 1 - Math.min(1, volumeCv);
  const longChapterRatio = book.chapterChars.length > 0
    ? book.chapterChars.filter((value) => value > 1.5 * targetChapterChars).length / book.chapterChars.length
    : 0;
  const longScore = 1 - Math.min(1, longChapterRatio / 0.3);
  const chapterScaleScore = 1 - Math.min(1, Math.abs(Math.log10(Math.max(1, book.totals.chapters / Math.max(1, profile.targetChapters)))));
  const rhythmScoreTotal = round(100 * (
    0.40 * alignScore +
    0.25 * payoffScore +
    0.15 * volumeScore +
    0.10 * longScore +
    0.10 * chapterScaleScore
  ));

  const structureStyleScore = round(100 * (
    0.30 * (book.files.style ? 1 : 0) +
    0.20 * (book.style.usable === true ? 1 : book.style.usable === false ? 0 : 0.5) +
    0.20 * ratio(book.style.metricHits, 4) +
    0.20 * ratio(book.style.snippets, 4) +
    0.10 * (book.files.styleSample ? 1 : 0)
  ));
  const modelStyle = semanticScore(semantic?.style);
  const styleScore = modelStyle === null ? structureStyleScore : round(structureStyleScore * 0.5 + modelStyle * 0.5);

  const wordsWan = book.totals.wordsWan > 0 ? book.totals.wordsWan : 0;
  const targetWordsWan = (profile.targetChapters * targetChapterChars) / 10000;
  const wordsScaleScore = 1 - Math.min(1, Math.abs(Math.log10(Math.max(1, wordsWan / Math.max(1, targetWordsWan)))));
  const scaleScore = round(100 * (0.6 * chapterScaleScore + 0.4 * wordsScaleScore));

  const scores = {
    genre: genreScore,
    framework: frameworkScore,
    rhythm: rhythmScoreTotal,
    style: styleScore,
    scale: scaleScore
  };
  book.semanticGenre = semanticGenre;
  book.genreSource = genreSource;
  book.frameworkSource = modelFramework === null ? "structure" : "model+structure";
  book.styleSource = modelStyle === null ? "structure" : "model+structure";
  const weightTotal = DIMENSIONS.reduce((sum, key) => sum + (profile.weights[key] > 0 ? profile.weights[key] : 0), 0);
  const total = weightTotal > 0
    ? round(DIMENSIONS.reduce((sum, key) => sum + scores[key] * (profile.weights[key] > 0 ? profile.weights[key] : 0), 0) / weightTotal)
    : 0;

  return { scores: { ...scores, total }, warnings };
}

function compareCandidates(a, b) {
  if (b.scores.total !== a.scores.total) return b.scores.total - a.scores.total;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function selectBooks(scored, profile) {
  const warnings = [];
  const eligible = scored.filter((book) => book.gates.length === 0).sort(compareCandidates);
  const mainCandidates = eligible.filter((book) => book.styleUsable);
  const main = mainCandidates[0] ?? null;
  if (eligible.length > 0 && !main) warnings.push("没有文风可用的候选，只给副对标候选");
  if (main && eligible[0] !== main && !eligible[0].styleUsable) {
    warnings.push(`${eligible[0].name} 综合分最高但文风不可用（文风.md 标记为否或缺文件），已降为副对标`);
  }
  if (profile.hardGates.requireStyleForMain && main === null && eligible.length > 0) {
    warnings.push("主对标要求文风可用：可用的书里没有一本有 文风.md");
  }

  const selected = [];
  const remaining = eligible.filter((book) => book !== main);
  if (main) {
    while (selected.length < 2) {
      let best = null;
      for (const candidate of remaining) {
        if (selected.includes(candidate)) continue;
        const difference = structureDifference(main, candidate);
        const diversity = selected.every((picked) => structureDifference(picked, candidate).total >= 15);
        if (!diversity) continue;
        const semanticComplement = candidate.semanticStale === true ? null : semanticScore(candidate.semantic?.complement);
        const complement = semanticComplement ?? difference.total;
        const rank = 0.5 * candidate.scores.total + 0.5 * complement;
        if (!best || rank > best.rank || (rank === best.rank && candidate.name < best.book.name)) {
          best = { book: candidate, rank, complement, parts: difference.parts, source: semanticComplement === null ? "structure" : "model" };
        }
      }
      if (!best) break;
      selected.push(best.book);
      best.book.complement = best.complement;
      best.book.complementParts = best.parts;
      best.book.complementSource = best.source;
    }
  }
  if (main && selected.length < 2) warnings.push(`副对标只找到 ${selected.length} 本：其余候选与已选书同质或不存在`);
  if (eligible.length === 1) warnings.push("只有一本可用书，无法形成 1 主 + 2 副组合");

  return { main, secondary: selected, warnings };
}

function mergeProfile(raw, presetName, overrides) {
  const preset = PRESETS[presetName];
  if (!preset) throw new UsageError(`未知 preset: ${presetName}（可用：${Object.keys(PRESETS).join(", ")}）`);
  const merged = {
    ...DEFAULT_PROFILE,
    ...raw,
    hardGates: { ...DEFAULT_PROFILE.hardGates, ...(raw.hardGates ?? {}) },
    weights: { ...preset, ...(raw.weights ?? {}) },
    preset: presetName
  };
  if (overrides.genre) merged.genre = overrides.genre;
  if (overrides.platform) merged.platform = overrides.platform;
  if (overrides.targetChapters) merged.targetChapters = overrides.targetChapters;
  if (overrides.exclude.length > 0) merged.exclude = sortedUnique([...(merged.exclude ?? []), ...overrides.exclude]);

  if (merged.schemaVersion !== SCHEMA_VERSION) {
    throw new UsageError(`profile.schemaVersion 必须是 ${SCHEMA_VERSION}，实际是 ${merged.schemaVersion}`);
  }
  if (!Array.isArray(merged.genre) || merged.genre.some((item) => typeof item !== "string")) {
    throw new UsageError("profile.genre 必须是字符串数组");
  }
  if (typeof merged.platform !== "string") throw new UsageError("profile.platform 必须是字符串");
  for (const key of ["targetChapters", "targetChapterChars", "expectedPayoffEveryChapters"]) {
    if (!Number.isFinite(merged[key]) || merged[key] <= 0) throw new UsageError(`profile.${key} 必须是正数`);
  }
  for (const key of DIMENSIONS) {
    const value = merged.weights[key];
    if (!Number.isFinite(value) || value < 0) throw new UsageError(`profile.weights.${key} 必须是非负数`);
  }
  if (!Number.isFinite(merged.weights.genre) || merged.weights.genre < 0) throw new UsageError("profile.weights.genre 必须是非负数");
  for (const key of ["minStage", "minChapters"]) {
    if (!Number.isFinite(merged.hardGates[key]) || merged.hardGates[key] < 1) throw new UsageError(`profile.hardGates.${key} 必须是正整数`);
  }
  if (!Array.isArray(merged.exclude) || merged.exclude.some((item) => typeof item !== "string")) {
    throw new UsageError("profile.exclude 必须是字符串数组");
  }
  return merged;
}

async function loadProfile({ root, args }) {
  const explicit = args.profile ? path.resolve(args.profile) : null;
  const workspaceProfile = path.join(root, ".oh-story", "benchmark-profile.json");
  const file = explicit ?? workspaceProfile;
  let raw = {};
  let source = "default";
  if (await fileExists(file)) {
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) throw new UsageError(`读取 profile 失败：${file}`);
    try {
      raw = JSON.parse(stripBom(text));
    } catch {
      throw new UsageError(`profile 不是合法 JSON：${file}`);
    }
    source = explicit ? "explicit" : "workspace";
  } else if (explicit) {
    throw new UsageError(`找不到 --profile 指定的文件：${explicit}`);
  }
  for (const key of Object.keys(raw)) {
    if (!PROFILE_KEYS.has(key)) throw new UsageError(`profile 含未知字段：${key}`);
  }

  const bookArg = args.book ? path.resolve(args.book) : null;
  const newBookName = bookArg ? path.basename(bookArg) : "";
  if (bookArg && await fileExists(bookArg)) {
    const positioning = await readHead(path.join(bookArg, "设定", "题材定位.md"));
    if (positioning) {
      const genre = findLine(positioning.text, /^\s*题材\s*[:：]/u);
      const platform = findLine(positioning.text, /^\s*(?:目标平台|平台)\s*[:：]/u);
      if (genre && (raw.genre ?? []).length === 0) {
        raw.genre = genre.text.replace(/^\s*题材\s*[:：]\s*/u, "").split(/[\/、,，｜|]+/u).map((part) => part.trim()).filter(Boolean);
      }
      if (platform && !raw.platform) raw.platform = platform.text.replace(/^\s*(?:目标平台|平台)\s*[:：]\s*/u, "").trim();
    }
  }

  const presetName = args.preset || raw.preset || "balanced";
  const profile = mergeProfile(raw, presetName, {
    genre: args.genre ? args.genre.split(/[,，、]/u).map((part) => part.trim()).filter(Boolean) : null,
    platform: args.platform ?? "",
    targetChapters: args.targetChapters ?? 0,
    exclude: args.exclude ? args.exclude.split(/[,，、]/u).map((part) => part.trim()).filter(Boolean) : []
  });
  const warnings = [];
  if (source === "default" && profile.genre.length === 0) warnings.push("没有 profile 也没有目标题材，按 balanced 默认档");
  return { profile, source, newBookName, bookArg, warnings };
}

function formatBookLine(book) {
  const status = book.gates.length === 0 ? "可用" : `剔除(${book.gates.map((gate) => gate.code).join(",")})`;
  return `${book.name}\t${book.totals.chapters} 章\t${book.totals.wordsWan} 万字\t${book.completedStages} 阶段\t${status}`;
}

function renderScan(books, result) {
  const lines = ["# 对标候选体检", ""];
  for (const book of books) lines.push(formatBookLine(book));
  const gated = books.filter((book) => book.gates.length > 0);
  if (gated.length > 0) {
    lines.push("", "## 先补拆", "");
    for (const book of gated) {
      lines.push(`- ${book.name}：${book.gates.map((gate) => `${gate.code}（${gate.detail}）`).join("；")}`);
    }
  }
  if (result) lines.push("", `可用 ${result.eligible.length} 本，主对标：${result.main?.name ?? "无"}`);
  return `${lines.join("\n")}\n`;
}

function renderCard({ newBookName, profile, pick, eligible, excluded, opportunities = null }) {
  const lines = [];
  const main = pick.main;
  lines.push(`# 对标基准卡：${newBookName || "（未指定新书）"}`, "");
  lines.push("> 由 benchmark_recommend.mjs 生成；登记与复制仍由 story-long-write 执行。", "");
  const modelJudged = [...eligible, ...excluded].some((book) => book.genreSource === "model");
  lines.push(modelJudged
    ? "> 题材匹配来自模型语义评估（语义评估.json）。"
    : "> 题材匹配是关键词预筛：没有 语义评估.json，正式选书前先让模型补语义评估后重跑。", "");
  if (!main) {
    lines.push("## 主对标书：无", "", "当前没有文风可用的候选。先补拆，再用 `--preset style-first` 重跑。", "");
  } else {
    lines.push(`## 主对标书：${main.name}`, "");
    lines.push(`- 综合分：${main.scores.total}（题材 ${main.scores.genre} / 框架 ${main.scores.framework} / 节奏 ${main.scores.rhythm} / 文风 ${main.scores.style} / 规模 ${main.scores.scale}）`);
    const evidenceLines = [main.evidence.genre, main.evidence.payoff, main.evidence.style].filter(Boolean);
    for (const item of evidenceLines) lines.push(`- 依据：${item.file}:${item.line} ${item.text}`);
    lines.push("");
    lines.push("### 借什么");
    lines.push("");
    lines.push(`- 文风参数：段长中位/对话占比/句长/章名基线（详见 ${main.name}/文风.md）`);
    lines.push(`- 节奏基线：章字数中位 ${median(main.chapterChars) || "未知"} 字、爽点每 ${main.report.payoffEvery || "未知"} 章、卷数 ${main.volumes.length}`);
    lines.push("- 开局三章指标：黄金三章评分与首章钩子写法（详见 快速预览.md / 章节/第1章_深度拆解.md）");
    lines.push("");
    lines.push("### 不借什么");
    lines.push("");
    lines.push("- 专有设定、人物关系、事件链、场面与原文句子");
    lines.push("");
  }

  for (const book of pick.secondary) {
    const sourceLabel = book.complementSource === "model" ? "模型语义互补" : "结构差异";
    lines.push(`## 副对标：${book.name}（补差异 ${book.complement ?? 0}% · ${sourceLabel}）`, "");
    const parts = book.complementParts;
    const breakdown = parts === undefined || parts === null
      ? ""
      : `（标签 ${parts.tags} / 章节曲线 ${parts.curve} / 节奏强度 ${parts.pace} / 规模 ${parts.scope}）`;
    lines.push(`- 综合分：${book.scores.total}；与主对标结构差异 ${book.complement ?? 0}%${breakdown}`);
    const borrowed = book.tags
      .filter((tag) => !main || !main.tags.includes(tag))
      .map((tag) => book.tagLabels?.[tag] ?? tag)
      .slice(0, 3);
    lines.push(`- 借哪个单点：${borrowed.length > 0 ? borrowed.join("、") : "（与主对标同构，借其节奏参数即可）"}`);
    const evidenceLine = book.evidence.genre ?? book.evidence.payoff;
    if (evidenceLine) lines.push(`- 依据：${evidenceLine.file}:${evidenceLine.line} ${evidenceLine.text}`);
    lines.push("");
  }

  if (opportunities !== null && opportunities.gaps.length > 0) {
    lines.push("## 选题机会（来自 机会图谱）", "");
    for (const gap of opportunities.gaps) {
      lines.push(`- ${gap.positioning}（置信度 ${gap.confidence}）：${gap.why}`);
      if (gap.evidence.length > 0) lines.push(`  - 依据：${gap.evidence.join("、")}`);
    }
    lines.push("", "> 选题机会只提示市场缺位，不等于本书定位；对标仍是结构参考，不搬内容。", "");
  }
  if (opportunities !== null && opportunities.saturation.length > 0) {
    lines.push("## 题材饱和度", "");
    for (const item of opportunities.saturation) lines.push(`- ${item.genre}：${item.note}`);
    lines.push("");
  }
  lines.push("## 禁用清单", "");
  lines.push("- 不得复刻：专有名词、角色关系、事件顺序、标志性台词、原文句子");
  lines.push("- 不得把对标书条目抄进本书 `设定/`；只借结构位与参数");
  lines.push("- 导入自拆的书不登记为对标", "");
  lines.push("## 登记建议（由 story-long-write 落盘）", "");
  lines.push(`- 主对标书：${main?.name ?? "无"}`);
  if (main || pick.secondary.length > 0) {
    lines.push("", "| 书名 | 题材类型 | 引用强度 | 用途 |", "|---|---|---|---|");
    if (main) lines.push(`| ${main.name} | ${main.genreText || "未知"} | 主 | 文风与节奏基线 |`);
    for (const book of pick.secondary) {
      lines.push(`| ${book.name} | ${book.genreText || "未知"} | 辅 | 补 ${book.tags.slice(0, 3).join("、") || "单点结构"} |`);
    }
  }
  lines.push("");
  const total = eligible.length + excluded.length;
  lines.push(`## 候选概览（${total} 本中 ${eligible.length} 本可用）`, "");
  for (const book of [...eligible, ...excluded]) {
    if (book.gates.length > 0) {
      lines.push(`- ${book.name}：剔除（${book.gates.map((gate) => `${gate.code}: ${gate.detail}`).join("；")}）`);
    } else {
      const genreMark = book.genreSource === "model" ? "〔语义〕" : "〔关键词预筛〕";
      lines.push(`- ${book.name}：${book.scores.total} 分（题材 ${book.scores.genre}${genreMark} / 框架 ${book.scores.framework} / 节奏 ${book.scores.rhythm} / 文风 ${book.scores.style} / 规模 ${book.scores.scale}）`);
    }
  }
  lines.push("", `> 生效配置：preset=${profile.preset}，权重 ${JSON.stringify(profile.weights)}。分数只用于排序与解释，不是对书的质量评价。`, "");
  return `${lines.join("\n")}\n`;
}

function parseArgs(argv) {
  const raw = argv.slice(2);
  const first = raw[0] ?? "recommend";
  const command = first.startsWith("-") ? "recommend" : first;
  const rest = first.startsWith("-") ? raw : raw.slice(1);
  const args = {
    command,
    root: "",
    book: "",
    profile: "",
    preset: "",
    exclude: "",
    genre: "",
    platform: "",
    targetChapters: 0,
    json: false,
    dryRun: false,
    help: command === "help"
  };
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    const [flag, inline] = token.includes("=") ? token.split("=", 2) : [token, null];
    const value = () => {
      if (inline !== null) return inline;
      const next = rest[index + 1];
      if (next === undefined || next.startsWith("-")) throw new UsageError(`${flag} 需要一个值`);
      index += 1;
      return next;
    };
    switch (flag) {
      case "--root": args.root = value(); break;
      case "--book": args.book = value(); break;
      case "--profile": args.profile = value(); break;
      case "--preset": args.preset = value(); break;
      case "--exclude": args.exclude = value(); break;
      case "--genre": args.genre = value(); break;
      case "--platform": args.platform = value(); break;
      case "--target-chapters": args.targetChapters = Number(value()); break;
      case "--json": args.json = true; break;
      case "--dry-run": args.dryRun = true; break;
      case "--help": args.help = true; break;
      default: throw new UsageError(`未知参数：${flag}`);
    }
  }
  return args;
}

function usage() {
  return [
    "Usage:",
    "  node benchmark_recommend.mjs scan      --root <工作区> [--json]",
    "  node benchmark_recommend.mjs recommend --root <工作区> [--book <新书目录>] [--profile <路径>]",
    "                                       [--preset balanced|style-first|structure-first|velocity]",
    "                                       [--exclude \"书A,书B\"] [--target-chapters N]",
    "                                       [--genre \"都市,系统流\"] [--platform 番茄]",
    "                                       [--json] [--dry-run]",
    "Writes only inside .oh-story/benchmark/{slug}/. Never reads 拆文库/*/原文/.",
    ""
  ].join("\n");
}

function assertInside(root, target) {
  const relative = path.relative(root, target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new ExitError(`拒绝写入工作区外路径：${target}`, 1);
  }
}

async function run(args) {
  if (!args.root) throw new UsageError("--root 是必填参数");
  const root = path.resolve(args.root);
  const library = path.join(root, LIBRARY_DIR);
  const entries = (await listDirectory(library)).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (entries.length === 0) throw new ExitError(`没有找到 ${LIBRARY_DIR}/ 或其中没有书目录：${library}`, 3);

  const { profile, source, newBookName, bookArg, warnings: profileWarnings } = await loadProfile({ root, args });
  const extraExclude = args.exclude ? args.exclude.split(/[,，、]/u).map((part) => part.trim()).filter(Boolean) : [];
  const slug = newBookName || "_workspace";
  const semantic = await loadSemantic(root, slug);
  const opportunities = await loadOpportunities(root);

  const books = [];
  for (const name of entries) {
    const book = await gatherBook({ library, name, newBookName, workspaceRoot: root });
    book.semantic = semantic.books.get(name) ?? null;
    books.push(book);
  }
  for (const book of books) {
    book.gates = await applyGates(book, { profile, newBookName, workspaceRoot: root, extraExclude });
    const scored = scoreBook(book, profile);
    book.scores = scored.scores;
    book.warnings = scored.warnings;
  }

  const eligible = books.filter((book) => book.gates.length === 0).sort(compareCandidates);
  const excluded = books.filter((book) => book.gates.length > 0);
  const pick = selectBooks(books, profile);
  const warnings = sortedUnique([...profileWarnings, ...semantic.warnings, ...opportunities.warnings, ...pick.warnings, ...eligible.flatMap((book) => book.warnings)]);

  if (args.command === "scan") {
    process.stdout.write(args.json
      ? `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, tool: "benchmark-recommend", profile: { preset: profile.preset, weights: profile.weights }, books: books.map(toJsonBook), warnings }, null, 2)}\n`
      : renderScan(books, { eligible, main: pick.main }));
    return 0;
  }

  if (eligible.length === 0) {
    process.stdout.write(renderScan(books, { eligible, main: null }));
    process.stderr.write("\n没有可用的对标候选；先按上面的补拆清单运行 /story-long-analyze。\n");
    return 2;
  }

  assertInside(root, path.join(root, BENCHMARK_ROOT, slug));
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    tool: "benchmark-recommend",
    profile: {
      preset: profile.preset,
      weights: profile.weights,
      genre: profile.genre,
      platform: profile.platform,
      targetChapters: profile.targetChapters,
      targetChapterChars: profile.targetChapterChars,
      expectedPayoffEveryChapters: profile.expectedPayoffEveryChapters,
      hardGates: profile.hardGates,
      exclude: profile.exclude,
      source
    },
    books: [...eligible, ...excluded].map(toJsonBook),
    semantic: {
      path: path.relative(root, semantic.path).split(path.sep).join("/"),
      books: [...semantic.books.keys()],
      warnings: semantic.warnings
    },
    opportunities,
    pick: { main: pick.main?.name ?? null, secondary: pick.secondary.map((book) => book.name), warnings },
    cardPath: `${BENCHMARK_ROOT.split(path.sep).join("/")}/${slug}/基准卡.md`
  };
  const card = renderCard({ newBookName: newBookName || (bookArg ? path.basename(bookArg) : ""), profile, pick, eligible, excluded, opportunities });

  if (!args.dryRun) {
    const dir = path.join(root, BENCHMARK_ROOT, slug);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "推荐.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "基准卡.md"), card, "utf8");
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(card);
    process.stdout.write(`\n写出：${args.dryRun ? "（--dry-run，未写盘）" : payload.cardPath}\n`);
  }
  return 0;
}

function toJsonBook(book) {
  return {
    name: book.name,
    status: book.gates.length === 0 ? "eligible" : "excluded",
    gates: book.gates,
    scores: book.scores,
    genreSource: book.genreSource ?? "keyword",
    frameworkSource: book.frameworkSource ?? "structure",
    styleSource: book.styleSource ?? "structure",
    semanticBasis: book.semanticBasis,
    semanticStale: book.semanticStale === true,
    semantic: book.semantic ?? null,
    styleUsable: book.styleUsable,
    totals: book.totals,
    genre: book.genreText,
    platform: book.platform,
    tags: book.tags,
    complement: book.complement ?? null,
    complementSource: book.complementSource ?? null,
    complementParts: book.complementParts ?? null,
    evidence: [book.evidence.genre, book.evidence.platform, book.evidence.chapters, book.evidence.payoff, book.evidence.style, book.evidence.stages]
      .filter(Boolean)
      .slice(0, 6)
  };
}

async function main(argv) {
  let args;
  try {
    args = parseArgs(argv);
    if (args.help) {
      process.stdout.write(usage());
      return 0;
    }
    if (args.command !== "scan" && args.command !== "recommend") throw new UsageError(`未知子命令：${args.command}`);
    return await run(args);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${usage()}`);
      return 1;
    }
    if (error instanceof ExitError) {
      process.stderr.write(`${error.message}\n`);
      return error.code;
    }
    process.stderr.write(`benchmark_recommend 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv).then((code) => {
    process.exitCode = code;
  });
}

export { main, run, parseArgs, loadProfile, applyGates, gatherBook };
