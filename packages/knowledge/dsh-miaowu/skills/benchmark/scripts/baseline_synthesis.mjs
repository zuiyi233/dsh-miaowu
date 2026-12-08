#!/usr/bin/env node
/**
 * baseline_synthesis: 把 benchmark 推荐的 1 主 2 副合成为一份可执行的「结构基准」。
 *
 * 输入：`.oh-story/benchmark/{slug}/推荐.json` + 各书 概要/chapter_index/拆文报告。
 * 输出：同目录 `基准参数.json` 与 `结构基准.md`（目标章长、卷长、爽点间隔、情绪模块数）。
 * 只读拆文库元数据，不读原文、不复制内容。
 *
 * 用法：
 *   node baseline_synthesis.mjs --root <工作区> --slug <新书 slug> [--json] [--dry-run]
 *   node baseline_synthesis.mjs --root <工作区> --book <新书目录> [--json]
 */

import { createHash } from "node:crypto";
import { mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const BENCHMARK_DIR = path.join(".oh-story", "benchmark");
export const LIBRARY_DIR = "拆文库";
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

function median(values) {
  const list = values.filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b);
  if (list.length === 0) return 0;
  const middle = Math.floor(list.length / 2);
  return list.length % 2 === 1 ? list[middle] : (list[middle - 1] + list[middle]) / 2;
}

async function bookStats(root, name) {
  const dir = path.join(root, LIBRARY_DIR, name);
  const summary = await readHead(path.join(dir, "概要.md"));
  const report = await readHead(path.join(dir, "拆文报告.md"));
  const csv = await readHead(path.join(dir, "chapter_index.csv"));
  const emotion = (await readHead(path.join(dir, "剧情", "情绪模块.md"))) ?? "";
  const rhythm = (await readHead(path.join(dir, "剧情", "节奏.md"))) ?? "";
  const chars = [];
  let volumes = 0;
  if (csv) {
    const lines = csv.split(/\r?\n/u).filter((line) => line.trim() !== "");
    const header = stripBom(lines[0]).split(",").map((cell) => cell.trim().toLowerCase());
    const charIndex = header.indexOf("char_count");
    const volumeIndex = header.indexOf("volume");
    const volumeNames = new Set();
    for (const line of lines.slice(1)) {
      const cells = line.split(",");
      if (charIndex >= 0) {
        const value = Number(cells[charIndex]);
        if (value > 0) chars.push(value);
      }
      if (volumeIndex >= 0 && cells[volumeIndex]) volumeNames.add(cells[volumeIndex]);
    }
    volumes = volumeNames.size;
  }
  const payoff = report?.match(/每\s*([\d.]+)\s*章/u);
  const chapters = Number(summary?.match(/总章数\s*[:：]\s*(\d+)/u)?.[1] ?? chars.length);
  const genre = report?.match(/^\s*题材\s*[:：]\s*(.+)$/mu)?.[1]?.trim() ?? "";
  return {
    name,
    genre,
    chapters,
    volumes,
    chapterMedian: Math.round(median(chars)),
    payoffEvery: payoff ? Number(payoff[1]) : 0,
    emCount: new Set(emotion.match(/EM-\d+/gu) ?? []).size,
    rhCount: new Set(rhythm.match(/(?:RH|TR)-\d+/gu) ?? []).size
  };
}

export async function synthesize(root, slug) {
  const dir = path.join(root, BENCHMARK_DIR, slug);
  const raw = await readHead(path.join(dir, "推荐.json"));
  if (!raw) throw new UsageError(`没有找到 ${BENCHMARK_DIR}/${slug}/推荐.json，先跑 /benchmark`);
  let payload;
  try { payload = JSON.parse(raw); } catch { throw new UsageError("推荐.json 不是合法 JSON"); }
  if (payload.schemaVersion !== SCHEMA_VERSION) throw new UsageError("推荐.json schemaVersion 不匹配");
  const recommendHash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  const pick = payload.pick ?? {};
  const names = [pick.main, ...(pick.secondary ?? [])].filter((name) => typeof name === "string" && name !== "");
  if (names.length === 0) throw new UsageError("推荐.json 里没有主/副对标");
  const books = [];
  for (const name of names) books.push(await bookStats(root, name));
  const main = books[0];
  const params = {
    schemaVersion: SCHEMA_VERSION,
    source: { recommendPath: `${BENCHMARK_DIR}/${slug}/推荐.json`, recommendHash },
    tool: "baseline-synthesis",
    slug,
    main: main.name,
    secondary: books.slice(1).map((book) => book.name),
    chapterChars: main.chapterMedian || 2800,
    payoffEvery: main.payoffEvery || 6,
    payoffRange: [
      Math.min(...books.map((book) => book.payoffEvery).filter((value) => value > 0), 6),
      Math.max(...books.map((book) => book.payoffEvery).filter((value) => value > 0), 6)
    ],
    volumeChapters: main.volumes > 0 && main.chapters > 0 ? Math.round(main.chapters / main.volumes) : 40,
    books
  };
  return { payload, params };
}

function renderMarkdown(params) {
  const lines = [
    `# 结构基准：${params.slug}`,
    "",
    `> 由 baseline_synthesis.mjs 从 1 主 ${params.secondary.length} 副合成；只借结构参数，不含任何对标书内容。`,
    "",
    "## 目标参数",
    "",
    `- 章长：约 ${params.chapterChars} 字/章`,
    `- 爽点间隔：约每 ${params.payoffEvery} 章一次（参考区间 ${params.payoffRange[0]}–${params.payoffRange[1]} 章）`,
    `- 卷长：约 ${params.volumeChapters} 章/卷`,
    "",
    "## 各书参数",
    "",
    "| 书名 | 题材 | 章数 | 卷数 | 章长中位 | 爽点间隔 | EM | RH |",
    "|---|---|---|---|---|---|---|---|"
  ];
  for (const book of params.books) {
    lines.push(`| ${book.name} | ${book.genre || "未知"} | ${book.chapters} | ${book.volumes} | ${book.chapterMedian} | ${book.payoffEvery || "未知"} | ${book.emCount} | ${book.rhCount} |`);
  }
  lines.push("", "## 怎么用", "");
  lines.push("- 卷纲：按每卷约 " + params.volumeChapters + " 章排布，爽点章按每 " + params.payoffEvery + " 章标出。");
  lines.push("- 细纲：每章目标字数按 " + params.chapterChars + " 字控制。");
  lines.push("- 正文：文风参数仍以 `文风.md` 的段长/对话占比为准，本文件只管结构。");
  lines.push("");
  return lines.join("\n");
}

export function parseArgs(argv) {
  const args = { root: "", slug: "", book: "", json: false, dryRun: false, help: false };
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
      case "--slug": args.slug = value(); break;
      case "--book": args.book = value(); break;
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
    process.stdout.write("Usage:\n  node baseline_synthesis.mjs --root <工作区> --slug <新书 slug> [--json] [--dry-run]\n");
    return 0;
  }
  if (!args.root) throw new UsageError("--root 是必填参数");
  const slug = args.slug || (args.book ? path.basename(path.resolve(args.book)) : "");
  if (!slug) throw new UsageError("需要 --slug 或 --book");
  const root = path.resolve(args.root);
  const { params } = await synthesize(root, slug);
  const markdown = renderMarkdown(params);
  const dir = path.join(root, BENCHMARK_DIR, slug);
  if (!args.dryRun) {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "基准参数.json"), `${JSON.stringify(params, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "结构基准.md"), markdown, "utf8");
  }
  process.stdout.write(args.json ? `${JSON.stringify(params, null, 2)}\n` : `${markdown}\n写出：${BENCHMARK_DIR}/${slug}/结构基准.md\n`);
  return 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`baseline_synthesis 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
