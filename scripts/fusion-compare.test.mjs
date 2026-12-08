import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { after, test } from "node:test";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repositoryRoot, "packages/knowledge/dsh-miaowu/skills/fusion/scripts/fusion_compare.mjs");
const moduleUrl = pathToFileURL(scriptPath).href;
const { buildConflicts, compare, loadSidecar, normalizeName, slugify, status } = await import(moduleUrl);

const temporary = [];
after(async () => {
  await Promise.all(temporary.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), "fusion-compare-"));
  temporary.push(root);
  return root;
}

function entity(name, type, options = {}) {
  return {
    name,
    type,
    aliases: options.aliases ?? [],
    ...(options.mergedFrom === undefined ? {} : { mergedFrom: options.mergedFrom }),
    evidence: options.evidence ?? [{ path: `角色/${name}.md`, line: 1 }],
    evidenceText: options.evidenceText ?? `${name}的描述`
  };
}

function sidecar(book, options = {}) {
  return {
    schemaVersion: 1,
    book,
    parsedAt: "2026-12-08T00:00:00.000Z",
    sourceFiles: [],
    entities: options.entities ?? [],
    relations: options.relations ?? [],
    timeline: options.timeline ?? [],
    foreshadows: options.foreshadows ?? [],
    scenes: options.scenes ?? []
  };
}

async function writeSidecar(root, book, payload) {
  const directory = path.join(root, ".oh-story", "analysis");
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${book}.json`), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], { encoding: "utf8", cwd: repositoryRoot });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? 1, stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? "") };
  }
}

async function snapshot(directory) {
  const out = new Map();
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(target);
        continue;
      }
      const bytes = await readFile(target);
      out.set(path.relative(directory, target), createHash("sha256").update(bytes).digest("hex"));
    }
  }
  await walk(directory);
  return out;
}

test("prints usage for --help without a root", () => {
  const result = runCli(["--help"]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /fusion_compare\.mjs compare/u);
});

test("normalizes names and slugs deterministically", () => {
  assert.equal(normalizeName(" 上·官 能人 "), "上官能人");
  assert.equal(slugify("我的/新书:试作"), "我的新书试作");
  assert.equal(slugify(""), "新书");
});

test("flags a same-name different-person conflict with evidence", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [entity("林昭", "character", { evidence: [{ path: "角色/林昭.md", line: 3 }] })] }));
  await writeSidecar(root, "乙书", sidecar("乙书", { entities: [entity("林昭", "character", { evidence: [{ path: "角色/林昭_旧.md", line: 9 }] })] }));
  const result = await compare({ root, books: ["甲书", "乙书"], slug: "新书" });
  assert.equal(result.ok, true);
  const document = JSON.parse(await readFile(path.join(root, "融合/新书/冲突清单.json"), "utf8"));
  assert.ok(document.conflicts.some((conflict) => conflict.kind === "same_name_different_person"));
  assert.equal(document.conflicts[0].id, "C-001");
  assert.equal(document.conflicts[0].evidence[0].path, "角色/林昭.md");
});

test("ignores same-name entities when evidence overlaps", async () => {
  const root = await workspace();
  const evidence = [{ path: "角色/林昭.md", line: 3 }];
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [entity("林昭", "character", { evidence })] }));
  await writeSidecar(root, "乙书", sidecar("乙书", { entities: [entity("林昭", "character", { evidence })] }));
  const result = await compare({ root, books: ["甲书", "乙书"], slug: "新书" });
  assert.equal(result.ok, true);
  const document = JSON.parse(await readFile(path.join(root, "融合/新书/冲突清单.json"), "utf8"));
  assert.equal(document.conflicts.some((conflict) => conflict.kind === "same_name_different_person"), false);
});

test("detects alias collisions, type mismatches and power conflicts", () => {
  const sources = [
    {
      book: "甲书",
      status: "ok",
      sidecar: sidecar("甲书", {
        entities: [
          entity("林昭", "character", { aliases: ["小昭"] }),
          entity("张三", "character"),
          entity("九品", "power", { evidenceText: "九品中正，品级越高越强" })
        ]
      })
    },
    {
      book: "乙书",
      status: "ok",
      sidecar: sidecar("乙书", {
        entities: [
          entity("小昭", "character"),
          entity("张三", "faction"),
          entity("九品", "power", { evidenceText: "九品为最低阶，十品最高" })
        ]
      })
    }
  ];
  const kinds = buildConflicts(sources).map((conflict) => conflict.kind);
  assert.ok(kinds.includes("alias_collision"));
  assert.ok(kinds.includes("type_mismatch"));
  assert.ok(kinds.includes("power_scale_conflict"));
});

test("detects timeline overlap and foreshadow duplicates", () => {
  const sources = [
    {
      book: "甲书",
      status: "ok",
      sidecar: sidecar("甲书", {
        timeline: [{ label: "宗门大比", at: "第9章", evidence: [{ path: "剧情/故事线.md", line: 4 }], evidenceText: "宗门大比" }],
        foreshadows: [{ title: "那封密信", status: "open", evidence: [{ path: "剧情/伏笔.md", line: 8 }], evidenceText: "密信" }]
      })
    },
    {
      book: "乙书",
      status: "ok",
      sidecar: sidecar("乙书", {
        timeline: [{ label: "宗门大比", at: "第12章", evidence: [{ path: "剧情/故事线.md", line: 6 }], evidenceText: "宗门大比" }],
        foreshadows: [{ title: "那封密信", status: "resolved", evidence: [{ path: "剧情/伏笔.md", line: 10 }], evidenceText: "密信" }]
      })
    }
  ];
  const conflicts = buildConflicts(sources);
  assert.ok(conflicts.some((conflict) => conflict.kind === "timeline_overlap"));
  assert.ok(conflicts.some((conflict) => conflict.kind === "foreshadow_duplicate"));
});

test("writes three tables, a plan and progress without touching inputs", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [entity("林昭", "character")] }));
  await writeSidecar(root, "乙书", sidecar("乙书", { entities: [entity("苏晚", "character")] }));
  await mkdir(path.join(root, "拆文库", "甲书"), { recursive: true });
  await writeFile(path.join(root, "拆文库", "甲书", "概要.md"), "# 概要\n", "utf8");
  const before = await snapshot(root);
  const result = runCli(["compare", "--root", root, "--books", "甲书,乙书", "--slug", "新书"]);
  assert.equal(result.code, 0, result.stderr);
  const files = await readdir(path.join(root, "融合", "新书"));
  for (const expected of ["冲突清单.json", "对照-人物.md", "对照-设定.md", "对照-剧情.md", "_progress.md", "融合计划.md"]) {
    assert.ok(files.includes(expected), `missing ${expected}`);
  }
  const after = await snapshot(root);
  for (const [relative, hash] of before.entries()) assert.equal(after.get(relative), hash, `input changed: ${relative}`);
  const plan = await readFile(path.join(root, "融合", "新书", "融合计划.md"), "utf8");
  assert.match(plan, /授权声明/u);
  const plotTable = await readFile(path.join(root, "融合", "新书", "对照-剧情.md"), "utf8");
  assert.match(plotTable, /^\| 条目 \| 类型 \| 来源书 \| 时间\/状态 \| 建议 \| 证据 \|$/mu);
});

test("is idempotent and keeps author edits in the plan", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [entity("林昭", "character")] }));
  await writeSidecar(root, "乙书", sidecar("乙书", { entities: [entity("林昭", "character", { evidence: [{ path: "角色/另一.md", line: 2 }] })] }));
  assert.equal(runCli(["compare", "--root", root, "--books", "甲书,乙书"]).code, 0);
  const planPath = path.join(root, "融合", "甲书-乙书", "融合计划.md");
  const edited = `${await readFile(planPath, "utf8")}\n作者补充：保留 A 的等级制。\n`;
  await writeFile(planPath, edited, "utf8");
  const first = await readFile(path.join(root, "融合", "甲书-乙书", "冲突清单.json"), "utf8");
  assert.equal(runCli(["compare", "--root", root, "--books", "甲书,乙书"]).code, 0);
  const second = await readFile(path.join(root, "融合", "甲书-乙书", "冲突清单.json"), "utf8");
  assert.equal(first, second);
  assert.equal(await readFile(planPath, "utf8"), edited);
});

test("dry-run writes nothing and reports counts", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [entity("林昭", "character")] }));
  await writeSidecar(root, "乙书", sidecar("乙书", { entities: [entity("林昭", "character", { evidence: [{ path: "角色/另一.md", line: 2 }] })] }));
  const result = runCli(["compare", "--root", root, "--books", "甲书,乙书", "--dry-run"]);
  assert.equal(result.code, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.dryRun, true);
  await assert.rejects(stat(path.join(root, "融合")));
});

test("fails with code 2 when fewer than two books are given", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [] }));
  const result = runCli(["compare", "--root", root, "--books", "甲书"]);
  assert.equal(result.code, 2);
});

test("fails with code 3 when no sidecar is usable", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [] }));
  const result = runCli(["compare", "--root", root, "--books", "甲书,乙书"]);
  assert.equal(result.code, 3);
  const stale = await loadSidecar(root, "乙书");
  assert.equal(stale.status, "unavailable");
});

test("treats a stale or corrupt sidecar as unavailable and continues", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [entity("林昭", "character")] }));
  await writeSidecar(root, "乙书", sidecar("乙书", { entities: [entity("林昭", "character")] }));
  await writeSidecar(root, "丙书", sidecar("丙书", { entities: [] }));
  const stale = sidecar("丙书", { entities: [] });
  await writeSidecar(root, "丙书", { ...stale, schemaVersion: 0 });
  await mkdir(path.join(root, ".oh-story", "analysis"), { recursive: true });
  await writeFile(path.join(root, ".oh-story", "analysis", "丁书.json"), "{ not json", "utf8");
  const result = await compare({ root, books: ["甲书", "乙书", "丙书", "丁书"], slug: "新书" });
  assert.equal(result.ok, true);
  const sources = new Map(result.sources.map((item) => [item.book, item.status]));
  assert.equal(sources.get("甲书"), "ok");
  assert.equal(sources.get("丙书"), "stale");
  assert.equal(sources.get("丁书"), "unavailable");
  const document = JSON.parse(await readFile(path.join(root, "融合/新书/冲突清单.json"), "utf8"));
  assert.equal(document.sources.length, 4);
});

test("marks phases and reads status back", async () => {
  const root = await workspace();
  await writeSidecar(root, "甲书", sidecar("甲书", { entities: [entity("林昭", "character")] }));
  await writeSidecar(root, "乙书", sidecar("乙书", { entities: [entity("苏晚", "character")] }));
  assert.equal(runCli(["compare", "--root", root, "--books", "甲书,乙书", "--slug", "新书"]).code, 0);
  const progressPath = path.join(root, "融合", "新书", "_progress.md");
  await writeFile(progressPath, `${await readFile(progressPath, "utf8")}
作者备注：先做人物。
`, "utf8");
  assert.equal(runCli(["mark", "--root", root, "--slug", "新书", "--phase", "phase3", "--outputs", "对照-人物.md"]).code, 0);
  assert.match(await readFile(progressPath, "utf8"), /作者备注：先做人物。/u);
  const read = await status({ root, slug: "新书" });
  assert.equal(read.ok, true);
  assert.equal(read.stages.phase3.status, "completed");
  assert.deepEqual(read.books, ["甲书", "乙书"]);
});

test("supports Chinese book names and paths", async () => {
  const root = await workspace();
  await writeSidecar(root, "旧书·甲", sidecar("旧书·甲", { entities: [entity("林昭", "character")] }));
  await writeSidecar(root, "旧书·乙", sidecar("旧书·乙", { entities: [entity("林昭", "character", { evidence: [{ path: "角色/林昭乙.md", line: 5 }] })] }));
  const result = await compare({ root, books: ["旧书·甲", "旧书·乙"], slug: "新书" });
  assert.equal(result.ok, true);
  const document = JSON.parse(await readFile(path.join(root, "融合", "新书", "冲突清单.json"), "utf8"));
  assert.equal(document.conflicts.length, 1);
});
