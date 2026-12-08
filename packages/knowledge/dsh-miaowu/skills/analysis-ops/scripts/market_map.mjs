#!/usr/bin/env node
/**
 * market_map: 拆文库题材-结构图谱（选题辅助）。
 *
 * 汇总每本书的题材、章数、字数、卷数、爽点间隔、EM/RH 数，输出
 * `.oh-story/market-map/图谱.json` 与 `图谱.md`。只读元数据、不读原文。
 *
 * 用法：node market_map.mjs --root <工作区> [--json] [--dry-run]
 */

import { mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const LIBRARY_DIR = "拆文库";
export const MAP_DIR = path.join(".oh-story", "market-map");
const MAX_READ = 200 * 1024;
const PLOT_TYPES = ["主线", "爱情", "成长", "复仇", "寻宝", "悬疑", "战斗", "权谋", "修炼", "危机", "谜团", "日常", "其他"];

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

function field(text, pattern) {
  if (!text) return "";
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(pattern);
    if (match) return (match[1] ?? "").trim();
  }
  return "";
}

function chaptersOf(csv) {
  if (!csv) return 0;
  return Math.max(0, csv.split(/\r?\n/u).filter((line) => line.trim() !== "").length - 1);
}

function volumeShare(csv) {
  if (!csv) return { volumes: 0, cv: 0 };
  const lines = csv.split(/\r?\n/u).filter(Boolean);
  const header = lines[0].replace(/^\ufeff/u, "").split(",").map((cell) => cell.trim().toLowerCase());
  const volumeIndex = header.indexOf("volume");
  const charsIndex = header.indexOf("char_count");
  if (volumeIndex < 0) return { volumes: 0, cv: 0 };
  const byVolume = new Map();
  for (const line of lines.slice(1)) {
    const cells = line.split(",");
    const name = cells[volumeIndex];
    if (!name) continue;
    byVolume.set(name, (byVolume.get(name) ?? 0) + (charsIndex >= 0 ? Number(cells[charsIndex] ?? 0) || 0 : 1));
  }
  const values = [...byVolume.values()];
  if (values.length < 2) return { volumes: values.length, cv: 0 };
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { volumes: values.length, cv: Math.sqrt(variance) / mean };
}

export async function inspect(root, name) {
  const dir = path.join(root, LIBRARY_DIR, name);
  const summary = await readHead(path.join(dir, "概要.md"));
  const report = await readHead(path.join(dir, "拆文报告.md"));
  const csv = await readHead(path.join(dir, "chapter_index.csv"));
  const emotion = (await readHead(path.join(dir, "剧情", "情绪模块.md"))) ?? "";
  const rhythm = (await readHead(path.join(dir, "剧情", "节奏.md"))) ?? "";
  const plotTexts = [];
  try {
    for (const entry of await readdir(path.join(dir, "剧情"), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const text = await readHead(path.join(dir, "剧情", entry.name));
      if (text) plotTexts.push(text);
    }
  } catch { /* 缺剧情目录 */ }
  const chapters = Number(field(summary, /总章数\s*[:：]\s*(\d+)/u) || chaptersOf(csv));
  const wordsWan = Number(field(summary, /总字数\s*[:：]\s*([\d.]+)\s*万/u) || 0);
  const genre = field(report, /^\s*题材\s*[:：]\s*(.+)$/u) || field(summary, /^\s*题材\s*[:：]\s*(.+)$/u);
  const payoffMatch = report?.match(/每\s*([\d.]+)\s*章/u);
  const emCount = new Set(emotion.match(/EM-\d+/gu) ?? []).size;
  const rhCount = new Set(rhythm.match(/(?:RH|TR)-\d+/gu) ?? []).size;
  const plotTypes = new Set();
  const pattern = new RegExp("｜\\s*([^|\\n]+?)\\s*\\|", "gu");
  const known = new Set(PLOT_TYPES);
  for (const text of plotTexts) {
    for (const match of text.matchAll(pattern)) {
      for (const part of (match[1] ?? "").split(/[\/、,，]/u)) {
        const type = part.trim();
        if (known.has(type)) plotTypes.add(type);
      }
    }
  }
  const { volumes, cv } = volumeShare(csv);
  return {
    name,
    genre: genre || "未知",
    chapters,
    wordsWan,
    volumes,
    volumeCv: Number(cv.toFixed(2)),
    payoffEvery: payoffMatch ? Number(payoffMatch[1]) : 0,
    emCount,
    rhCount,
    plotTypes: [...plotTypes].sort()
  };
}

function renderMarkdown(payload) {
  const lines = [
    "# 拆文库题材-结构图谱",
    "",
    `共 ${payload.books.length} 本。`,
    "",
    "| 书名 | 题材 | 章数 | 字数(万) | 卷数 | 卷长CV | 爽点间隔(章) | EM | RH | 剧情类型 |",
    "|---|---|---|---|---|---|---|---|---|---|"
  ];
  for (const book of payload.books) {
    lines.push(`| ${book.name} | ${book.genre} | ${book.chapters} | ${book.wordsWan} | ${book.volumes} | ${book.volumeCv} | ${book.payoffEvery || "未知"} | ${book.emCount} | ${book.rhCount} | ${book.plotTypes.join("、") || "未知"} |`);
  }
  const genres = new Map();
  for (const book of payload.books) genres.set(book.genre, (genres.get(book.genre) ?? 0) + 1);
  lines.push("", "## 题材分布", "");
  for (const [genre, count] of [...genres.entries()].sort((a, b) => b[1] - a[1])) lines.push(`- ${genre}：${count} 本`);
  lines.push("", "> 样本少时只作参考，不要据此下「什么题材能爆」的结论。", "");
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
  if (args.help) { process.stdout.write("Usage:\n  node market_map.mjs --root <工作区> [--json] [--dry-run]\n"); return 0; }
  if (!args.root) throw new UsageError("--root 是必填参数");
  const root = path.resolve(args.root);
  let entries;
  try { entries = await readdir(path.join(root, LIBRARY_DIR), { withFileTypes: true }); } catch {
    throw new UsageError(`没有找到 ${LIBRARY_DIR}/：${root}`);
  }
  const names = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const books = [];
  for (const name of names) books.push(await inspect(root, name));
  const payload = { schemaVersion: SCHEMA_VERSION, tool: "market-map", books };
  const markdown = renderMarkdown(payload);
  if (!args.dryRun) {
    const dir = path.join(root, MAP_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "图谱.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "图谱.md"), markdown, "utf8");
  }
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : markdown);
  return 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`market_map 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
