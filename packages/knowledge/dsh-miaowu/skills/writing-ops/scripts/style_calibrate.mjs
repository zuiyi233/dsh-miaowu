#!/usr/bin/env node
/**
 * style_calibrate: 单章文风校准——把本章实测指标与对标文风参数对比，给可执行修订建议。
 *
 * 指标：字数、段长中位、对话占比、单句均长、！？密度。
 * 参数来源：书内 `文风.md`（段长中位 / 对话占比 / 单句对白均长），缺项用默认值。
 *
 * 用法：
 *   node style_calibrate.mjs --file <章节.md> --profile <文风.md> [--json]
 *   node style_calibrate.mjs --root <工作区> --book <书目录> --chapter <章节.md> [--json]
 */

import { open, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
const MAX_READ = 512 * 1024;
const DEFAULTS = { paragraphMedian: 40, dialogueRatio: 22, dialogueSentence: 16 };

class UsageError extends Error {}

function stripBom(value) {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

async function readText(file, cap = MAX_READ) {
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

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const CJK = /[\u4e00-\u9fff]/gu;

export function measure(text) {
  const paragraphs = text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== "");
  const paragraphLengths = paragraphs.map((line) => (line.match(CJK) ?? []).length).filter((value) => value > 0);
  const chars = (text.match(CJK) ?? []).length;
  const quoted = [...text.matchAll(/[“「]([^”」]{1,400})[”」]/gu)].map((match) => match[1]);
  const dialogueChars = quoted.reduce((sum, item) => sum + (item.match(CJK) ?? []).length, 0);
  const sentences = text.split(/[。！？!?；;]/u).map((item) => item.trim()).filter((item) => item !== "");
  const sentenceLengths = sentences.map((item) => (item.match(CJK) ?? []).length).filter((value) => value > 0);
  const dialogueSentences = quoted.flatMap((item) => item.split(/[。！？!?]/u)).map((item) => item.trim()).filter(Boolean);
  return {
    chars,
    paragraphs: paragraphs.length,
    paragraphMedian: Math.round(median(paragraphLengths)),
    dialogueRatio: chars > 0 ? Math.round((dialogueChars / chars) * 1000) / 10 : 0,
    sentenceMedian: Math.round(median(sentenceLengths)),
    dialogueSentenceMedian: dialogueSentences.length > 0 ? Math.round(median(dialogueSentences.map((item) => (item.match(CJK) ?? []).length))) : 0,
    exclamations: (text.match(/[！!]/gu) ?? []).length,
    questions: (text.match(/[？?]/gu) ?? []).length
  };
}

export function parseProfile(text) {
  const profile = { ...DEFAULTS, usable: false };
  if (!text) return profile;
  const usable = text.match(/文风可用\s*[:：]\s*(是|否)/u);
  profile.usable = usable ? usable[1] === "是" : false;
  const paragraph = text.match(/段长中位(?:\/\d+分位)?\s*(\d+)/u);
  if (paragraph) profile.paragraphMedian = Number(paragraph[1]);
  const dialogue = text.match(/对话占比[^\d]*([\d.]+)\s*%/u);
  if (dialogue) profile.dialogueRatio = Number(dialogue[1]);
  const sentence = text.match(/单句对白均长[^\d]*([\d.]+)/u);
  if (sentence) profile.dialogueSentence = Number(sentence[1]);
  return profile;
}

export function suggest(metrics, profile) {
  const items = [];
  if (profile.usable === false) items.push({ level: "info", text: "对标 文风.md 未标记「文风可用：是」，以下按默认参数比较。" });
  if (metrics.paragraphMedian > profile.paragraphMedian * 1.4) {
    items.push({ level: "warn", text: `段长中位 ${metrics.paragraphMedian} 字，明显长于对标的 ${profile.paragraphMedian}；把长段拆成 2–3 段，多留单句成段。` });
  } else if (metrics.paragraphMedian < profile.paragraphMedian * 0.6) {
    items.push({ level: "warn", text: `段长中位 ${metrics.paragraphMedian} 字偏短，碎得厉害；合并相邻短段，让信息成块。` });
  } else {
    items.push({ level: "ok", text: `段长中位 ${metrics.paragraphMedian} 字，接近对标的 ${profile.paragraphMedian}。` });
  }
  if (metrics.dialogueRatio < profile.dialogueRatio - 8) {
    items.push({ level: "warn", text: `对话占比 ${metrics.dialogueRatio}%，低于对标的 ${profile.dialogueRatio}%；把冲突改成当面交锋，用对白推进。` });
  } else if (metrics.dialogueRatio > profile.dialogueRatio + 12) {
    items.push({ level: "warn", text: `对话占比 ${metrics.dialogueRatio}%，高于对标的 ${profile.dialogueRatio}%；补动作与场景，别全靠说。` });
  } else {
    items.push({ level: "ok", text: `对话占比 ${metrics.dialogueRatio}%，与对标接近。` });
  }
  if (metrics.dialogueSentenceMedian > 0 && metrics.dialogueSentenceMedian > profile.dialogueSentence * 1.3) {
    items.push({ level: "warn", text: `单句对白均长 ${metrics.dialogueSentenceMedian} 字，长于对标的 ${profile.dialogueSentence}；把长台词切开，加接话和打断。` });
  }
  return items;
}

export function parseArgs(argv) {
  const args = { file: "", root: "", book: "", chapter: "", profile: "", json: false, help: false };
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
      case "--file": args.file = value(); break;
      case "--root": args.root = value(); break;
      case "--book": args.book = value(); break;
      case "--chapter": args.chapter = value(); break;
      case "--profile": args.profile = value(); break;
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
    process.stdout.write("Usage:\n  node style_calibrate.mjs --file <章节.md> [--profile <文风.md>] [--json]\n  node style_calibrate.mjs --root <工作区> --book <书目录> --chapter <章节.md> [--json]\n");
    return 0;
  }
  let chapterPath = args.file;
  let profilePath = args.profile;
  if (args.root && args.book) {
    const bookDir = path.resolve(args.root, args.book);
    if (!chapterPath && args.chapter) chapterPath = path.resolve(bookDir, args.chapter);
    if (!profilePath) profilePath = path.join(bookDir, "文风.md");
  }
  if (!chapterPath) throw new UsageError("需要 --file，或 --root/--book/--chapter");
  const text = await readText(path.resolve(chapterPath));
  if (text === null) throw new UsageError(`读不到章节：${chapterPath}`);
  const profile = parseProfile(profilePath ? await readText(profilePath) : null);
  const metrics = measure(text);
  const items = suggest(metrics, profile);
  const payload = { schemaVersion: SCHEMA_VERSION, tool: "style-calibrate", file: chapterPath, profile, metrics, suggestions: items };
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : [
    `# 文风校准：${path.basename(chapterPath)}`,
    "",
    `- 字数：${metrics.chars}`,
    `- 段长中位：${metrics.paragraphMedian}（对标 ${profile.paragraphMedian}）`,
    `- 对话占比：${metrics.dialogueRatio}%（对标 ${profile.dialogueRatio}%）`,
    `- 单句对白均长：${metrics.dialogueSentenceMedian} 字（对标 ${profile.dialogueSentence}）`,
    "",
    ...items.map((item) => `- [${item.level}] ${item.text}`),
    ""
  ].join("\n"));
  return 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`style_calibrate 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
