#!/usr/bin/env node
/**
 * benchmark_brief: 把 benchmark 结果转成写作阶段任务包（world/volume/outline/draft）。
 *
 * 只读 `.oh-story/benchmark/{slug}/` 下的推荐/基准参数，写 `任务包-{stage}.md`。
 * 不复制对标书内容，不给剧情结论，只给「本阶段借什么、禁什么、去哪查」。
 *
 * 用法：node benchmark_brief.mjs --root <工作区> --slug <slug> --stage world|volume|outline|draft [--json] [--dry-run]
 */

import { createHash } from "node:crypto";
import { mkdir, open, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const BENCHMARK_DIR = path.join(".oh-story", "benchmark");
export const STAGES = ["world", "volume", "outline", "draft"];
const STAGE_TEXT = {
  world: {
    title: "世界观与人物阶段",
    borrow: ["主角功能位与反差模板", "力量/等级体系的层级数量与升级节奏", "势力与地缘的结构位"],
    look: ["对标书 `设定/`", "对标书 `角色/`", "`设定/题材定位.md` 的对标登记"]
  },
  volume: {
    title: "卷纲阶段",
    borrow: ["每卷章数与字数", "卷内爽点间隔与爆发点位置", "主/副线的交替节拍"],
    look: ["对标书 `剧情/节奏.md`", "`结构基准.md` 的卷长与爽点间隔", "对标书 `剧情/故事线.md`"]
  },
  outline: {
    title: "细纲阶段",
    borrow: ["每章字数与钩子位置", "冲突升级层级", "章末卡点类型轮换"],
    look: ["对标书 `剧情/节奏.md` 的 RH 行", "`结构基准.md` 的章长参数", "对标书 `快速预览.md`"]
  },
  draft: {
    title: "正文阶段",
    borrow: ["段长与断行", "对话占比与对白回合", "标点与口语密度"],
    look: ["对标书 `文风.md`", "对标书 `_style-sample.txt`", "本书 `设定/文风.md`（优先级更高）"]
  }
};

class UsageError extends Error {}

async function readHead(file) {
  let handle;
  try { handle = await open(file, "r"); } catch { return null; }
  try {
    const info = await handle.stat();
    const buffer = Buffer.alloc(Math.min(info.size, 256 * 1024));
    await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8").replace(/^\ufeff/u, "");
  } catch { return null; } finally { await handle.close(); }
}

export function renderBrief({ slug, stage, payload, params, stale = false, opportunities = null }) {
  const info = STAGE_TEXT[stage];
  const main = payload.pick?.main ?? "无";
  const secondary = payload.pick?.secondary ?? [];
  const books = payload.books ?? [];
  const describe = (name) => {
    const book = books.find((item) => item.name === name);
    return book ? `${name}（${book.genre || "题材未知"}）` : name;
  };
  const lines = [
    `# 写作任务包：${info.title}`,
    "",
    `> 由 benchmark_brief.mjs 从 ${BENCHMARK_DIR}/${slug}/推荐.json 生成；只借结构，禁抄内容。`,
    ...(stale ? ["> 注意：基准参数.json 的 source.recommendHash 与当前推荐.json 不一致，先重跑 baseline_synthesis 再按本包写作。"] : []),
    "",
    "## 对标清单",
    "",
    `- 主对标：${describe(main)}`,
    ...secondary.map((name) => `- 副对标：${describe(name)}`),
    ""
  ];
  if (opportunities !== null && opportunities.gaps.length > 0) {
    lines.push("## 选题提示（来自 机会图谱）", "");
    for (const gap of opportunities.gaps) lines.push(`- ${gap.positioning}：${gap.why}`);
    lines.push("");
  }
  if (params) {
    lines.push("## 本阶段硬约束", "");
    lines.push(`- 章长：约 ${params.chapterChars} 字`);
    lines.push(`- 卷长：约 ${params.volumeChapters} 章`);
    lines.push(`- 爽点间隔：约每 ${params.payoffEvery} 章一次（${params.payoffRange?.[0] ?? "-"}–${params.payoffRange?.[1] ?? "-"}）`);
    lines.push("");
  }
  lines.push("## 本阶段借什么", "");
  for (const item of info.borrow) lines.push(`- ${item}`);
  lines.push("", "## 去哪查", "");
  for (const item of info.look) lines.push(`- ${item}`);
  lines.push("", "## 禁用清单", "");
  lines.push("- 不得复刻专有设定、人物关系、事件链、场面、标志性台词或原句");
  lines.push("- 不得把对标书条目抄进本书 `设定/`、`大纲/`、`正文/`");
  lines.push("- 本书 `设定/文风.md` 与作者已定设定优先于任何对标");
  lines.push("", "> 本文件只给取用位置与约束，不替作者写剧情；结论由作者确认后落盘。", "");
  return lines.join("\n");
}

export function parseArgs(argv) {
  const args = { root: "", slug: "", stage: "", json: false, dryRun: false, help: false };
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
      case "--stage": args.stage = value(); break;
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
    process.stdout.write("Usage:\n  node benchmark_brief.mjs --root <工作区> --slug <slug> --stage world|volume|outline|draft [--json] [--dry-run]\n");
    return 0;
  }
  if (!args.root || !args.slug || !args.stage) throw new UsageError("--root、--slug、--stage 都是必填");
  if (!STAGES.includes(args.stage)) throw new UsageError(`--stage 只能是 ${STAGES.join(" / ")}`);
  const root = path.resolve(args.root);
  const dir = path.join(root, BENCHMARK_DIR, args.slug);
  const raw = await readHead(path.join(dir, "推荐.json"));
  if (!raw) throw new UsageError(`没有 ${BENCHMARK_DIR}/${args.slug}/推荐.json，先跑 /benchmark`);
  let payload;
  try { payload = JSON.parse(raw); } catch { throw new UsageError("推荐.json 不是合法 JSON"); }
  const paramsRaw = await readHead(path.join(dir, "基准参数.json"));
  const recommendHash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  let params = null;
  if (paramsRaw) { try { params = JSON.parse(paramsRaw); } catch { params = null; } }
  let opportunities = null;
  const opportunitiesRaw = await readHead(path.join(root, ".oh-story", "market-map", "机会图谱.json"));
  if (opportunitiesRaw !== null) {
    try {
      const payload = JSON.parse(opportunitiesRaw);
      opportunities = {
        gaps: (Array.isArray(payload.gaps) ? payload.gaps : []).filter((gap) => typeof gap?.positioning === "string" && typeof gap?.why === "string")
      };
    } catch { opportunities = null; }
  }
  const stale = params !== null
    && typeof params.source?.recommendHash === "string"
    && params.source.recommendHash !== recommendHash;
  if (stale) process.stderr.write("警告：基准参数.json 与当前推荐.json 不一致，先重跑 baseline_synthesis。\n");
  const markdown = renderBrief({ slug: args.slug, stage: args.stage, payload, params, stale, opportunities });
  const outPath = path.join(dir, `任务包-${args.stage}.md`);
  if (!args.dryRun) {
    await mkdir(dir, { recursive: true });
    await writeFile(outPath, markdown, "utf8");
  }
  const result = {
    schemaVersion: SCHEMA_VERSION,
    tool: "benchmark-brief",
    slug: args.slug,
    stage: args.stage,
    stale,
    main: payload.pick?.main ?? null,
    secondary: payload.pick?.secondary ?? [],
    output: path.relative(root, outPath).split(path.sep).join("/"),
    written: !args.dryRun
  };
  process.stdout.write(args.json ? `${JSON.stringify(result, null, 2)}\n` : `${markdown}\n写出：${result.output}\n`);
  return 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n`); return 1; }
    process.stderr.write(`benchmark_brief 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
