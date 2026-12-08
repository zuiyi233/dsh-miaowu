/* global process */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BLUEPRINT = path.join(ROOT, "packages/knowledge/dsh-miaowu/skills/writing-ops/scripts/blueprint_batch.mjs");
const STYLE = path.join(ROOT, "packages/knowledge/dsh-miaowu/skills/writing-ops/scripts/style_calibrate.mjs");
const BASELINE = path.join(ROOT, "packages/knowledge/dsh-miaowu/skills/benchmark/scripts/baseline_synthesis.mjs");
const BRIEF = path.join(ROOT, "packages/knowledge/dsh-miaowu/skills/benchmark/scripts/benchmark_brief.mjs");

function run(script, args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 120000 });
}

async function workspace(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "writing-ops-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "拆文库"), { recursive: true });
  await mkdir(path.join(root, ".oh-story", "benchmark", "新书"), { recursive: true });
  await mkdir(path.join(root, "新书", "设定"), { recursive: true });
  return root;
}

async function makeBook(root, name, { chapters = 12, charCount = 3000, payoff = 3 } = {}) {
  const dir = path.join(root, "拆文库", name);
  await mkdir(dir, { recursive: true });
  const rows = ["chapter,volume,char_count,status"];
  for (let index = 1; index <= chapters; index += 1) rows.push(`${index},卷1,${charCount},ok`);
  await writeFile(path.join(dir, "chapter_index.csv"), rows.join("\n") + "\n", "utf8");
  await writeFile(path.join(dir, "概要.md"), `# 概要：${name}\n\n总章数：${chapters}\n总字数：4万\n题材：都市异能\n`, "utf8");
  await writeFile(path.join(dir, "拆文报告.md"), `# 拆文报告：${name}\n\n## 基本信息\n\n题材：都市异能\n\n### 爽点密度\n\n约每 ${payoff} 章一次。\n`, "utf8");
}

async function writeRecommended(root, main, secondary) {
  const books = [main, ...secondary].map((name) => ({ name, status: "eligible", genre: "都市异能", scores: { total: 80 }, gates: [] }));
  await writeFile(path.join(root, ".oh-story", "benchmark", "新书", "推荐.json"), JSON.stringify({
    schemaVersion: 1,
    tool: "benchmark-recommend",
    profile: { preset: "balanced" },
    books,
    pick: { main, secondary, warnings: [] }
  }, null, 2), "utf8");
}

test("baseline_synthesis writes 基准参数 from the real recommendation", async (t) => {
  const root = await workspace(t);
  await makeBook(root, "主书", { charCount: 3000, payoff: 3 });
  await makeBook(root, "副书", { charCount: 2600, payoff: 6 });
  await writeRecommended(root, "主书", ["副书"]);
  const result = run(BASELINE, ["--root", root, "--slug", "新书", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const params = JSON.parse(await readFile(path.join(root, ".oh-story", "benchmark", "新书", "基准参数.json"), "utf8"));
  assert.equal(params.chapterChars, 3000);
  assert.equal(params.payoffEvery, 3);
  assert.deepEqual(params.payoffRange, [3, 6]);
  assert.equal(params.main, "主书");
  assert.match(params.source.recommendHash, /^[0-9a-f]{16}$/u);
  assert.match(await readFile(path.join(root, ".oh-story", "benchmark", "新书", "结构基准.md"), "utf8"), /章长：约 3000/u);
});

test("benchmark_brief emits stage-specific packages with constraints", async (t) => {
  const root = await workspace(t);
  await makeBook(root, "主书", {});
  await writeRecommended(root, "主书", []);
  run(BASELINE, ["--root", root, "--slug", "新书"]);
  const result = run(BRIEF, ["--root", root, "--slug", "新书", "--stage", "draft", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.main, "主书");
  const text = await readFile(path.join(root, ".oh-story", "benchmark", "新书", "任务包-draft.md"), "utf8");
  assert.match(text, /正文阶段/u);
  assert.match(text, /章长：约 3000 字/u);
  assert.match(text, /禁用清单/u);
  assert.equal(payload.stale, false);

  await writeFile(path.join(root, ".oh-story", "benchmark", "新书", "推荐.json"), JSON.stringify({
    schemaVersion: 1, books: [], pick: { main: "主书", secondary: [], warnings: ["改过"] }
  }), "utf8");
  const stale = run(BRIEF, ["--root", root, "--slug", "新书", "--stage", "draft", "--json"]);
  assert.equal(stale.status, 0, stale.stderr);
  assert.equal(JSON.parse(stale.stdout).stale, true);
  assert.match(stale.stderr, /先重跑 baseline_synthesis/u);
  assert.match(await readFile(path.join(root, ".oh-story", "benchmark", "新书", "任务包-draft.md"), "utf8"), /recommendHash 与当前推荐/u);
});

test("blueprint_batch writes seven-field drafts for the requested range", async (t) => {
  const root = await workspace(t);
  await makeBook(root, "主书", {});
  await writeRecommended(root, "主书", []);
  run(BASELINE, ["--root", root, "--slug", "新书"]);
  const bookDir = path.join(root, "新书");
  const result = run(BLUEPRINT, ["--root", root, "--book", bookDir, "--chapters", "5-7", "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.chapters, 3);
  const text = await readFile(path.join(bookDir, "大纲", "蓝图草案-第5-7章.md"), "utf8");
  for (const chapter of [5, 6, 7]) assert.match(text, new RegExp(`## 第${chapter}章`, "u"));
  assert.match(text, /核心事件：\[待填\]/u);
  assert.match(text, /章首钩子/u);
});

test("blueprint_batch rejects a malformed range", async (t) => {
  const root = await workspace(t);
  const result = run(BLUEPRINT, ["--root", root, "--book", root, "--chapters", "7-5"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /范围不合法|--chapters/u);
});

test("style_calibrate compares a chapter with the profile", async (t) => {
  const root = await workspace(t);
  const chapter = path.join(root, "第1章.md");
  const paragraph = "这是一段很长的正文用来测试段落长度是否超过对标文风给出的标准值我们继续把这句话写长一点再长一点直到超过阈值为止。";
  await writeFile(chapter, `${paragraph}\n\n${paragraph}\n\n“短对话。”\n`, "utf8");
  const profile = path.join(root, "文风.md");
  await writeFile(profile, "# 文风\n\n- 文风可用：是\n- 段落与断行：段长中位/90分位 30/60 字\n- 对话与视角：对话占比 30%｜单句对白均长 12 字\n", "utf8");
  const result = run(STYLE, ["--file", chapter, "--profile", profile, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.metrics.paragraphMedian > 30);
  assert.ok(payload.suggestions.some((item) => item.level === "warn" && item.text.includes("段长中位")));
  assert.ok(payload.suggestions.some((item) => item.text.includes("对话占比")));
});

test("style_calibrate fails readably on a missing chapter", async (t) => {
  const root = await workspace(t);
  const result = run(STYLE, ["--file", path.join(root, "不存在.md")]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /读不到章节/u);
  assert.equal(existsSync(path.join(root, "不存在.md")), false);
});

const CHECK = path.join(ROOT, "packages/knowledge/dsh-miaowu/skills/writing-ops/scripts/blueprint_check.mjs");
const RHYTHM = path.join(ROOT, "packages/knowledge/dsh-miaowu/skills/writing-ops/scripts/rhythm_check.mjs");

test("blueprint_check flags placeholder fields and passes a filled blueprint", async (t) => {
  const root = await workspace(t);
  await makeBook(root, "主书", {});
  await writeRecommended(root, "主书", []);
  run(BASELINE, ["--root", root, "--slug", "新书"]);
  const bookDir = path.join(root, "新书");
  run(BLUEPRINT, ["--root", root, "--book", bookDir, "--chapters", "1-2"]);
  const draft = run(CHECK, ["--book", bookDir, "--file", path.join(bookDir, "大纲", "蓝图草案-第1-2章.md"), "--params", path.join(root, ".oh-story", "benchmark", "新书", "基准参数.json"), "--json"]);
  assert.equal(draft.status, 2);
  const payload = JSON.parse(draft.stdout);
  assert.equal(payload.ok, false);
  assert.ok(payload.chapters.some((chapter) => chapter.gaps.some((gap) => gap.includes("核心事件"))));

  const filled = [
    "# 蓝图草案：第1-2章",
    "",
    "## 第1章 开局",
    "- 核心事件：主角被系统砸中",
    "- 字数目标：3000 字",
    "- 属于哪段剧情：开篇",
    "- 目标情绪：好奇带爽",
    "- 主角目标/关键选择：接受系统",
    "- 章首钩子：天降系统",
    "- 爽点：第一次吞噬",
    "",
    "## 第2章 验证",
    "- 核心事件：用三件道具验证能力",
    "- 字数目标：3000 字",
    "- 属于哪段剧情：开篇",
    "- 目标情绪：好奇",
    "- 主角目标/关键选择：做对照实验",
    "- 章首钩子：F 级太弱",
    "- 爽点：能力边界确认",
    ""
  ].join("\n");
  const filledPath = path.join(root, "filled.md");
  await writeFile(filledPath, filled, "utf8");
  const pass = run(CHECK, ["--book", bookDir, "--file", filledPath, "--params", path.join(root, ".oh-story", "benchmark", "新书", "基准参数.json"), "--json"]);
  assert.equal(pass.status, 0, pass.stdout);
  assert.equal(JSON.parse(pass.stdout).ok, true);
});

test("rhythm_check warns on short chapters and passes matching lengths", async (t) => {
  const root = await workspace(t);
  const bookDir = path.join(root, "新书");
  await mkdir(path.join(bookDir, "正文"), { recursive: true });
  const profile = path.join(root, "params.json");
  await writeFile(profile, JSON.stringify({ chapterChars: 3000, volumeChapters: 40 }), "utf8");
  await writeFile(path.join(bookDir, "正文", "第1章.md"), "字".repeat(3000), "utf8");
  await writeFile(path.join(bookDir, "正文", "第2章.md"), "字".repeat(500), "utf8");
  const bad = run(RHYTHM, ["--book", bookDir, "--params", profile, "--json"]);
  assert.equal(bad.status, 2);
  const payload = JSON.parse(bad.stdout);
  assert.ok(payload.warnings.some((warning) => warning.includes("偏短")));
  await writeFile(path.join(bookDir, "正文", "第2章.md"), "字".repeat(3000), "utf8");
  const good = run(RHYTHM, ["--book", bookDir, "--params", profile, "--json"]);
  assert.equal(good.status, 0, good.stdout);
  assert.equal(JSON.parse(good.stdout).warnings.length, 0);
});
