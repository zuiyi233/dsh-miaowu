#!/usr/bin/env node
/**
 * blueprint_batch: 按章批量生成细纲七字段蓝图草案（作者确认后再落细纲）。
 *
 * 输入：书目录（可选）与章号范围；基准参数来自
 * `.oh-story/benchmark/{slug}/基准参数.json`（没有则用书内 文风.md / 默认值）。
 * 输出：`大纲/蓝图草案-第{A}-{B}章.md`，每章七字段 + 五小节骨架，未定内容写 [待填]。
 *
 * 用法：
 *   node blueprint_batch.mjs --root <工作区> --book <书目录> --chapters 1-10 [--json] [--dry-run]
 */

import { mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const BASELINE_DIR = path.join(".oh-story", "benchmark");
const DEFAULT_PARAMS = {
  chapterChars: 2800,
  payoffEvery: 6,
  volumeChapters: 40
};
const FIELDS = ["核心事件", "字数目标", "属于哪段剧情", "目标情绪", "主角目标/关键选择", "章首钩子", "爽点"];

class UsageError extends Error {}

function stripBom(value) {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

async function readHead(file, cap = 64 * 1024) {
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

function field(text, pattern) {
  if (!text) return 0;
  const match = text.match(pattern);
  return match ? Number(match[1]) : 0;
}

export async function loadParams(root, bookDir) {
  const params = { ...DEFAULT_PARAMS };
  const style = await readHead(path.join(bookDir, "文风.md"));
  const styleChars = field(style, /段长中位[^\d]*(\d+)/u);
  if (styleChars > 0) params.paragraphChars = styleChars;
  const baselineFiles = [];
  try {
    const { readdir } = await import("node:fs/promises");
    for (const entry of await readdir(path.join(root, BASELINE_DIR), { withFileTypes: true })) {
      if (entry.isDirectory()) baselineFiles.push(path.join(root, BASELINE_DIR, entry.name, "基准参数.json"));
    }
  } catch { /* 没跑过 benchmark */ }
  for (const file of baselineFiles.sort()) {
    const raw = await readHead(file);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Number.isFinite(parsed.chapterChars) && parsed.chapterChars > 0) params.chapterChars = parsed.chapterChars;
      if (Number.isFinite(parsed.payoffEvery) && parsed.payoffEvery > 0) params.payoffEvery = parsed.payoffEvery;
      break;
    } catch { /* 跳过坏文件 */ }
  }
  return params;
}

export function renderBlueprint({ start, end, params, source }) {
  const lines = [
    `# 蓝图草案：第${start}-${end}章`,
    "",
    `> 由 blueprint_batch.mjs 生成（来源：${source}）。七字段骨架，作者确认后再写入细纲；未定内容保持 [待填]。`,
    "",
    `- 字数目标：${params.chapterChars} 字/章`,
    `- 爽点间隔：约每 ${params.payoffEvery} 章一次`,
    ""
  ];
  for (let chapter = start; chapter <= end; chapter += 1) {
    const payoff = (chapter - start + 1) % params.payoffEvery === 0;
    lines.push(`## 第${chapter}章 [待填标题]`, "");
    lines.push(`- 核心事件：[待填]`);
    lines.push(`- 字数目标：${params.chapterChars} 字`);
    lines.push(`- 属于哪段剧情：[待填]`);
    lines.push(`- 目标情绪：[待填]`);
    lines.push(`- 主角目标/关键选择：[待填]`);
    lines.push(`- 章首钩子：[待填]`);
    lines.push(`- 爽点：${payoff ? `本轮爽点章（每 ${params.payoffEvery} 章一次，需兑现）` : "[待填]"}`);
    lines.push("");
    lines.push("### 这章怎么走");
    lines.push("起因 → [待填] → 转折 → [待填] → 结尾钩子");
    lines.push("");
    lines.push("### 分场");
    lines.push("- 主戏：[待填]");
    lines.push("- 轻过场/收尾：[待填]");
    lines.push("");
    lines.push("### 情节安排");
    lines.push("- 主线推进：[待填]");
    lines.push("- 辅线/关系线：[待填]");
    lines.push("");
    lines.push("### 人物关系和出场顺序");
    lines.push("[待填]");
    lines.push("");
    lines.push("### 结尾设定和钩子");
    lines.push("[待填]");
    lines.push("");
  }
  return lines.join("\n");
}

export function parseRange(value) {
  const match = String(value ?? "").match(/^(\d+)\s*[-–—~至]\s*(\d+)$/u);
  if (!match) throw new UsageError("--chapters 需要形如 1-10 的范围");
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (start < 1 || end < start) throw new UsageError("--chapters 范围不合法");
  if (end - start + 1 > 200) throw new UsageError("一次最多生成 200 章蓝图");
  return { start, end };
}

export function parseArgs(argv) {
  const args = { root: "", book: "", chapters: "", json: false, dryRun: false, help: false };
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
      case "--book": args.book = value(); break;
      case "--chapters": args.chapters = value(); break;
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
    process.stdout.write("Usage:\n  node blueprint_batch.mjs --root <工作区> --book <书目录> --chapters 1-10 [--json] [--dry-run]\n");
    return 0;
  }
  if (!args.root || !args.book || !args.chapters) throw new UsageError("--root、--book、--chapters 都是必填");
  const { start, end } = parseRange(args.chapters);
  const root = path.resolve(args.root);
  const bookDir = path.resolve(args.book);
  const params = await loadParams(root, bookDir);
  const source = params.chapterChars === DEFAULT_PARAMS.chapterChars ? "默认值" : "基准参数/文风";
  const markdown = renderBlueprint({ start, end, params, source });
  const outPath = path.join(bookDir, "大纲", `蓝图草案-第${start}-${end}章.md`);
  if (!args.dryRun) {
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, markdown, "utf8");
  }
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    tool: "blueprint-batch",
    book: path.basename(bookDir),
    range: { start, end },
    params,
    chapters: end - start + 1,
    fields: FIELDS,
    output: path.relative(root, outPath).split(path.sep).join("/"),
    written: !args.dryRun
  };
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : `${markdown}\n写出：${payload.output}\n`);
  return 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`blueprint_batch 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
