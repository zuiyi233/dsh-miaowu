/**
 * 派生创作索引：把拆文、质量、对标、正文、追踪、审阅的现有文件汇总成一张只读视图。
 * 不新建事实、不写文件；每次请求按需重建，坏文件跳过并在 warnings 说明。
 */
import { createHash } from "node:crypto";
import type { FsTarget } from "@deepseek-ai/dsh-fs";
import type { WorkspaceRealm } from "../workspace-route.js";
import { latestPipelineSummary } from "./chapter-pipeline.js";
import {
  CREATIVE_INDEX_SCHEMA_VERSION,
  type CreativeIndexBenchmark,
  type CreativeIndexBook,
  type CreativeIndexPayload,
  type CreativeIndexQuality
} from "./creative-index-contract.js";

const LIBRARY_DIR = "拆文库";
const MAX_READ = 512 * 1024;
const MAX_WALK_FILES = 400;
const STAGES = ["stage1", "stage2", "stage3", "stage4", "stage5", "stage6"];

function targetOf(realm: WorkspaceRealm, path: string): Promise<FsTarget> {
  return realm.fs.resolve(path, { cwd: realm.cwd });
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await targetOf(realm, path);
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, MAX_READ);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function listEntries(realm: WorkspaceRealm, path: string): Promise<{ name: string; type: "file" | "directory" }[]> {
  try {
    const target = await targetOf(realm, path);
    if (!realm.fs.contains(realm.root, target)) return [];
    const entries = await realm.fs.listDir(target);
    return entries.map((entry) => ({ name: entry.name, type: entry.type === "directory" ? "directory" as const : "file" as const }));
  } catch {
    return [];
  }
}

async function existsDir(realm: WorkspaceRealm, path: string): Promise<boolean> {
  try {
    const target = await targetOf(realm, path);
    if (!realm.fs.contains(realm.root, target)) return false;
    const info = await realm.fs.stat(target);
    return info !== undefined && info.type === "directory";
  } catch {
    return false;
  }
}

async function walkFiles(realm: WorkspaceRealm, directory: string, depth: number, out: string[] = []): Promise<string[]> {
  if (depth < 0 || out.length >= MAX_WALK_FILES) return out;
  for (const entry of await listEntries(realm, directory)) {
    const path = `${directory}/${entry.name}`;
    if (entry.type === "directory") await walkFiles(realm, path, depth - 1, out);
    else out.push(path);
    if (out.length >= MAX_WALK_FILES) break;
  }
  return out;
}

function parseStages(progress: string | null): number {
  if (!progress) return 0;
  const map = new Map<string, string>();
  for (const line of progress.split(/\r?\n/u)) {
    const match = line.match(/^\|\s*(stage\d)\s*\|\s*([^|]+?)\s*\|/u);
    if (match) map.set(match[1] ?? "", (match[2] ?? "").trim());
  }
  return STAGES.filter((stage) => map.get(stage) === "completed").length;
}

function chapterOrdinal(name: string): number | null {
  const match = name.match(/第\s*(\d+)\s*章/u);
  return match ? Number(match[1]) : null;
}

async function loadQualityMap(realm: WorkspaceRealm): Promise<Map<string, CreativeIndexQuality>> {
  const map = new Map<string, CreativeIndexQuality>();
  const text = await readText(realm, ".oh-story/analysis-quality/质量分.json");
  if (text === null) return map;
  try {
    const payload = JSON.parse(text) as { books?: unknown };
    if (!Array.isArray(payload.books)) return map;
    for (const item of payload.books) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.name !== "string" || typeof record.score !== "number") continue;
      map.set(record.name, {
        score: record.score,
        modelScore: typeof record.modelScore === "number" ? record.modelScore : null,
        source: typeof record.scoreSource === "string" ? record.scoreSource : "structure"
      });
    }
  } catch {
    // 坏质量分不阻塞索引。
  }
  return map;
}

/** 与 benchmark_recommend 的 semanticBasis 同口径：六个产物文件 + 索引章数。 */
/** 与 benchmark_recommend.mjs 的 semanticBasis 保持同口径；加拆文产物时两处一起改。 */
const BOOK_BASIS_FILES = ["概要.md", "拆文报告.md", "文风.md", "_progress.md", "剧情/情绪模块.md", "剧情/节奏.md"] as const;
const BOOK_BASIS_INDEX = "chapter_index.csv";

async function bookBasis(realm: WorkspaceRealm, prefix: string): Promise<string> {
  const files = BOOK_BASIS_FILES;
  const texts: string[] = [];
  for (const file of files) {
    const text = await readText(realm, `${prefix}/${file}`);
    texts.push(text === null ? "" : stripBom(text));
  }
  const csv = await readText(realm, `${prefix}/${BOOK_BASIS_INDEX}`);
  const newline = String.fromCharCode(10);
  const carriage = String.fromCharCode(13);
  const rows = csv === null ? [] : stripBom(csv).split(newline).map((line) => line.endsWith(carriage) ? line.slice(0, -1) : line);
  const lines = rows.filter((line) => line.trim() !== "");
  texts.push(String(Math.max(0, lines.length - 1)));
  return createHash("sha256").update(texts.join(newline)).digest("hex").slice(0, 16);
}

async function loadBenchmarkMap(realm: WorkspaceRealm, warnings: string[]): Promise<Map<string, CreativeIndexBenchmark & { readonly recordedBasis: string | null }>> {
  const map = new Map<string, CreativeIndexBenchmark & { readonly recordedBasis: string | null }>();
  for (const path of await walkFiles(realm, ".oh-story/benchmark", 2)) {
    if (!path.endsWith("/推荐.json")) continue;
    const text = await readText(realm, path);
    if (text === null) continue;
    try {
      const payload = JSON.parse(text) as {
        pick?: { main?: unknown; secondary?: unknown };
        books?: { name?: unknown; semanticBasis?: unknown }[];
      };
      const slug = path.split("/").at(-2) ?? "";
      const main = typeof payload.pick?.main === "string" ? payload.pick.main : null;
      const secondary = Array.isArray(payload.pick?.secondary) ? payload.pick.secondary.filter((item): item is string => typeof item === "string") : [];
      const bases = new Map<string, string>();
      for (const book of Array.isArray(payload.books) ? payload.books : []) {
        if (typeof book?.name === "string" && typeof book.semanticBasis === "string") bases.set(book.name, book.semanticBasis);
      }
      if (main !== null) map.set(main, { slug, role: "main", stale: false, recordedBasis: bases.get(main) ?? null });
      for (const name of secondary) if (!map.has(name)) map.set(name, { slug, role: "secondary", stale: false, recordedBasis: bases.get(name) ?? null });
    } catch {
      warnings.push(`对标推荐损坏：${path}`);
    }
  }
  return map;
}

async function loadSemanticOpen(realm: WorkspaceRealm, warnings: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  for (const path of await walkFiles(realm, ".oh-story/semantic-review", 6)) {
    if (!path.endsWith(".json")) continue;
    const text = await readText(realm, path);
    if (text === null) continue;
    try {
      const payload = JSON.parse(text) as { target?: unknown; findings?: unknown };
      if (typeof payload.target !== "string" || !Array.isArray(payload.findings)) continue;
      const open = payload.findings.filter((finding) => {
        if (typeof finding !== "object" || finding === null) return false;
        const record = finding as { dismissed?: unknown; status?: unknown };
        if (record.dismissed === true) return false;
        return record.status === undefined || record.status === "open" || record.status === "regressed";
      }).length;
      const parts = payload.target.split("/");
      const marker = parts.indexOf("正文") >= 0 ? parts.indexOf("正文") : parts.indexOf("大纲");
      const book = marker > 0 ? parts.slice(0, marker).join("/") : "";
      map.set(book, (map.get(book) ?? 0) + open);
    } catch {
      warnings.push(`语义审阅记录损坏：${path}`);
    }
  }
  return map;
}

function semanticOpenFor(map: Map<string, number>, name: string, prefix: string): number {
  let total = 0;
  for (const [key, value] of map) {
    if (key === name || key === prefix || key.endsWith(`/${name}`)) total += value;
  }
  return total;
}

async function loadForeshadowCounts(realm: WorkspaceRealm, warnings: string[]): Promise<Map<string, { planned: number; planted: number; resolved: number }>> {
  const map = new Map<string, { planned: number; planted: number; resolved: number }>();
  const text = await readText(realm, ".oh-story/foreshadows.json");
  if (text === null) return map;
  try {
    const payload = JSON.parse(text) as { items?: unknown };
    if (!Array.isArray(payload.items)) return map;
    for (const item of payload.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const status = typeof record.status === "string" ? record.status : "planned";
      const book = typeof record.book === "string" && record.book !== ""
        ? record.book
        : typeof record.chapter === "string" && record.chapter.includes("/")
          ? record.chapter.split("/").slice(0, -2).join("/")
          : "";
      if (book === "") continue;
      const counts = map.get(book) ?? { planned: 0, planted: 0, resolved: 0 };
      if (status === "planned") counts.planned += 1;
      else if (status === "planted") counts.planted += 1;
      else if (status === "resolved") counts.resolved += 1;
      map.set(book, counts);
    }
  } catch {
    warnings.push("伏笔清单损坏：.oh-story/foreshadows.json");
  }
  return map;
}

async function loadAutoReview(realm: WorkspaceRealm, book: string): Promise<CreativeIndexBook["autoReview"]> {
  const text = await readText(realm, `.oh-story/auto-review/${book}/latest.json`);
  if (text === null) return null;
  try {
    const payload = JSON.parse(text) as {
      chapterPath?: unknown; chars?: unknown;
      foreshadowReview?: { pendingItems?: unknown }; consistency?: { findings?: unknown };
    };
    return {
      chapterPath: typeof payload.chapterPath === "string" ? payload.chapterPath : "",
      chars: typeof payload.chars === "number" ? payload.chars : 0,
      pendingForeshadows: typeof payload.foreshadowReview?.pendingItems === "number" ? payload.foreshadowReview.pendingItems : 0,
      consistencyFindings: typeof payload.consistency?.findings === "number" ? payload.consistency.findings : 0
    };
  } catch {
    return null;
  }
}

async function loadTracking(realm: WorkspaceRealm, book: string): Promise<number | null> {
  const candidates = [`${book}/追踪/_tracking-state.json`, book === "" ? "追踪/_tracking-state.json" : ""].filter(Boolean);
  for (const path of candidates) {
    const text = await readText(realm, path);
    if (text === null) continue;
    try {
      const payload = JSON.parse(text) as { last_committed_chapter?: unknown };
      if (typeof payload.last_committed_chapter === "number") return payload.last_committed_chapter;
    } catch {
      return null;
    }
  }
  return null;
}

async function summarizeBook(realm: WorkspaceRealm, name: string, layout: "library" | "workspace", deps: {
  quality: Map<string, CreativeIndexQuality>;
  benchmark: Map<string, CreativeIndexBenchmark & { readonly recordedBasis: string | null }>;
  semantic: Map<string, number>;
  foreshadows: Map<string, { planned: number; planted: number; resolved: number }>;
}): Promise<CreativeIndexBook> {
  const prefix = layout === "library" ? `${LIBRARY_DIR}/${name}` : name;
  const chapters = (await listEntries(realm, `${prefix}/正文`)).filter((entry) => entry.type === "file" && entry.name.endsWith(".md"));
  let latest: string | null = null;
  let latestOrdinal = -1;
  for (const chapter of chapters) {
    const ordinal = chapterOrdinal(chapter.name) ?? -1;
    if (ordinal > latestOrdinal) {
      latestOrdinal = ordinal;
      latest = chapter.name;
    }
  }
  const stagesCompleted = layout === "library" ? parseStages(await readText(realm, `${prefix}/_progress.md`)) : 0;
  const benchmarkEntry = deps.benchmark.get(name) ?? null;
  const benchmark = benchmarkEntry === null
    ? null
    : {
      slug: benchmarkEntry.slug,
      role: benchmarkEntry.role,
      stale: benchmarkEntry.recordedBasis !== null && layout === "library" && benchmarkEntry.recordedBasis !== await bookBasis(realm, prefix)
    };
  return {
    name,
    layout,
    chapters: chapters.length,
    latestChapter: latest,
    stagesCompleted,
    stagesTotal: layout === "library" ? STAGES.length : 0,
    quality: deps.quality.get(name) ?? null,
    benchmark,
    trackingLastCommitted: await loadTracking(realm, layout === "library" ? `${LIBRARY_DIR}/${name}` : name),
    foreshadows: deps.foreshadows.get(name) ?? deps.foreshadows.get(prefix) ?? { planned: 0, planted: 0, resolved: 0 },
    semanticOpen: semanticOpenFor(deps.semantic, name, prefix),
    pipeline: await latestPipelineSummary(realm, prefix),
    gateStatus: "unknown",
    gateReasons: 0,
    autoReview: await loadAutoReview(realm, prefix)
  };
}

async function withGateStatus(realm: WorkspaceRealm, book: CreativeIndexBook): Promise<CreativeIndexBook> {
  const chapter = book.latestChapter === null ? null : chapterOrdinal(book.latestChapter);
  // 拆文库里的样书不参与写作收尾门禁；没有追踪的书也无从判断“本章能否标完成”。
  if (chapter === null || book.trackingLastCommitted === null) return { ...book, gateStatus: "unknown", gateReasons: 0 };
  try {
    const { buildChapterGate } = await import("./chapter-gate.js");
    const path = book.layout === "library" ? `${LIBRARY_DIR}/${book.name}` : book.name;
    const gate = await buildChapterGate(realm, { book: path, chapter }, { skipBenchmark: true });
    const stale = book.benchmark?.stale === true;
    const status = gate.status === "pass" && stale ? "warn" : gate.status;
    return { ...book, gateStatus: status, gateReasons: gate.reasons.length + (stale && gate.status === "pass" ? 1 : 0) };
  } catch (error) {
    console.error("[oh-story-index] 门禁状态读取失败:", error);
    return { ...book, gateStatus: "unknown", gateReasons: 0 };
  }
}

export async function buildCreativeIndex(realm: WorkspaceRealm): Promise<CreativeIndexPayload> {
  const warnings: string[] = [];
  const library = (await listEntries(realm, LIBRARY_DIR)).filter((entry) => entry.type === "directory").map((entry) => entry.name).sort();
  const workspace: string[] = [];
  for (const entry of await listEntries(realm, ".")) {
    if (entry.type !== "directory" || entry.name.startsWith(".") || entry.name === LIBRARY_DIR) continue;
    if (workspace.length >= 40) break;
    if (await existsDir(realm, `${entry.name}/正文`) || await existsDir(realm, `${entry.name}/设定`) || await existsDir(realm, `${entry.name}/大纲`)) {
      workspace.push(entry.name);
    }
  }
  const deps = {
    quality: await loadQualityMap(realm),
    benchmark: await loadBenchmarkMap(realm, warnings),
    semantic: await loadSemanticOpen(realm, warnings),
    foreshadows: await loadForeshadowCounts(realm, warnings)
  };
  const books: CreativeIndexBook[] = [];
  for (const name of library) books.push(await summarizeBook(realm, name, "library", deps));
  for (const name of workspace) books.push(await summarizeBook(realm, name, "workspace", deps));
  const gated: CreativeIndexBook[] = [];
  for (const book of books) gated.push(await withGateStatus(realm, book));
  const totals = {
    books: books.length,
    chapters: books.reduce((sum, book) => sum + book.chapters, 0),
    openReviews: books.reduce((sum, book) => sum + book.semanticOpen, 0)
  };
  return {
    schemaVersion: CREATIVE_INDEX_SCHEMA_VERSION,
    builtAt: new Date().toISOString(),
    books: gated,
    totals,
    warnings
  };
}
