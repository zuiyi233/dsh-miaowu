#!/usr/bin/env node
/**
 * blueprint_check: 细纲/蓝图校验——七字段是否齐、章数是否正确、字数目标与爽点间隔是否符合基准。
 *
 * 用法：
 *   node blueprint_check.mjs --book <书目录> --file <蓝图.md> [--params <基准参数.json>] [--json]
 */

import { open } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
const MAX_READ = 512 * 1024;
const REQUIRED_FIELDS = ["核心事件", "字数目标", "属于哪段剧情", "目标情绪", "主角目标/关键选择", "章首钩子", "爽点"];

class UsageError extends Error {}

async function readText(file) {
  let handle;
  try { handle = await open(file, "r"); } catch { return null; }
  try {
    const info = await handle.stat();
    const buffer = Buffer.alloc(Math.min(info.size, MAX_READ));
    await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8").replace(/^\ufeff/u, "");
  } catch { return null; } finally { await handle.close(); }
}

function fieldValue(block, name) {
  const pattern = new RegExp(`^-\\s*${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}\\s*[：:]\\s*(.*)$`, "mu");
  const match = block.match(pattern);
  return match ? match[1].trim() : "";
}

export function checkBlueprint({ markdown, start, end, params }) {
  const chapters = [];
  const blocks = markdown.split(/^## /mu).slice(1);
  for (const block of blocks) {
    const heading = block.match(/^第(\d+)章\s*(.*)$/mu);
    if (!heading) continue;
    const chapter = Number(heading[1]);
    const gaps = [];
    for (const field of REQUIRED_FIELDS) {
      const value = fieldValue(block, field);
      if (value === "" || value.includes("[待填]")) gaps.push(`缺字段：${field}`);
    }
    const target = fieldValue(block, "字数目标");
    const chars = Number(target.match(/(\d+)/u)?.[1] ?? 0);
    if (params && chars > 0 && Math.abs(chars - params.chapterChars) > params.chapterChars * 0.2) {
      gaps.push(`字数目标 ${chars} 偏离基准 ${params.chapterChars}`);
    }
    chapters.push({ chapter, gaps, chars });
  }
  const expected = end - start + 1;
  const gaps = [];
  if (chapters.length !== expected) gaps.push(`章数 ${chapters.length}，期望 ${expected}`);
  const numbers = chapters.map((item) => item.chapter).sort((a, b) => a - b);
  for (let index = 1; index < numbers.length; index += 1) {
    if (numbers[index] !== numbers[index - 1] + 1) gaps.push(`章号不连续：${numbers[index - 1]} → ${numbers[index]}`);
  }
  if (params && params.payoffEvery > 0 && expected >= params.payoffEvery) {
    const marked = chapters.filter((item) => !item.gaps.some((gap) => gap.includes("爽点"))).length;
    const expectedPayoffs = Math.floor(expected / params.payoffEvery);
    if (Math.abs(marked - expectedPayoffs) > 1) {
      gaps.push(`爽点章 ${marked} 个，按每 ${params.payoffEvery} 章约 ${expectedPayoffs} 个`);
    }
  }
  return { ok: gaps.length === 0 && chapters.every((item) => item.gaps.length === 0), gaps, chapters };
}

export function parseArgs(argv) {
  const args = { book: "", file: "", params: "", json: false, help: false };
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
      case "--book": args.book = value(); break;
      case "--file": args.file = value(); break;
      case "--params": args.params = value(); break;
      case "--json": args.json = true; break;
      case "--help": args.help = true; break;
      default: throw new UsageError(`未知参数：${flag}`);
    }
  }
  return args;
}

export async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write("Usage:\n  node blueprint_check.mjs --book <书目录> --file <蓝图.md> [--params <基准参数.json>] [--json]\n");
    return 0;
  }
  if (!args.book || !args.file) throw new UsageError("--book 与 --file 都是必填");
  const markdown = await readText(path.resolve(args.file));
  if (markdown === null) throw new UsageError(`读不到蓝图：${args.file}`);
  const range = (markdown.match(/# 蓝图草案：第(\d+)-(\d+)章/u) ?? []);
  const start = Number(range[1] ?? 0);
  const end = Number(range[2] ?? 0);
  if (!start || !end) throw new UsageError("蓝图缺「# 蓝图草案：第A-B章」标题，无法确定范围");
  let params = null;
  if (args.params) {
    const raw = await readText(path.resolve(args.params));
    if (raw) { try { params = JSON.parse(raw); } catch { throw new UsageError("--params 不是合法 JSON"); } }
  }
  const result = checkBlueprint({ markdown, start, end, params });
  const payload = { schemaVersion: SCHEMA_VERSION, tool: "blueprint-check", book: path.basename(path.resolve(args.book)), file: args.file, range: { start, end }, ...result };
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : [
    `# 蓝图校验：第${start}-${end}章`,
    "",
    result.ok ? "通过：七字段齐全、章号连续、字数目标符合基准。" : "未通过：",
    ...result.gaps.map((gap) => `- ${gap}`),
    ...result.chapters.flatMap((item) => item.gaps.map((gap) => `- 第${item.chapter}章 ${gap}`)),
    ""
  ].join("\n"));
  return result.ok ? 0 : 2;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`blueprint_check 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
