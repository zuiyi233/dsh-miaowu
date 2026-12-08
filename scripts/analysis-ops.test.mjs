/* global process, URL */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PLAN = fileURLToPath(new URL("../packages/knowledge/dsh-miaowu/skills/analysis-ops/scripts/analysis_plan.mjs", import.meta.url));
const QUALITY = fileURLToPath(new URL("../packages/knowledge/dsh-miaowu/skills/analysis-ops/scripts/analysis_quality.mjs", import.meta.url));
const EVAL = fileURLToPath(new URL("../packages/knowledge/dsh-miaowu/skills/analysis-ops/scripts/analysis_eval.mjs", import.meta.url));
const MAP = fileURLToPath(new URL("../packages/knowledge/dsh-miaowu/skills/analysis-ops/scripts/market_map.mjs", import.meta.url));
const TOPIC = fileURLToPath(new URL("../packages/knowledge/dsh-miaowu/skills/analysis-ops/scripts/topic_opportunities.mjs", import.meta.url));

function run(script, args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 120000 });
}

async function workspace(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "analysis-ops-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "拆文库"), { recursive: true });
  return root;
}

async function book(root, name, options = {}) {
  const {
    chapters = 12, wordsWan = 4.1, genre = "都市异能", stages = 6,
    summaries = chapters, em = 3, rh = 3, reportSections = 7,
    styleUsable = true, characters = 3, settings = 2, payoff = 3,
    plotTypes = ["主线"]
  } = options;
  const dir = path.join(root, "拆文库", name);
  const write = async (relative, content) => {
    const target = path.join(dir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  };
  const rows = ["chapter,volume,char_count,status"];
  for (let index = 1; index <= chapters; index += 1) rows.push(`${index},卷1,3000,ok`);
  await write("chapter_index.csv", rows.join("\n") + "\n");
  await write("概要.md", `# 概要：${name}\n\n总章数：${chapters}\n总字数：${wordsWan}万\n题材：${genre}\n\n| 卷/段 | 章节范围 | 字数 |\n|---|---|---|\n| 卷1 | 第1-${chapters}章 | ${wordsWan}万 |\n`);
  const stageRows = [];
  for (let stage = 1; stage <= stages; stage += 1) stageRows.push(`| stage${stage} | completed | 产物 |`);
  await write("_progress.md", `# 进度\n\n<!-- story-long-analyze:runtime-state:start -->\n- 最终状态：completed\n\n| 阶段 | 状态 | 产物 |\n|---|---|---|\n${stageRows.join("\n")}\n<!-- story-long-analyze:runtime-state:end -->\n`);
  for (let index = 1; index <= summaries; index += 1) {
    await write(path.join("章节", `第${index}章_摘要.md`), `## 第${index}章 测试\n\n**概要**：测试。\n**证据**：原文/原文.txt:L${index} 定位词\n`);
  }
  const emo = [];
  for (let index = 1; index <= em; index += 1) emo.push(`### EM-${String(index).padStart(3, "0")} 模块${index}\n\n- 读者想看什么：测试\n`);
  await write(path.join("剧情", "情绪模块.md"), `# 情绪模块\n\n${emo.join("\n")}`);
  const rhythmRows = [];
  for (let index = 1; index <= rh; index += 1) rhythmRows.push(`| RH-${String(index).padStart(3, "0")} | 第1-3章 | 铺垫 | 释放 | 反应 | 衔接 | 对比 |`);
  await write(path.join("剧情", "节奏.md"), `# 节奏\n\n| 编号 | 章节 | 铺垫 | 释放 | 反应 | 衔接 | 对比 |\n|---|---|---|---|---|---|---|\n${rhythmRows.join("\n")}\n`);
  const sections = ["## 基本信息\n\n书名：" + name, "## 核心发现", "## 读者在追什么", "## 伏笔与冲突", "## 写法技巧", "## 文风一句话", "## 不建议模仿"].slice(0, reportSections);
  await write("拆文报告.md", `# 拆文报告：${name}\n\n${sections.join("\n\n")}\n\n### 爽点密度\n\n约每 ${payoff} 章一次。\n\n## 基本信息\n\n题材：${genre}\n`);
  await write("文风.md", `# 文风\n\n- 文风可用：${styleUsable ? "是" : "否"}\n\n## 竖屏网感量化指标\n- 段落与断行：段长中位 40 字\n- 对话与视角：对话占比 22%\n- 情绪标点：单句均长 15 字\n- 章名风格基线：章名中位 5 字\n`);
  for (let index = 1; index <= characters; index += 1) await write(path.join("角色", `角色${index}.md`), `# 角色${index}\n`);
  for (let index = 1; index <= settings; index += 1) await write(path.join("设定", `设定${index}.md`), `# 设定${index}\n`);
  await write(path.join("剧情", "单元1.md"), "| 项目 | 内容 |\n|---|---|\n| 标题 / 类型 | 测试｜" + (plotTypes[0] ?? "打脸") + " |\n");
}

test("analysis_plan lists missing stages and writes the schedule", async (t) => {
  const root = await workspace(t);
  await book(root, "完整书", {});
  await book(root, "半成品", { stages: 0, summaries: 0, reportSections: 0 });
  const result = run(PLAN, ["--root", root]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(await readFile(path.join(root, ".oh-story", "analysis-plan", "排期.json"), "utf8"));
  const half = payload.books.find((item) => item.name === "半成品");
  assert.deepEqual(half.missingStages, ["stage1", "stage2", "stage3", "stage4", "stage5", "stage6"]);
  const full = payload.books.find((item) => item.name === "完整书");
  assert.deepEqual(full.missingStages, []);
  assert.ok(payload.totals.estimatedTokens > 0);
  assert.match(await readFile(path.join(root, ".oh-story", "analysis-plan", "排期.md"), "utf8"), /建议顺序/u);
});

test("analysis_plan --dry-run writes nothing", async (t) => {
  const root = await workspace(t);
  await book(root, "书一", {});
  const result = run(PLAN, ["--root", root, "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(path.join(root, ".oh-story", "analysis-plan")), false);
});

test("analysis_quality separates usable from incomplete books", async (t) => {
  const root = await workspace(t);
  await book(root, "完整书", {});
  await book(root, "半成品", { stages: 1, summaries: 1, em: 0, rh: 0, reportSections: 2, styleUsable: false, characters: 0, settings: 0 });
  const result = run(QUALITY, ["--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  const full = payload.books.find((item) => item.name === "完整书");
  const half = payload.books.find((item) => item.name === "半成品");
  assert.ok(full.score >= 60, String(full.score));
  assert.equal(full.usableAsMain, true);
  assert.equal(half.usableAsBenchmark, false);
  assert.equal(half.usableAsMain, false);
});

test("analysis_quality merges the model quality evaluation and marks its source", async (t) => {
  const root = await workspace(t);
  await book(root, "完整书", {});
  await book(root, "空壳书", {});
  await mkdir(path.join(root, ".oh-story", "analysis-quality"), { recursive: true });
  await writeFile(path.join(root, ".oh-story", "analysis-quality", "完整书.json"), JSON.stringify({
    schemaVersion: 1, informationDensity: 90, transferability: 85, credibility: 80, rationale: "摘要细节可执行", confidence: "high"
  }), "utf8");
  await writeFile(path.join(root, ".oh-story", "analysis-quality", "空壳书.json"), JSON.stringify({
    schemaVersion: 1, informationDensity: 10, transferability: 10, credibility: 10, rationale: "摘要只有占位词", confidence: "low"
  }), "utf8");
  const result = run(QUALITY, ["--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  const full = payload.books.find((item) => item.name === "完整书");
  const shell = payload.books.find((item) => item.name === "空壳书");
  assert.equal(full.scoreSource, "model");
  assert.equal(full.modelScore, 86);
  assert.equal(full.score, Math.round(full.structureScore * 0.6 + 86 * 0.4));
  assert.equal(shell.scoreSource, "model");
  assert.equal(shell.usableAsBenchmark, false);
  assert.ok(shell.score < shell.structureScore);
  const markdown = run(QUALITY, ["--root", root]);
  assert.match(markdown.stdout, /模型\+结构/u);
});

test("analysis_eval writes deterministic metrics and compares a baseline", async (t) => {
  const root = await workspace(t);
  await book(root, "完整书", { chapters: 3, summaries: 3, em: 1, rh: 1 });
  const first = run(EVAL, ["--root", root, "--json"]);
  assert.equal(first.status, 0, first.stderr);
  const payload = JSON.parse(first.stdout);
  const evaluated = payload.books[0];
  assert.equal(evaluated.metrics.coverage.summaries, 3);
  assert.equal(evaluated.metrics.credibility.ratio, 1);
  assert.ok(evaluated.metrics.evidenceDensity > 0);
  assert.equal(evaluated.hash.length, 16);
  const saved = JSON.parse(await readFile(path.join(root, ".oh-story", "analysis-quality", "eval.json"), "utf8"));
  assert.equal(saved.tool, "analysis-eval");
  const second = run(EVAL, ["--root", root, "--baseline", path.join(root, ".oh-story", "analysis-quality", "eval.json"), "--json"]);
  assert.equal(second.status, 0, second.stderr);
  const compared = JSON.parse(second.stdout);
  assert.equal(compared.deltas.books["完整书"].status, "same");
  assert.equal(compared.deltas.books["完整书"].score, 0);
  assert.match(await readFile(path.join(root, ".oh-story", "analysis-quality", "eval.md"), "utf8"), /拆书质量评估/u);
  const answersPath = path.join(root, "answers.json");
  await writeFile(answersPath, JSON.stringify({ books: [{ name: "完整书", score: 80, notes: "人工抽样：摘要可用" }] }), "utf8");
  const calibrated = run(EVAL, ["--root", root, "--answers", answersPath, "--json"]);
  assert.equal(calibrated.status, 0, calibrated.stderr);
  const withHuman = JSON.parse(calibrated.stdout);
  assert.equal(withHuman.calibration[0].humanScore, 80);
  assert.equal(typeof withHuman.calibration[0].diverged, "boolean");
  assert.match(await readFile(path.join(root, ".oh-story", "analysis-quality", "eval.md"), "utf8"), /人工校准/u);
});

test("market_map aggregates genre, scale and payoff", async (t) => {
  const root = await workspace(t);
  await book(root, "都市书", { genre: "都市异能", payoff: 3, em: 4, rh: 5 });
  await book(root, "仙侠书", { genre: "古典仙侠", payoff: 8 });
  const result = run(MAP, ["--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  const city = payload.books.find((item) => item.name === "都市书");
  assert.equal(city.genre, "都市异能");
  assert.equal(city.payoffEvery, 3);
  assert.equal(city.emCount, 4);
  assert.equal(city.rhCount, 5);
  assert.ok(city.plotTypes.includes("主线"));
});

test("scripts exit 1 with a readable error when the library is missing", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "analysis-ops-empty-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = run(QUALITY, ["--root", root]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /拆文库/u);
});

const RUN = fileURLToPath(new URL("../packages/knowledge/dsh-miaowu/skills/analysis-ops/scripts/analysis_run.mjs", import.meta.url));

test("analysis_run plan writes batch commands for incomplete books", async (t) => {
  const root = await workspace(t);
  await book(root, "完整书", {});
  await book(root, "半成品", { stages: 0, summaries: 0, reportSections: 0 });
  run(PLAN, ["--root", root]);
  const result = run(RUN, ["plan", "--root", root]);
  assert.equal(result.status, 0, result.stderr);
  const text = await readFile(path.join(root, ".oh-story", "analysis-plan", "批次命令.md"), "utf8");
  assert.match(text, /半成品/u);
  assert.match(text, /"manage_analysis_run\.js" plan --root "拆文库\/半成品"/u);
  assert.doesNotMatch(text, /完整书/u);
  const taskPackage = await readFile(path.join(root, ".oh-story", "analysis-plan", "任务包", "半成品.md"), "utf8");
  assert.match(taskPackage, /缺口阶段/u);
  assert.match(taskPackage, /validate_long_output\.js/u);
  assert.match(taskPackage, /missingStages` 为空/u);
});

test("analysis_run execute calls the real runner contract", async (t) => {
  const root = await workspace(t);
  await book(root, "半成品", { stages: 0, summaries: 0, reportSections: 0 });
  run(PLAN, ["--root", root]);
  const fakeRunner = path.join(root, "fake-runner.mjs");
  await writeFile(fakeRunner, "process.stdout.write(JSON.stringify({ remaining_batches: 2 }));\n", "utf8");
  const result = run(RUN, ["execute", "--root", root, "--runner", fakeRunner, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.results[0].plan.remaining_batches, 2);
  assert.equal(payload.results[0].taskPackage, ".oh-story/analysis-plan/任务包/半成品.md");
  assert.equal(payload.packages.length, 1);
  const ledger = JSON.parse(await readFile(path.join(root, ".oh-story", "analysis-plan", "执行记录.json"), "utf8"));
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].name, "半成品");
  assert.equal(ledger[0].status, 0);
});

test("topic_opportunities merges model gap judgments with quality and semantic data", async (t) => {
  const root = await workspace(t);
  await book(root, "都市书", { genre: "都市异能" });
  const marketDir = path.join(root, ".oh-story", "market-map");
  await mkdir(marketDir, { recursive: true });
  await writeFile(path.join(marketDir, "图谱.json"), JSON.stringify({
    schemaVersion: 1,
    books: [{ name: "都市书", genre: "都市异能", chapters: 12, payoffEvery: 3 }]
  }), "utf8");
  const qualityDir = path.join(root, ".oh-story", "analysis-quality");
  await mkdir(qualityDir, { recursive: true });
  await writeFile(path.join(qualityDir, "质量分.json"), JSON.stringify({
    schemaVersion: 1, books: [{ name: "都市书", score: 92, scoreSource: "model" }]
  }), "utf8");
  const benchmarkDir = path.join(root, ".oh-story", "benchmark", "新书");
  await mkdir(benchmarkDir, { recursive: true });
  await writeFile(path.join(benchmarkDir, "语义评估.json"), JSON.stringify({
    schemaVersion: 1, books: { "都市书": { genre: 88, rationale: "同题材" } }
  }), "utf8");
  await writeFile(path.join(marketDir, "机会评估.json"), JSON.stringify({
    schemaVersion: 1,
    gaps: [{ positioning: "都市异能 + 规则怪谈", why: "样本都偏系统流，缺规则谜题", evidence: ["都市书"], confidence: "high" }],
    saturation: [{ genre: "都市异能", note: "样本同质" }]
  }), "utf8");
  const result = run(TOPIC, ["--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.books[0].qualityScore, 92);
  assert.equal(payload.books[0].semanticGenre, 88);
  assert.deepEqual(payload.gaps.map((gap) => gap.positioning), ["都市异能 + 规则怪谈"]);
  assert.equal(payload.saturation[0].genre, "都市异能");
  const markdown = await readFile(path.join(marketDir, "机会图谱.md"), "utf8");
  assert.match(markdown, /都市异能 \+ 规则怪谈/u);
});

test("topic_opportunities warns when the model assessment is missing", async (t) => {
  const root = await workspace(t);
  const result = run(TOPIC, ["--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.deepEqual(payload.gaps, []);
  assert.ok(payload.warnings.some((warning) => warning.includes("机会评估.json")));
});
