/* global process, URL */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("../packages/knowledge/dsh-miaowu/skills/benchmark/scripts/benchmark_recommend.mjs", import.meta.url));

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: "utf8",
    timeout: 120000,
    cwd: options.cwd
  });
}

function runJson(args) {
  const result = runCli(args);
  let payload;
  try {
    payload = JSON.parse(result.stdout);
  } catch {
    payload = null;
  }
  return { result, payload };
}

async function makeWorkspace(t, name = "benchmark-workspace-") {
  const root = await mkdtemp(path.join(os.tmpdir(), name));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "拆文库"), { recursive: true });
  return root;
}

async function writeBook(root, name, options = {}) {
  const {
    chapters = 120,
    genre = "都市异能（系统流）/ 都市后宫",
    platform = "番茄",
    completedStages = 6,
    volumeCount = 6,
    emIds = 3,
    rhythmIds = 3,
    plotTypes = ["打脸"],
    characterCount = 8,
    settingCount = 6,
    summaryCount = chapters,
    entityCount = 20,
    payoffEvery = 8,
    charAvg = 2800,
    withReport = true,
    withSummary = true,
    withStyle = true,
    styleUsable = true,
    styleFull = false,
    sidecarSchema = 1,
    bom = true,
    crlf = false
  } = options;
  const dir = path.join(root, "拆文库", name);
  const eol = crlf ? "\r\n" : "\n";
  const write = async (relative, content) => {
    const target = path.join(dir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  };

  const wordsWan = ((chapters * charAvg) / 10000).toFixed(1);
  if (withSummary) {
    const rows = [];
    for (let volume = 1; volume <= volumeCount; volume += 1) {
      const start = Math.floor(((volume - 1) * chapters) / volumeCount) + 1;
      const end = Math.floor((volume * chapters) / volumeCount);
      rows.push(`| 卷${volume} | 第${start}-${end}章 | ${(((end - start + 1) * charAvg) / 10000).toFixed(1)}万 |`);
    }
    await write("概要.md", [
      `# 概要：${name}`,
      "",
      `总章数：${chapters}`,
      `总字数：${wordsWan}万`,
      `题材：${genre}`,
      "",
      "| 卷/段 | 章节范围 | 字数 |",
      "|---|---|---|",
      ...rows,
      ""
    ].join(eol));
  }

  const csv = ["chapter,source_chapter,volume,title,start_line,end_line,char_count,source_locator,status"];
  for (let index = 1; index <= chapters; index += 1) {
    const volume = `卷${Math.min(volumeCount, Math.ceil((index * volumeCount) / chapters))}`;
    csv.push(`${index},${index},${volume},第${index}章,${index},${index},${charAvg},原文/原文.txt:L${index},ok`);
  }
  await write("chapter_index.csv", `${bom ? "\ufeff" : ""}${csv.join(eol)}${eol}`);

  const stageRows = [];
  for (let stage = 1; stage <= completedStages; stage += 1) stageRows.push(`| stage${stage} | completed | 产物${stage} |`);
  await write("_progress.md", [
    "# 深度拆解进度",
    "- schema_version: 2",
    "",
    "<!-- story-long-analyze:runtime-state:start -->",
    "## 长篇拆文运行状态",
    "",
    "- 最终状态：pending",
    "",
    "### 阶段状态",
    "| 阶段 | 状态 | 产物 |",
    "|---|---|---|",
    ...stageRows,
    "<!-- story-long-analyze:runtime-state:end -->",
    ""
  ].join(eol));

  if (withReport) {
    await write("拆文报告.md", [
      `# 拆文报告：${name}`,
      "",
      "## 基本信息",
      "",
      `书名：${name}`,
      `题材：${genre}`,
      `总章数：${chapters}`,
      `总字数：${wordsWan} 万`,
      `目标平台：${platform}`,
      "",
      "### 爽点密度",
      "",
      `约每 ${payoffEvery} 章一次明显爽点（偏高）。`,
      ""
    ].join(eol));
  }

  if (withStyle) {
    const lines = [`# ${name} 文风`, "", "## 生成记录", "", `- 文风可用：${styleUsable ? "是" : "否"}`, ""];
    if (styleFull) {
      lines.push("## 竖屏网感量化指标", "- 段落与断行：段长中位/90分位 30/60 字", "- 对话与视角：对话占比 30%", "- 情绪标点与口语：单句均长 12 字", "- 章名风格基线：章名中位 6 字", "");
      for (const label of ["A", "B", "C", "D"]) lines.push(`### 片段 ${label} — 基调：测试`, "", "例段正文。", "");
    }
    await write("文风.md", lines.join(eol));
    if (styleFull) await write("_style-sample.txt", "原文语感切片。\n");
  }

  const emotions = [];
  for (let index = 1; index <= emIds; index += 1) emotions.push(`## EM-${String(index).padStart(3, "0")} 测试模块`, "", "- 读者想看什么：测试", "");
  await write(path.join("剧情", "情绪模块.md"), ["# 情绪模块", "", ...emotions].join(eol));
  const rhythm = [];
  for (let index = 1; index <= rhythmIds; index += 1) rhythm.push(`## RH-${String(index).padStart(3, "0")} 测试节奏`, "");
  await write(path.join("剧情", "节奏.md"), ["# 节奏", "", ...rhythm].join(eol));
  const plotLines = ["# 剧情单元", "", "| 项目 | 内容 |", "|---|---|"];
  for (const type of plotTypes) plotLines.push(`| 标题 / 类型 | 测试单元｜${type} |`);
  await write(path.join("剧情", "测试单元.md"), plotLines.join(eol));

  for (let index = 1; index <= characterCount; index += 1) await write(path.join("角色", `角色${index}.md`), `# 角色${index}\n`);
  for (let index = 1; index <= settingCount; index += 1) await write(path.join("设定", `设定${index}.md`), `# 设定${index}\n`);
  for (let index = 1; index <= Math.min(summaryCount, chapters); index += 1) {
    await write(path.join("章节", `第${index}章_摘要.md`), `# 第${index}章\n`);
  }

  const sidecar = {
    schemaVersion: sidecarSchema,
    entities: Array.from({ length: entityCount }, (_, index) => ({ name: `实体${index}`, type: "character" })),
    foreshadows: []
  };
  const sidecarPath = path.join(root, ".oh-story", "analysis", `${name}.json`);
  await mkdir(path.dirname(sidecarPath), { recursive: true });
  await writeFile(sidecarPath, JSON.stringify(sidecar), "utf8");

  return dir;
}

async function writeProfile(root, profile) {
  const target = path.join(root, ".oh-story", "benchmark-profile.json");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(profile, null, 2), "utf8");
}

test("prints usage for --help", () => {
  const result = runCli(["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /benchmark_recommend\.mjs scan/u);
  assert.match(result.stdout, /benchmark_recommend\.mjs recommend/u);
});

test("gates books whose breakdown stops before minStage", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "半成品", { completedStages: 1 });
  await writeBook(root, "完本", { completedStages: 6 });
  const { result, payload } = runJson(["recommend", "--root", root, "--json", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  const half = payload.books.find((book) => book.name === "半成品");
  assert.equal(half.status, "excluded");
  assert.deepEqual(half.gates.map((gate) => gate.code), ["incomplete"]);
});

test("gates the target book itself and imported self-breakdowns", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "新书", { completedStages: 6 });
  await writeBook(root, "导入书", { completedStages: 6 });
  await mkdir(path.join(root, "新书", "设定"), { recursive: true });
  await mkdir(path.join(root, "导入书", ".story", "work"), { recursive: true });
  await writeFile(path.join(root, "导入书", ".story", "work", "导入记录.md"), "# 导入记录\n", "utf8");
  await writeBook(root, "参考书", { completedStages: 6 });
  const { result, payload } = runJson(["recommend", "--root", root, "--book", path.join(root, "新书"), "--json", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  const self = payload.books.find((book) => book.name === "新书");
  const imported = payload.books.find((book) => book.name === "导入书");
  assert.ok(self.gates.some((gate) => gate.code === "self"));
  assert.ok(imported.gates.some((gate) => gate.code === "imported"));
  assert.equal(payload.pick.main, "参考书");
});

test("prefers books whose genre matches the profile", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "都市书", { genre: "都市异能（系统流）", characterCount: 4, summaryCount: 30 });
  await writeBook(root, "仙侠书", { genre: "古典仙侠/洪荒", characterCount: 4, summaryCount: 30 });
  await writeProfile(root, { schemaVersion: 1, genre: ["都市异能"], platform: "番茄" });
  const { result, payload } = runJson(["recommend", "--root", root, "--json", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  const city = payload.books.find((book) => book.name === "都市书");
  const xian = payload.books.find((book) => book.name === "仙侠书");
  assert.ok(city.scores.genre > xian.scores.genre, `${city.scores.genre} vs ${xian.scores.genre}`);
});

test("preset changes which book wins", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "文风书", {
    emIds: 3, rhythmIds: 1, characterCount: 4, settingCount: 3, summaryCount: 60, entityCount: 5,
    styleFull: true
  });
  await writeBook(root, "结构书", {
    emIds: 3, rhythmIds: 4, characterCount: 8, settingCount: 6, summaryCount: 120, entityCount: 20
  });
  const styleFirst = runJson(["recommend", "--root", root, "--preset", "style-first", "--json", "--dry-run"]);
  const structureFirst = runJson(["recommend", "--root", root, "--preset", "structure-first", "--json", "--dry-run"]);
  assert.equal(styleFirst.result.status, 0, styleFirst.result.stderr);
  assert.equal(structureFirst.result.status, 0, structureFirst.result.stderr);
  assert.equal(styleFirst.payload.pick.main, "文风书");
  assert.equal(structureFirst.payload.pick.main, "结构书");
});

test("demotes a top-scoring book whose 文风 is marked unusable", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "无文风", { styleFull: true, styleUsable: false, emIds: 4, rhythmIds: 4 });
  await writeBook(root, "有文风", {
    styleFull: true, emIds: 1, rhythmIds: 0, characterCount: 1, settingCount: 1, summaryCount: 10, entityCount: 0
  });
  const { result, payload } = runJson(["recommend", "--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(payload.pick.main, "有文风");
  assert.ok(payload.pick.warnings.some((warning) => warning.includes("无文风")));
});

test("skips a secondary book that duplicates the main benchmark tags", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "主书", { emIds: 3, rhythmIds: 3, plotTypes: ["打脸"] });
  await writeBook(root, "同质书", { emIds: 3, rhythmIds: 3, plotTypes: ["打脸"] });
  await writeBook(root, "互补书", { emIds: 3, rhythmIds: 3, plotTypes: ["悬疑"] });
  const { result, payload } = runJson(["recommend", "--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(payload.pick.main, "主书");
  assert.ok(payload.pick.secondary.includes("互补书"), JSON.stringify(payload.pick));
  assert.ok(!payload.pick.secondary.includes("同质书"));
});

async function rewriteChapterChars(root, name, pattern) {
  const dir = path.join(root, "拆文库", name);
  const raw = await readFile(path.join(dir, "chapter_index.csv"), "utf8");
  const NL = String.fromCharCode(10);
  const BOM = String.fromCharCode(0xfeff);
  const lines = raw.split(String.fromCharCode(13)).join("").split(NL).filter((line) => line.trim() !== "");
  const header = (lines[0].startsWith(BOM) ? lines[0].slice(1) : lines[0]).split(",");
  const charsIndex = header.indexOf("char_count");
  assert.ok(charsIndex >= 0);
  const rows = lines.slice(1).map((line, index) => {
    const cells = line.split(",");
    cells[charsIndex] = String(pattern(index));
    return cells.join(",");
  });
  await writeFile(path.join(dir, "chapter_index.csv"), [BOM + header.join(","), ...rows].join(NL) + NL, "utf8");
}

test("prefers a structurally different secondary over a same-tag clone", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "主书", {});
  await writeBook(root, "克隆书", {});
  await writeBook(root, "曲线书", {});
  await rewriteChapterChars(root, "曲线书", (index) => (index < 60 ? 4000 : 1600));
  const { result, payload } = runJson(["recommend", "--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(payload.pick.main, "主书");
  assert.deepEqual(payload.pick.secondary, ["曲线书"]);
  const picked = payload.books.find((book) => book.name === "曲线书");
  assert.ok(picked.complement >= 5, JSON.stringify(picked.complementParts));
  assert.ok(picked.complementParts.curve > 0);
});

test("structureDifference is bounded, symmetric and deterministic", async () => {
  const { structureDifference, lengthCurve } = await import(
    "../packages/knowledge/dsh-miaowu/skills/benchmark/scripts/benchmark_recommend.mjs"
  );
  const flatCurve = lengthCurve(Array.from({ length: 120 }, () => 2800));
  assert.equal(flatCurve?.length, 8);
  assert.equal(flatCurve?.[0], 1);
  const even = [30, 30, 30, 30, 30, 30];
  const bookA = {
    tags: ["EM-001", "打脸"],
    volumes: even.map((chapters, index) => ({ chapters, wordsWan: 10 + index })),
    report: { payoffEvery: 8 },
    chapterChars: Array.from({ length: 180 }, () => 2800),
    totals: { chapters: 180 }
  };
  const bookB = {
    tags: ["EM-001", "打脸", "悬疑"],
    volumes: [100, 40, 20, 10, 5, 5].map((chapters) => ({ chapters, wordsWan: 10 })),
    report: { payoffEvery: 4 },
    chapterChars: Array.from({ length: 180 }, (_, index) => (index < 120 ? 5200 : 1800)),
    totals: { chapters: 180 }
  };
  const forward = structureDifference(bookA, bookB);
  const backward = structureDifference(bookB, bookA);
  assert.equal(forward.total, backward.total);
  assert.ok(forward.total > 0 && forward.total <= 100);
  for (const value of Object.values(forward.parts)) assert.ok(value >= 0 && value <= 100);
  assert.equal(structureDifference(bookA, bookA).total, 0);
});

test("breaks ties by book name and writes identical bytes on rerun", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "乙书", { styleFull: true });
  await writeBook(root, "甲书", { styleFull: true });
  const first = runJson(["recommend", "--root", root, "--json", "--book", path.join(root, "新书")]);
  assert.equal(first.result.status, 0, first.result.stderr);
  const jsonPath = path.join(root, ".oh-story", "benchmark", "新书", "推荐.json");
  const bytesFirst = await readFile(jsonPath, "utf8");
  const second = runJson(["recommend", "--root", root, "--json", "--book", path.join(root, "新书")]);
  assert.equal(second.result.status, 0, second.result.stderr);
  const bytesSecond = await readFile(jsonPath, "utf8");
  assert.equal(bytesFirst, bytesSecond);
  assert.equal(first.payload.pick.main, "乙书");
});

test("parses Chinese paths, BOM and CRLF chapter indexes", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "中文 书-一", { crlf: true, bom: true });
  const { result, payload } = runJson(["scan", "--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const book = payload.books[0];
  assert.equal(book.name, "中文 书-一");
  assert.equal(book.totals.chapters, 120);
});

test("survives a broken progress file and a missing summary", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "坏进度", { withSummary: false, withReport: false });
  await writeFile(path.join(root, "拆文库", "坏进度", "_progress.md"), "\u0000garbage\n| stage1 | completed |\n", "utf8");
  await writeBook(root, "好书", {});
  const { result, payload } = runJson(["recommend", "--root", root, "--json", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(payload.pick.main, "好书");
  const broken = payload.books.find((book) => book.name === "坏进度");
  assert.equal(broken.status, "excluded");
});

test("rejects an invalid profile with a readable error", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "书一", {});
  await writeFile(path.join(root, ".oh-story", "benchmark-profile.json"), "{ not json", "utf8");
  const result = runCli(["recommend", "--root", root]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /profile/u);
});

test("writes nothing on --dry-run", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "书一", {});
  const result = runCli(["recommend", "--root", root, "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(path.join(root, ".oh-story", "benchmark")), false);
});

test("reads target genre and platform from the new book positioning file", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "参考书", { genre: "都市异能（系统流）" });
  const bookDir = path.join(root, "新书");
  await mkdir(path.join(bookDir, "设定"), { recursive: true });
  await writeFile(path.join(bookDir, "设定", "题材定位.md"), "# 题材定位\n\n题材：都市异能/系统流\n平台：番茄\n", "utf8");
  const { result, payload } = runJson(["recommend", "--root", root, "--book", bookDir, "--json", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(payload.profile.genre, ["都市异能", "系统流"]);
  assert.equal(payload.profile.platform, "番茄");
});

test("exits 2 with a 补拆 list when no book is usable", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "只有章索引", { completedStages: 0, withReport: false, withSummary: false, withStyle: false });
  const result = runCli(["recommend", "--root", root]);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /先补拆/u);
  assert.equal(existsSync(path.join(root, ".oh-story", "benchmark")), false);
});

test("exits 3 when the breakdown library is missing", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "benchmark-empty-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = runCli(["scan", "--root", root]);
  assert.equal(result.status, 3);
  assert.match(result.stderr, /拆文库/u);
});

test("model semantic genre overrides keyword prefilter", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "都市书", { genre: "都市异能（系统流）", characterCount: 4, summaryCount: 30 });
  await writeBook(root, "仙侠书", { genre: "古典仙侠/洪荒", characterCount: 4, summaryCount: 30 });
  await writeProfile(root, { schemaVersion: 1, genre: ["都市异能"], platform: "番茄" });
  const file = path.join(root, ".oh-story", "benchmark", "_workspace", "语义评估.json");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({
    schemaVersion: 1,
    books: {
      "仙侠书": { genre: 92, rationale: "虽然题材名不同，但内核都是都市异能的现代升级爽感", confidence: "high" }
    }
  }), "utf8");
  const { result, payload } = runJson(["recommend", "--root", root, "--json", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  const city = payload.books.find((book) => book.name === "都市书");
  const xian = payload.books.find((book) => book.name === "仙侠书");
  assert.equal(xian.genreSource, "model");
  assert.equal(xian.scores.genre, 92);
  assert.equal(city.genreSource, "keyword");
  assert.equal(city.scores.genre, 100);
  assert.deepEqual(payload.semantic.books, ["仙侠书"]);
});

test("model semantic complement drives secondary selection", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "主书", { characterCount: 8, summaryCount: 120 });
  await writeBook(root, "副书", { characterCount: 4, summaryCount: 30, genre: "悬疑探险" });
  const file = path.join(root, ".oh-story", "benchmark", "_workspace", "语义评估.json");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({
    schemaVersion: 1,
    books: {
      "主书": { genre: 80 },
      "副书": { genre: 70, complement: 95, rationale: "补悬疑线与探险场景" }
    }
  }), "utf8");
  const { result, payload } = runJson(["recommend", "--root", root, "--json", "--dry-run"]);
  assert.equal(result.status, 0, result.stderr);
  const secondary = payload.books.find((book) => book.name === "副书");
  assert.equal(secondary.complement, 95);
  assert.equal(secondary.complementSource, "model");
});

test("semantic basis invalidates stale model evaluations", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "参考书", { genre: "都市异能", characterCount: 4, summaryCount: 30 });
  await writeProfile(root, { schemaVersion: 1, genre: ["都市异能"], platform: "番茄" });
  const scan = runJson(["scan", "--root", root, "--json"]);
  assert.equal(scan.result.status, 0, scan.result.stderr);
  const basis = scan.payload.books[0].semanticBasis;
  assert.match(basis, /^[0-9a-f]{16}$/u);
  const file = path.join(root, ".oh-story", "benchmark", "_workspace", "语义评估.json");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({
    schemaVersion: 1,
    books: {
      "参考书": { genre: 90, framework: 70, style: 65, basis, rationale: "同类系统流" }
    }
  }), "utf8");
  const fresh = runJson(["recommend", "--root", root, "--json", "--dry-run"]);
  assert.equal(fresh.result.status, 0, fresh.result.stderr);
  const book = fresh.payload.books[0];
  assert.equal(book.genreSource, "model");
  assert.equal(book.frameworkSource, "model+structure");
  assert.equal(book.styleSource, "model+structure");
  assert.equal(book.scores.genre, 90);
  await writeFile(file, JSON.stringify({
    schemaVersion: 1,
    books: { "参考书": { genre: 90, basis: "0000000000000000" } }
  }), "utf8");
  const stale = runJson(["recommend", "--root", root, "--json", "--dry-run"]);
  assert.equal(stale.result.status, 0, stale.result.stderr);
  assert.equal(stale.payload.books[0].semanticStale, true);
  assert.equal(stale.payload.books[0].genreSource, "keyword");
  assert.ok(stale.payload.pick.warnings.some((warning) => warning.includes("basis")));
});

test("carries topic opportunity gaps into recommendation payload and card", async (t) => {
  const root = await makeWorkspace(t);
  await writeBook(root, "参考书", { characterCount: 4, summaryCount: 30 });
  await writeProfile(root, { schemaVersion: 1, genre: ["都市异能"], platform: "番茄" });
  const marketDir = path.join(root, ".oh-story", "market-map");
  await mkdir(marketDir, { recursive: true });
  await writeFile(path.join(marketDir, "机会图谱.json"), JSON.stringify({
    schemaVersion: 1,
    gaps: [{ positioning: "都市异能 + 规则怪谈", why: "样本缺规则谜题", evidence: ["参考书"], confidence: "high" }],
    saturation: [{ genre: "都市异能", note: "系统流同质" }]
  }), "utf8");
  const { result, payload } = runJson(["recommend", "--root", root, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(payload.opportunities.gaps.map((gap) => gap.positioning), ["都市异能 + 规则怪谈"]);
  assert.equal(payload.opportunities.saturation[0].genre, "都市异能");
  const card = await readFile(path.join(root, ".oh-story", "benchmark", "_workspace", "基准卡.md"), "utf8");
  assert.match(card, /选题机会（来自 机会图谱）/u);
  assert.match(card, /都市异能 \+ 规则怪谈/u);
  assert.match(card, /结构参考，不搬内容/u);
});
