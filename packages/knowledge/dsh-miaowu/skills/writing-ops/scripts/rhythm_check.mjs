#!/usr/bin/env node
/**
 * rhythm_check: 写作节奏偏差预警——章长与章节数对比结构基准，发现「越写越水」。
 *
 * 用法：
 *   node rhythm_check.mjs --book <书目录> [--params <基准参数.json>] [--chapters 正文] [--json]
 */

import { open, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
const MAX_READ = 512 * 1024;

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

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

export function analyzeChapters(chapters, params) {
  const lengths = chapters.map((chapter) => chapter.chars).filter((value) => value > 0);
  const medianChars = Math.round(median(lengths));
  const target = params?.chapterChars ?? 2800;
  const warnings = [];
  if (lengths.length === 0) warnings.push("没有可读的正文，跳过节奏检查。");
  if (lengths.length > 0 && Math.abs(medianChars - target) > target * 0.25) {
    warnings.push(`章长中位 ${medianChars} 字，偏离基准 ${target} 超过 25%。`);
  }
  const short = chapters.filter((chapter) => chapter.chars > 0 && chapter.chars < target * 0.6);
  if (short.length > 0) warnings.push(`${short.length} 章明显偏短（< ${Math.round(target * 0.6)} 字）：${short.slice(0, 5).map((chapter) => chapter.name).join("、")}`);
  const volumeTarget = params?.volumeChapters ?? 0;
  if (volumeTarget > 0 && chapters.length > 0 && chapters.length > volumeTarget * 1.3) {
    warnings.push(`本卷已有 ${chapters.length} 章，超过基准卷长 ${volumeTarget} 章的 30%，考虑切卷。`);
  }
  return { chapters: chapters.length, medianChars, target, warnings };
}

export function parseArgs(argv) {
  const args = { book: "", params: "", chapters: "正文", json: false, help: false };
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
      case "--params": args.params = value(); break;
      case "--chapters": args.chapters = value(); break;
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
    process.stdout.write("Usage:\n  node rhythm_check.mjs --book <书目录> [--params <基准参数.json>] [--chapters 正文] [--json]\n");
    return 0;
  }
  if (!args.book) throw new UsageError("--book 是必填");
  const bookDir = path.resolve(args.book);
  let params = null;
  if (args.params) {
    const raw = await readText(path.resolve(args.params));
    if (raw) { try { params = JSON.parse(raw); } catch { throw new UsageError("--params 不是合法 JSON"); } }
  }
  let entries = [];
  try {
    entries = (await readdir(path.join(bookDir, args.chapters), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch {
    throw new UsageError(`没有 ${args.chapters}/ 目录：${bookDir}`);
  }
  const chapters = [];
  for (const name of entries) {
    const text = await readText(path.join(bookDir, args.chapters, name));
    if (text === null) continue;
    chapters.push({ name, chars: (text.match(/[\u4e00-\u9fff]/gu) ?? []).length });
  }
  const result = analyzeChapters(chapters, params);
  const payload = { schemaVersion: SCHEMA_VERSION, tool: "rhythm-check", book: path.basename(bookDir), ...result };
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : [
    `# 节奏检查：${payload.book}`,
    "",
    `- 章节：${result.chapters}`,
    `- 章长中位：${result.medianChars} 字（基准 ${result.target}）`,
    "",
    ...(result.warnings.length === 0 ? ["没有发现明显偏差。"] : result.warnings.map((warning) => `- [warn] ${warning}`)),
    ""
  ].join("\n"));
  return result.warnings.length === 0 ? 0 : 2;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`rhythm_check 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
