#!/usr/bin/env node
/**
 * analysis_run: 补拆编排——把排期转成可执行的批次命令，或调用真实拆文脚本 plan 出下一批。
 *
 * 说明：本脚本只做编排，不生成章节摘要（那一步由 /story-long-analyze 的模型阶段完成）。
 *
 * 用法：
 *   node analysis_run.mjs plan --root <工作区> [--json] [--dry-run]
 *   node analysis_run.mjs execute --root <工作区> --runner <manage_analysis_run.js 路径> [--json]
 */

import { spawnSync } from "node:child_process";
import { mkdir, open, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const SCHEMA_VERSION = 1;
export const LIBRARY_DIR = "拆文库";
export const PLAN_DIR = path.join(".oh-story", "analysis-plan");
export const TASK_DIR = path.join(PLAN_DIR, "任务包");
export const LEDGER_FILE = path.join(PLAN_DIR, "执行记录.json");
const MAX_READ = 200 * 1024;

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

function parseArgs(argv) {
  const args = { command: argv[2] ?? "plan", root: "", runner: "", json: false, dryRun: false, help: false };
  if (args.command.startsWith("-")) {
    args.command = "plan";
  }
  const rest = argv.slice(args.command === argv[2] ? 3 : 2);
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
      case "--runner": args.runner = value(); break;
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
    "  node analysis_run.mjs plan --root <工作区> [--json] [--dry-run]",
    "  node analysis_run.mjs execute --root <工作区> --runner <manage_analysis_run.js> [--json]",
    ""
  ].join("\n");
}

async function loadSchedule(root) {
  const raw = await readText(path.join(root, PLAN_DIR, "排期.json"));
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch {
      throw new UsageError(`${PLAN_DIR}/排期.json 不是合法 JSON，先重跑 analysis_plan`);
    }
  }
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "analysis_plan.mjs");
  const result = spawnSync(process.execPath, [script, "--root", root, "--json", "--dry-run"], { encoding: "utf8", timeout: 120000 });
  if (result.status !== 0) throw new UsageError(`先跑 analysis_plan 失败：${result.stderr.trim()}`);
  return JSON.parse(result.stdout);
}

export function buildCommands(schedule, runner) {
  const lines = ["# 补拆批次命令", ""];
  for (const book of schedule.books.filter((item) => item.missingStages.length > 0)) {
    lines.push(`## ${book.name}`);
    lines.push("");
    lines.push(`- 缺口：${book.missingStages.join("、")}`);
    lines.push(`- 预计：${book.batches} 批 / ${book.estimatedTokens} token`);
    lines.push("");
    lines.push("```bash");
    lines.push(`node "${runner}" plan --root "${LIBRARY_DIR}/${book.name}" --intent continue`);
    lines.push("```");
    lines.push("");
  }
  if (lines.length === 2) lines.push("所有书都已拆完，没有需要补拆的批次。", "");
  return lines.join("\n");
}

function taskPackagePath(book) {
  return path.join(TASK_DIR, `${book.name}.md`);
}

/** 每本书的补拆任务包：模型照它执行，脚本只负责把验收口径写死。 */
export function buildTaskPackage(schedule, book) {
  return [
    `# 补拆任务包：${book.name}`,
    "",
    `- 缺口阶段：${book.missingStages.join("、")}`,
    `- 章节数：${book.chapters}`,
    `- 预计：${book.batches} 批 / ${book.estimatedTokens} token / ${book.estimatedMinutes} 分钟`,
    "",
    "## 执行步骤",
    "",
    `1. 对 \`拆文库/${book.name}\` 跑 \`/story-long-analyze\`，只补 ${book.missingStages.join("、")}，不要重拆已完成阶段。`,
    "2. 每批最多 30 章；每完成一个 stage，更新书内 `_progress.md` 的阶段状态与产物列。",
    "3. 每个阶段的产物先过 story-long-analyze 自带的 `validate_long_output.js` 校验；校验失败先修，不进入下一阶段。",
    "4. 全部补完后重跑 `node analysis_run.mjs plan --root {工作区}`，确认该书的缺口为 0。",
    "",
    "## 验收",
    "",
    "- `_progress.md` 的缺口阶段全部为 `completed`；",
    "- `章节/` 摘要覆盖全部章节；",
    "- `拆文报告.md` 与 `文风.md` 与新增阶段产物一致，没有残留占位词；",
    "- `analysis_plan` 重跑后 `missingStages` 为空。",
    ""
  ].join("\n");
}

async function writeTaskPackages(root, schedule) {
  const written = [];
  for (const book of schedule.books.filter((item) => item.missingStages.length > 0)) {
    const file = path.join(root, taskPackagePath(book));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, buildTaskPackage(schedule, book), "utf8");
    written.push({ name: book.name, path: path.relative(root, file).split(path.sep).join("/") });
  }
  return written;
}

async function appendLedger(root, entries) {
  const file = path.join(root, LEDGER_FILE);
  let previous = [];
  const raw = await readText(file);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) previous = parsed;
    } catch { previous = []; }
  }
  const next = [...previous, ...entries].slice(-100);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

export async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) { process.stdout.write(usage()); return 0; }
  if (!args.root) throw new UsageError("--root 是必填参数");
  if (args.command !== "plan" && args.command !== "execute") throw new UsageError(`未知子命令：${args.command}`);
  const root = path.resolve(args.root);
  try {
    await readdir(path.join(root, LIBRARY_DIR));
  } catch {
    throw new UsageError(`没有找到 ${LIBRARY_DIR}/：${root}`);
  }
  const schedule = await loadSchedule(root);
  const runner = args.runner || "manage_analysis_run.js";
  const markdown = buildCommands(schedule, runner);

  if (args.command === "plan") {
    const packages = args.dryRun ? [] : await writeTaskPackages(root, schedule);
    if (!args.dryRun) {
      await mkdir(path.join(root, PLAN_DIR), { recursive: true });
      await writeFile(path.join(root, PLAN_DIR, "批次命令.md"), markdown, "utf8");
    }
    process.stdout.write(args.json
      ? `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, tool: "analysis-run", root, books: schedule.books.filter((book) => book.missingStages.length > 0).map((book) => ({ name: book.name, missingStages: book.missingStages, batches: book.batches, taskPackage: taskPackagePath(book).split(path.sep).join("/") })), packages }, null, 2)}\n`
      : `${markdown}\n写出：${PLAN_DIR}/批次命令.md${packages.length > 0 ? `、${String(packages.length)} 份任务包（${TASK_DIR}/）` : ""}\n`);
    return 0;
  }

  if (!args.runner) throw new UsageError("execute 需要 --runner 指向 manage_analysis_run.js");
  const packages = await writeTaskPackages(root, schedule);
  const results = [];
  for (const book of schedule.books.filter((item) => item.missingStages.length > 0)) {
    const bookDir = path.join(root, LIBRARY_DIR, book.name);
    const spawned = spawnSync(process.execPath, [path.resolve(args.runner), "plan", "--root", bookDir, "--intent", "continue"], { encoding: "utf8", timeout: 120000 });
    let parsed = null;
    try { parsed = JSON.parse(spawned.stdout); } catch { parsed = null; }
    results.push({
      name: book.name,
      status: spawned.status,
      plan: parsed,
      stderr: spawned.status === 0 ? undefined : spawned.stderr.trim(),
      taskPackage: taskPackagePath(book).split(path.sep).join("/")
    });
  }
  await appendLedger(root, results.map((result) => ({ at: new Date().toISOString(), ...result })));
  const payload = { schemaVersion: SCHEMA_VERSION, tool: "analysis-run", root, packages, results };
  process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : [
    "# 补拆执行结果",
    "",
    ...results.map((item) => `- ${item.name}：${item.status === 0 ? "已排出下一批" : `失败（${item.stderr ?? "未知错误"}）`}`),
    ""
  ].join("\n"));
  return results.some((item) => item.status !== 0) ? 2 : 0;
}

async function main() {
  try { return await run(process.argv); } catch (error) {
    if (error instanceof UsageError) { process.stderr.write(`${error.message}\n\n${usage()}`); return 1; }
    process.stderr.write(`analysis_run 失败：${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => { process.exitCode = code; });
}

export { main };
