#!/usr/bin/env node
/**
 * fusion_compare: deterministic cross-book comparison for the fusion pre-step.
 *
 * Reads the plugin's structured sidecars (`.oh-story/analysis/{book}.json`) of two or
 * more finished books and writes, inside `融合/{slug}/` only:
 *   - 冲突清单.json           machine-readable conflicts with evidence
 *   - 对照-人物.md            character comparison skeleton
 *   - 对照-设定.md            worldbuilding comparison skeleton
 *   - 对照-剧情.md            plot/timeline/foreshadow comparison skeleton
 *   - 融合计划.md             author-facing plan (created once, never overwritten)
 *   - _progress.md            managed phase/batch state (resumable)
 *
 * It never reads original prose, never calls a model, and never writes outside
 * `融合/{slug}/`. Same input -> identical bytes.
 *
 * Zero dependencies; ESM; Node 18+.
 */

import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

export const SIDECAR_ROOT = path.join(".oh-story", "analysis");
export const FUSION_ROOT = "融合";
export const PROGRESS_START = "<!-- story-fusion:runtime-state:start -->";
export const PROGRESS_END = "<!-- story-fusion:runtime-state:end -->";
export const CONFLICT_SCHEMA_VERSION = 1;
export const STAGE_IDS = ["phase0", "phase1", "phase2", "phase3", "phase4", "phase5"];

const CHARACTER = "character";
const SETTING_TYPES = new Set(["faction", "location", "power", "rule", "concept"]);
const TABLE_TARGETS = [
  { file: "对照-人物.md", title: "人物对照", types: new Set([CHARACTER]) },
  { file: "对照-设定.md", title: "设定对照", types: SETTING_TYPES },
  { file: "对照-剧情.md", title: "剧情对照", types: new Set([]) }
];

const KIND_ORDER = [
  "same_name_different_person",
  "alias_collision",
  "type_mismatch",
  "power_scale_conflict",
  "timeline_overlap",
  "foreshadow_duplicate"
];

/** Normalize a display name for deterministic comparison. */
export function normalizeName(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[\s\u3000]+/gu, "")
    .replace(/[·•・.。:：;；,，、!！?？'"“”‘’()（）[\]【】<>《》]/gu, "")
    .toLocaleLowerCase();
}

/** Levenshtein distance, bounded by `limit` (returns limit + 1 once exceeded). */
export function editDistance(a, b, limit = 1) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMinimum = current[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      rowMinimum = Math.min(rowMinimum, current[j]);
    }
    if (rowMinimum > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}

function evidenceKey(evidence) {
  return `${evidence.path}:${String(evidence.line)}`;
}

function documentSet(entity) {
  return new Set((entity.evidence ?? []).map((item) => item.path));
}

function intersects(a, b) {
  for (const item of a) if (b.has(item)) return true;
  return false;
}

function sourceOf(book, entity) {
  const first = entity.evidence?.[0];
  return first === undefined ? "无证据" : `${book}：${first.path}:${first.line}`;
}

function firstEvidence(entity, book) {
  const first = entity.evidence?.[0];
  return first === undefined
    ? { book, path: "", line: 0 }
    : { book, path: first.path, line: first.line };
}

function entityMap(sidecar) {
  const map = new Map();
  for (const entity of sidecar.entities ?? []) {
    const key = normalizeName(entity.name);
    if (key === "") continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entity);
  }
  return map;
}

/** Build deterministic conflicts from already-loaded sidecars. */
export function buildConflicts(sources) {
  const conflicts = [];
  const live = sources.filter((source) => source.status === "ok");

  for (let i = 0; i < live.length; i += 1) {
    for (let j = i + 1; j < live.length; j += 1) {
      const a = live[i];
      const b = live[j];
      const mapA = entityMap(a.sidecar);
      const mapB = entityMap(b.sidecar);

      for (const [key, listA] of [...mapA.entries()].sort(([x], [y]) => x.localeCompare(y))) {
        const listB = mapB.get(key);
        if (listB === undefined) continue;
        for (const entityA of listA) {
          for (const entityB of listB) {
            const docsA = documentSet(entityA);
            const docsB = documentSet(entityB);
            const base = {
              entities: [`${a.book}:${entityA.name}`, `${b.book}:${entityB.name}`],
              evidence: [firstEvidence(entityA, a.book), firstEvidence(entityB, b.book)]
            };
            if (entityA.type !== entityB.type) {
              conflicts.push({
                id: "",
                kind: "type_mismatch",
                ...base,
                suggestion: "manual",
                status: docsA.size === 0 || docsB.size === 0 ? "needs_evidence" : "open"
              });
            } else if (entityA.type === CHARACTER && !intersects(docsA, docsB)) {
              conflicts.push({
                id: "",
                kind: "same_name_different_person",
                ...base,
                suggestion: "manual",
                status: docsA.size === 0 || docsB.size === 0 ? "needs_evidence" : "open"
              });
            } else if (docsA.size === 0 || docsB.size === 0) {
              conflicts.push({
                id: "",
                kind: "type_mismatch",
                ...base,
                suggestion: "manual",
                status: "needs_evidence"
              });
            }
          }
        }
      }

      const aliasPairs = [];
      for (const entity of a.sidecar.entities ?? []) {
        for (const alias of [...(entity.aliases ?? []), ...(entity.mergedFrom ?? [])]) {
          aliasPairs.push({ from: a.book, entity, alias });
        }
      }
      for (const { from, entity, alias } of aliasPairs) {
        const aliasKey = normalizeName(alias);
        if (aliasKey === "") continue;
        const otherBook = from === a.book ? b : a;
        const hit = entityMap(otherBook.sidecar).get(aliasKey);
        if (hit === undefined) continue;
        for (const target of hit) {
          if (normalizeName(target.name) === normalizeName(entity.name)) continue;
          conflicts.push({
            id: "",
            kind: "alias_collision",
            entities: [`${from}:${entity.name}（别名 ${alias}）`, `${otherBook.book}:${target.name}`],
            evidence: [firstEvidence(entity, from), firstEvidence(target, otherBook.book)],
            suggestion: "rename",
            status: "open"
          });
        }
      }

      const timelineA = new Map((a.sidecar.timeline ?? []).map((item) => [normalizeName(item.label), item]));
      for (const itemB of b.sidecar.timeline ?? []) {
        const itemA = timelineA.get(normalizeName(itemB.label));
        if (itemA === undefined) continue;
        const atA = normalizeName(itemA.at ?? "");
        const atB = normalizeName(itemB.at ?? "");
        if (atA === "" || atB === "") continue;
        if (atA === atB) continue;
        conflicts.push({
          id: "",
          kind: "timeline_overlap",
          entities: [`${a.book}:${itemA.label}@${itemA.at}`, `${b.book}:${itemB.label}@${itemB.at}`],
          evidence: [firstTimelineEvidence(itemA, a.book), firstTimelineEvidence(itemB, b.book)],
          suggestion: "manual",
          status: "open"
        });
      }

      const foreshadowsA = a.sidecar.foreshadows ?? [];
      for (const itemB of b.sidecar.foreshadows ?? []) {
        for (const itemA of foreshadowsA) {
          const keyA = normalizeName(itemA.title);
          const keyB = normalizeName(itemB.title);
          if (keyA === "" || keyB === "") continue;
          if (keyA !== keyB && editDistance(keyA, keyB, 1) > 1) continue;
          if (keyA.length < 3) continue;
          if (itemA.status === itemB.status) continue;
          conflicts.push({
            id: "",
            kind: "foreshadow_duplicate",
            entities: [`${a.book}:${itemA.title}(${itemA.status})`, `${b.book}:${itemB.title}(${itemB.status})`],
            evidence: [firstForeshadowEvidence(itemA, a.book), firstForeshadowEvidence(itemB, b.book)],
            suggestion: "manual",
            status: "open"
          });
        }
      }

      const powerA = new Map();
      for (const entity of a.sidecar.entities ?? []) {
        if (entity.type === "power" || entity.type === "rule") powerA.set(normalizeName(entity.name), entity);
      }
      for (const entityB of b.sidecar.entities ?? []) {
        if (entityB.type !== "power" && entityB.type !== "rule") continue;
        const entityA = powerA.get(normalizeName(entityB.name));
        if (entityA === undefined) continue;
        if (entityA.type !== entityB.type) continue;
        const textA = normalizeName(entityA.evidenceText ?? "");
        const textB = normalizeName(entityB.evidenceText ?? "");
        if (textA === "" || textB === "" || textA === textB) continue;
        conflicts.push({
          id: "",
          kind: "power_scale_conflict",
          entities: [`${a.book}:${entityA.name}`, `${b.book}:${entityB.name}`],
          evidence: [firstEvidence(entityA, a.book), firstEvidence(entityB, b.book)],
          suggestion: "manual",
          status: "open"
        });
      }
    }
  }

  const seen = new Set();
  const unique = conflicts
    .filter((conflict) => {
      const key = `${conflict.kind}|${conflict.entities.join("|")}|${conflict.evidence.map((item) => `${item.book}:${item.path}:${item.line}`).join("|")}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((x, y) => {
      const kindDelta = KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind);
      if (kindDelta !== 0) return kindDelta;
      const nameDelta = x.entities.join("|").localeCompare(y.entities.join("|"));
      if (nameDelta !== 0) return nameDelta;
      return x.evidence.map((item) => evidenceKey(item)).join("|").localeCompare(y.evidence.map((item) => evidenceKey(item)).join("|"));
    });

  return unique.map((conflict, index) => ({ ...conflict, id: `C-${String(index + 1).padStart(3, "0")}` }));
}

function firstTimelineEvidence(item, book) {
  const first = item.evidence?.[0];
  return first === undefined ? { book, path: "", line: 0 } : { book, path: first.path, line: first.line };
}

function firstForeshadowEvidence(item, book) {
  return firstTimelineEvidence(item, book);
}

function conflictIdsFor(conflicts, name) {
  return conflicts
    .filter((conflict) => conflict.entities.some((entity) => entity.includes(`:${name}`)))
    .map((conflict) => conflict.id);
}

function renderEvidence(evidence) {
  return evidence
    .map((item) => (item.path === "" ? `${item.book}（无证据）` : `${item.book} ${item.path}:${String(item.line)}`))
    .join("；");
}

/** Render the three comparison-table skeletons. */
export function renderTables(sources, conflicts) {
  const live = sources.filter((source) => source.status === "ok");
  const output = new Map();

  for (const target of TABLE_TARGETS) {
    const names = new Map();
    for (const source of live) {
      for (const entity of source.sidecar.entities ?? []) {
        if (!target.types.has(entity.type)) continue;
        const key = normalizeName(entity.name);
        if (key === "") continue;
        if (!names.has(key)) names.set(key, { name: entity.name, type: entity.type, books: new Map() });
        names.get(key).books.set(source.book, entity);
      }
    }
    const rows = [...names.entries()]
      .sort(([x], [y]) => x.localeCompare(y))
      .map(([, entry]) => {
        const cells = sources.map((source) => {
          const entity = entry.books.get(source.book);
          return entity === undefined ? "—" : `有（${String((entity.evidence ?? []).length)} 条证据）`;
        });
        const ids = conflictIdsFor(conflicts, entry.name);
        const evidenceCells = sources.map((source) => {
          const entity = entry.books.get(source.book);
          return entity === undefined ? "—" : renderEvidence([firstEvidence(entity, source.book)]);
        });
        return `| ${entry.name} | ${entry.type} | ${cells.join(" | ")} | 待定 | ${ids.join("、") || "—"} | ${evidenceCells.join(" | ")} |`;
      });
    const header = [
      `# ${target.title}（融合对照）`,
      "",
      "> 由 fusion_compare 生成的骨架：`建议` 列由 Phase 3 语义阶段填写（保留A / 保留B / 合并 / 改写 / 废弃 / 待定），每条必须能追溯到证据行。",
      "",
      `| 条目 | 类型 | ${sources.map((source) => `来源：${source.book}`).join(" | ")} | 建议 | 冲突ID | ${sources.map((source) => `证据：${source.book}`).join(" | ")} |`,
      `|---|---|${sources.map(() => "---").join("|")}|---|---|${sources.map(() => "---").join("|")}|`,
      ...rows
    ];
    if (target.types.size === 0) {
      const timelineRows = (sources.flatMap((source) => (source.sidecar?.timeline ?? []).map((item) => ({ book: source.book, item }))))
        .filter(({ item }) => normalizeName(item.label) !== "")
        .sort((x, y) => `${x.book}:${normalizeName(x.item.label)}`.localeCompare(`${y.book}:${normalizeName(y.item.label)}`))
        .map(({ book, item }) => `| ${item.label} | 时间线 | ${book} | ${normalizeName(item.at ?? "") === "" ? "时间未标注" : item.at} | — | ${renderEvidence([firstTimelineEvidence(item, book)])} |`);
      const foreshadowRows = (sources.flatMap((source) => (source.sidecar?.foreshadows ?? []).map((item) => ({ book: source.book, item }))))
        .sort((x, y) => `${x.book}:${normalizeName(x.item.title)}`.localeCompare(`${y.book}:${normalizeName(y.item.title)}`))
        .map(({ book, item }) => `| ${item.title} | 伏笔（${item.status}） | ${book} | ${item.note ?? ""} | — | ${renderEvidence([firstForeshadowEvidence(item, book)])} |`);
      const sceneRows = (sources.flatMap((source) => (source.sidecar?.scenes ?? []).map((item) => ({ book: source.book, item }))))
        .sort((x, y) => `${x.book}:${normalizeName(x.item.title)}`.localeCompare(`${y.book}:${normalizeName(y.item.title)}`))
        .map(({ book, item }) => `| ${item.title} | 场景 | ${book} | — | — | ${renderEvidence([firstTimelineEvidence(item, book)])} |`);
      const plotHeader = [
        `# ${target.title}（融合对照）`,
        "",
        "> 由 fusion_compare 生成的骨架：`建议` 列由 Phase 3 语义阶段填写（保留A / 保留B / 合并 / 改写 / 废弃 / 待定），每条必须能追溯到证据行。",
        "",
        "| 条目 | 类型 | 来源书 | 时间/状态 | 建议 | 证据 |",
        "|---|---|---|---|---|---|"
      ];
      output.set(target.file, [...plotHeader, ...timelineRows, ...foreshadowRows, ...sceneRows].join("\n") + "\n");
      continue;
    }
    output.set(target.file, `${header.join("\n")}\n`);
  }
  return output;
}

/** Serialize the conflict document deterministically. */
export function renderConflictDocument(sources, conflicts) {
  const document = {
    schemaVersion: CONFLICT_SCHEMA_VERSION,
    generatedAt: "1970-01-01T00:00:00.000Z",
    sources: sources.map((source) => ({
      book: source.book,
      sidecar: source.sidecarPath,
      status: source.status,
      ...(source.reason === undefined ? {} : { reason: source.reason }),
      entities: source.sidecar?.entities?.length ?? 0,
      relations: source.sidecar?.relations?.length ?? 0
    })),
    conflicts,
    stats: {
      sharedNames: countSharedNames(sources),
      aliasHits: conflicts.filter((conflict) => conflict.kind === "alias_collision").length,
      timelineOverlaps: conflicts.filter((conflict) => conflict.kind === "timeline_overlap").length
    }
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

function countSharedNames(sources) {
  const live = sources.filter((source) => source.status === "ok");
  if (live.length < 2) return 0;
  const [first, ...rest] = live;
  const firstKeys = new Set((first.sidecar.entities ?? []).map((entity) => normalizeName(entity.name)));
  let count = 0;
  for (const key of firstKeys) {
    if (rest.every((source) => (source.sidecar.entities ?? []).some((entity) => normalizeName(entity.name) === key))) count += 1;
  }
  return count;
}

function planTemplate(books, slug) {
  return [
    `# 融合计划：${slug}`,
    "",
    `- 输入书：${books.join("、")}`,
    "- 授权声明：逐本填写「自有」或「已获授权（来源与范围）」；未填写的书不进入语义阶段。",
    "- 融合范围：全量（人物 / 设定 / 剧情）",
    "- 目标新书：{新书目录}",
    "",
    "## 授权",
    "",
    ...books.map((book) => `- ${book}：{自有 / 已获授权，来源与范围}`),
    "",
    "## 阶段",
    "",
    "- [ ] phase2 确定性对齐（fusion_compare）",
    "- [ ] phase3 语义融合（分批）",
    "- [ ] phase4 决策记录",
    "- [ ] phase5 落盘交接（worldbuilding / story-long-write）",
    "",
    "## 批次",
    "",
    "| 批次ID | 维度/范围 | 状态 | 产物 |",
    "|---|---|---|---|",
    "| 人物-1 | 核心 20–30 人 | pending | 对照-人物.md |",
    "",
    "> 本文件只创建一次，后续由作者与 skill 追加；不会被脚本覆盖。",
    ""
  ].join("\n");
}

function renderProgress({ books, slug, stages, batches }) {
  const stageRows = STAGE_IDS.map((stage) => {
    const row = stages[stage];
    if (row === undefined) return `| ${stage} | pending | — |`;
    return `| ${stage} | ${row.status} | ${row.outputs.join(";") || "—"} |`;
  });
  const batchRows = batches.length === 0
    ? ["| — | — | — | — |"]
    : batches.map((batch) => `| ${batch.id} | ${batch.scope} | ${batch.status} | ${batch.output} |`);
  return [
    "# 融合进度",
    "",
    "- schema_version: 1",
    "",
    PROGRESS_START,
    "## 融合运行状态",
    "",
    "- 最终状态：pending",
    `- 输入书：${books.join("、")}`,
    "",
    "### 阶段状态",
    "| 阶段 | 状态 | 产物 |",
    "|---|---|---|",
    ...stageRows,
    "",
    "### 批次状态",
    "| 批次ID | 范围 | 状态 | 产物 |",
    "|---|---|---|---|",
    ...batchRows,
    PROGRESS_END,
    ""
  ].join("\n");
}

function parseProgress(text) {
  const start = text.indexOf(PROGRESS_START);
  const end = text.indexOf(PROGRESS_END);
  if (start === -1 || end === -1 || end <= start) return undefined;
  const body = text.slice(start, end);
  const stages = {};
  for (const stage of STAGE_IDS) {
    const match = new RegExp(`^\\|\\s*${stage}\\s*\\|\\s*(\\S+)\\s*\\|\\s*(.*?)\\s*\\|$`, "mu").exec(body);
    if (match !== null) stages[stage] = { status: match[1], outputs: match[2] === "—" ? [] : match[2].split(";").filter((item) => item !== "") };
  }
  const booksLine = /- 输入书：(.+)$/mu.exec(body);
  const books = booksLine === null ? [] : booksLine[1].split("、").map((item) => item.trim()).filter((item) => item !== "");
  const batches = [];
  const batchSection = body.split("### 批次状态")[1];
  if (batchSection !== undefined) {
    for (const line of batchSection.split("\n")) {
      const match = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/u.exec(line.trim());
      if (match === null || match[1] === "批次ID" || match[1].startsWith("---")) continue;
      batches.push({ id: match[1], scope: match[2], status: match[3], output: match[4] });
    }
  }
  return { books, stages, batches };
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function readJson(target) {
  const text = await readFile(target, "utf8");
  return JSON.parse(text);
}

/** Load one sidecar with a stable status/reason. */
export async function loadSidecar(root, book) {
  const sidecarPath = path.join(root, SIDECAR_ROOT, `${book}.json`);
  const relative = path.join(SIDECAR_ROOT, `${book}.json`).split(path.sep).join("/");
  if (!(await pathExists(sidecarPath))) {
    return { book, sidecarPath: relative, status: "unavailable", reason: "sidecar-missing", sidecar: undefined };
  }
  try {
    const sidecar = await readJson(sidecarPath);
    if (sidecar === null || typeof sidecar !== "object" || !Array.isArray(sidecar.entities)) {
      return { book, sidecarPath: relative, status: "unavailable", reason: "sidecar-invalid", sidecar: undefined };
    }
    if (sidecar.schemaVersion !== 1) {
      return { book, sidecarPath: relative, status: "stale", reason: `schema-${String(sidecar.schemaVersion ?? 0)}`, sidecar: undefined };
    }
    return { book, sidecarPath: relative, status: "ok", sidecar };
  } catch {
    return { book, sidecarPath: relative, status: "unavailable", reason: "sidecar-unreadable", sidecar: undefined };
  }
}

async function writeIfChanged(target, content) {
  if (await pathExists(target)) {
    const existing = await readFile(target, "utf8");
    if (existing === content) return false;
  }
  await writeFile(target, content, "utf8");
  return true;
}

export function slugify(value) {
  const cleaned = String(value ?? "")
    .replace(/[\\/:*?"<>|]/gu, "")
    .replace(/\s+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return cleaned === "" ? "新书" : cleaned;
}

/** Run the deterministic comparison and write artifacts (or report a dry run). */
export async function compare({ root, books, slug, dryRun = false }) {
  if (books.length < 2) {
    return { ok: false, code: 2, error: "fusion_requires_two_books" };
  }
  const sources = [];
  for (const book of books) sources.push(await loadSidecar(root, book));
  const usable = sources.filter((source) => source.status === "ok");
  if (usable.length < 2) {
    return {
      ok: false,
      code: 3,
      error: "no_usable_sidecars",
      sources: sources.map(({ book, status, reason }) => ({ book, status, ...(reason === undefined ? {} : { reason }) }))
    };
  }
  const conflicts = buildConflicts(sources);
  const tables = renderTables(sources, conflicts);
  const outputDir = path.join(root, FUSION_ROOT, slug);
  const files = {
    "冲突清单.json": renderConflictDocument(sources, conflicts),
    ...Object.fromEntries(tables),
    "_progress.md": renderProgress({
      books,
      slug,
      stages: { phase2: { status: "completed", outputs: ["冲突清单.json", ...tables.keys()] } },
      batches: []
    })
  };
  const planPath = path.join(outputDir, "融合计划.md");
  if (!(await pathExists(planPath))) files["融合计划.md"] = planTemplate(books, slug);
  if (!dryRun) {
    await mkdir(outputDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      await writeFile(path.join(outputDir, name), content, "utf8");
    }
  }
  return {
    ok: true,
    code: 0,
    slug,
    outputDir: path.join(FUSION_ROOT, slug).split(path.sep).join("/"),
    written: Object.keys(files).sort(),
    dryRun,
    sources: sources.map(({ book, status, reason }) => ({ book, status, ...(reason === undefined ? {} : { reason }) })),
    conflicts: conflicts.length,
    byKind: Object.fromEntries(KIND_ORDER.map((kind) => [kind, conflicts.filter((conflict) => conflict.kind === kind).length]))
  };
}

/** Mark a phase completed in the managed progress region. */
export async function markPhase({ root, slug, phase, outputs = [] }) {
  const outputDir = path.join(root, FUSION_ROOT, slug);
  const target = path.join(outputDir, "_progress.md");
  if (!(await pathExists(target))) return { ok: false, error: "fusion_progress_missing" };
  const text = await readFile(target, "utf8");
  const parsed = parseProgress(text);
  if (parsed === undefined) return { ok: false, error: "fusion_progress_unreadable" };
  const stages = { ...parsed.stages, [phase]: { status: "completed", outputs } };
  const rendered = renderProgress({ books: parsed.books, slug, stages, batches: parsed.batches });
  const managedStart = rendered.indexOf(PROGRESS_START);
  const managedEnd = rendered.indexOf(PROGRESS_END) + PROGRESS_END.length;
  const managed = rendered.slice(managedStart, managedEnd);
  const start = text.indexOf(PROGRESS_START);
  const end = text.indexOf(PROGRESS_END) + PROGRESS_END.length;
  await writeFile(target, `${text.slice(0, start)}${managed}${text.slice(end)}`, "utf8");
  return { ok: true, phase, status: "completed" };
}

/** Read the managed progress state. */
export async function status({ root, slug }) {
  const target = path.join(root, FUSION_ROOT, slug, "_progress.md");
  if (!(await pathExists(target))) return { ok: false, error: "fusion_progress_missing" };
  const parsed = parseProgress(await readFile(target, "utf8"));
  if (parsed === undefined) return { ok: false, error: "fusion_progress_unreadable" };
  return { ok: true, slug, books: parsed.books, stages: parsed.stages };
}

function parseArgs(argv) {
  const raw = argv.slice(2);
  const first = raw[0] ?? "compare";
  const command = first.startsWith("-") ? "compare" : first;
  const rest = first.startsWith("-") ? raw : raw.slice(1);
  const args = { command, books: [], outputs: [] };
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (flag === "--root") { args.root = value; index += 1; }
    else if (flag === "--books") { args.books = String(value ?? "").split(",").map((item) => item.trim()).filter((item) => item !== ""); index += 1; }
    else if (flag === "--slug") { args.slug = value; index += 1; }
    else if (flag === "--phase") { args.phase = value; index += 1; }
    else if (flag === "--outputs") { args.outputs = String(value ?? "").split(",").map((item) => item.trim()).filter((item) => item !== ""); index += 1; }
    else if (flag === "--dry-run") { args.dryRun = true; }
    else if (flag === "--json") { args.json = true; }
    else if (flag === "--help" || flag === "-h") { args.help = true; }
  }
  return args;
}

function usage() {
  return [
    "Usage:",
    "  node fusion_compare.mjs compare --root <workspace> --books \"书名A,书名B\" [--slug <新书slug>] [--dry-run] [--json]",
    "  node fusion_compare.mjs mark --root <workspace> --slug <slug> --phase phase2|phase3|phase4|phase5 [--outputs a.md,b.md]",
    "  node fusion_compare.mjs status --root <workspace> --slug <slug> [--json]",
    "",
    "Writes only inside 融合/{slug}/. Never touches 拆文库/ or .oh-story/."
  ].join("\n");
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.help || args.command === "help") {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  if (args.root === undefined) {
    process.stderr.write(`--root is required\n${usage()}\n`);
    return 1;
  }
  if (args.command === "compare") {
    const slug = slugify(args.slug ?? args.books.join("-"));
    const result = await compare({ root: args.root, books: args.books, slug, dryRun: args.dryRun === true });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.code ?? (result.ok ? 0 : 1);
  }
  if (args.command === "mark") {
    if (args.slug === undefined || args.phase === undefined) {
      process.stderr.write(`--slug and --phase are required\n${usage()}\n`);
      return 1;
    }
    const result = await markPhase({ root: args.root, slug: args.slug, phase: args.phase, outputs: args.outputs });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.ok ? 0 : 1;
  }
  if (args.command === "status") {
    if (args.slug === undefined) {
      process.stderr.write(`--slug is required\n${usage()}\n`);
      return 1;
    }
    const result = await status({ root: args.root, slug: args.slug });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return result.ok ? 0 : 1;
  }
  process.stderr.write(`unknown command: ${args.command}\n${usage()}\n`);
  return 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, "$1"))) {
  main(process.argv).then((code) => { process.exitCode = code; }).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
