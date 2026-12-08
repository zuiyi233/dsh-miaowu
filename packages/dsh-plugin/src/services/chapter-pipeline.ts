/**
 * 章节收尾链：把一次正文保存后要做的指标、规则一致性、语义复核、伏笔核对与追踪提交
 * 收成一条可推进的状态机。只写 `.oh-story/auto-review/{书}/{章}.pipeline.json`。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { onWorkspaceWrite } from "./registry.js";

export const CHAPTER_PIPELINE_SCHEMA_VERSION = 1;
const PIPELINE_ROOT = ".oh-story/auto-review";
export type PipelineStepId = "metrics" | "consistencyRules" | "semanticConsistency" | "foreshadowReview" | "trackingCommit";
export type PipelineStepStatus = "done" | "pending" | "blocked" | "skip";

export interface PipelineStep {
  readonly id: PipelineStepId;
  readonly label: string;
  readonly status: PipelineStepStatus;
  readonly detail?: string | undefined;
}

export interface ChapterPipeline {
  readonly schemaVersion: number;
  readonly chapterPath: string;
  readonly updatedAt: string;
  readonly steps: readonly PipelineStep[];
}

export interface PipelineSummary {
  readonly chapterPath: string;
  readonly open: number;
  readonly total: number;
}

const LABELS: Record<PipelineStepId, string> = {
  metrics: "写后指标",
  consistencyRules: "规则一致性",
  semanticConsistency: "语义一致性复核",
  foreshadowReview: "伏笔语义核对",
  trackingCommit: "追踪提交"
};

export function pipelineBookOf(chapterPath: string): string {
  const parts = chapterPath.split("/");
  const index = parts.indexOf("正文");
  return index > 0 ? parts.slice(0, index).join("/") : "";
}

export function pipelinePathOf(chapterPath: string): string {
  const book = pipelineBookOf(chapterPath);
  const slug = chapterPath.split("/").pop()?.replace(/\.md$/u, "") ?? "chapter";
  return `${PIPELINE_ROOT}/${book || "_workspace"}/${slug}.pipeline.json`;
}

export function chapterOrdinalOf(chapterPath: string): number | null {
  const match = chapterPath.split("/").pop()?.match(/第\s*(\d+)\s*章/u);
  return match ? Number(match[1]) : null;
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, 512 * 1024);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function readJson(realm: WorkspaceRealm, path: string): Promise<Record<string, unknown> | null> {
  const text = await readText(realm, path);
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function listNames(realm: WorkspaceRealm, path: string): Promise<string[]> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    return (await realm.fs.listDir(target)).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** 语义审阅是否有记录；有记录即视为已复核（findings 可以为 0）。 */
async function hasSemanticRecord(realm: WorkspaceRealm, chapterPath: string): Promise<boolean> {
  return await readJson(realm, `.oh-story/semantic-review/consistency/${chapterPath.replace(/\.md$/u, "")}.json`) !== null;
}

async function hasForeshadowSubmission(realm: WorkspaceRealm, chapterPath: string): Promise<boolean> {
  const book = pipelineBookOf(chapterPath);
  const slug = chapterPath.split("/").pop()?.replace(/\.md$/u, "") ?? "chapter";
  if (await readJson(realm, `${PIPELINE_ROOT}/${book}/${slug}.json`) !== null) return true;
  const latest = await readJson(realm, `${PIPELINE_ROOT}/${book}/latest.json`);
  return latest !== null && latest.chapterPath === chapterPath && (latest.foreshadowReview as { status?: unknown } | undefined)?.status === "submitted";
}

async function latestRecord(realm: WorkspaceRealm, chapterPath: string): Promise<Record<string, unknown> | null> {
  const book = pipelineBookOf(chapterPath);
  const latest = await readJson(realm, `${PIPELINE_ROOT}/${book}/latest.json`);
  return latest !== null && latest.chapterPath === chapterPath ? latest : null;
}

async function trackingLastCommitted(realm: WorkspaceRealm, chapterPath: string): Promise<number | null> {
  const book = pipelineBookOf(chapterPath);
  const state = await readJson(realm, `${book}/追踪/_tracking-state.json`);
  const value = state?.last_committed_chapter;
  return typeof value === "number" ? value : null;
}

export async function refreshChapterPipeline(realm: WorkspaceRealm, chapterPath: string): Promise<ChapterPipeline> {
  const latest = await latestRecord(realm, chapterPath);
  const ordinal = chapterOrdinalOf(chapterPath);
  const committed = await trackingLastCommitted(realm, chapterPath);
  const semanticDone = await hasSemanticRecord(realm, chapterPath);
  const foreshadowDone = await hasForeshadowSubmission(realm, chapterPath);
  const consistency = latest?.consistency as { findings?: unknown } | undefined;
  const pending = latest?.foreshadowReview as { pendingItems?: unknown } | undefined;
  const pendingItems = typeof pending?.pendingItems === "number" ? pending.pendingItems : null;

  const steps: PipelineStep[] = [
    {
      id: "metrics",
      label: LABELS.metrics,
      status: latest !== null ? "done" : "pending",
      detail: latest === null ? "还没有本章记录" : `${typeof latest.chars === "number" ? String(latest.chars) : "?"} 字`
    },
    {
      id: "consistencyRules",
      label: LABELS.consistencyRules,
      status: latest === null ? "pending" : "done",
      detail: latest === null ? "等写后记录" : `${String(typeof consistency?.findings === "number" ? consistency.findings : 0)} 条规则 finding`
    },
    {
      id: "semanticConsistency",
      label: LABELS.semanticConsistency,
      status: semanticDone ? "done" : "pending",
      detail: semanticDone ? "已有语义审阅记录" : "用 oh_story_semantic_review 提交"
    },
    {
      id: "foreshadowReview",
      label: LABELS.foreshadowReview,
      status: foreshadowDone ? "done" : pendingItems === 0 ? "skip" : "pending",
      detail: foreshadowDone ? "已有伏笔判断" : pendingItems === 0 ? "没有待核对伏笔" : `${String(pendingItems)} 条待核对`
    },
    {
      id: "trackingCommit",
      label: LABELS.trackingCommit,
      status: committed === null ? "blocked" : ordinal === null || committed >= ordinal ? "done" : "pending",
      detail: committed === null ? "没有 追踪/_tracking-state.json" : `last_committed=${String(committed)}`
    }
  ];
  const pipeline: ChapterPipeline = {
    schemaVersion: CHAPTER_PIPELINE_SCHEMA_VERSION,
    chapterPath,
    updatedAt: new Date().toISOString(),
    steps
  };
  const target = await realm.fs.resolve(pipelinePathOf(chapterPath), { cwd: realm.cwd });
  if (realm.fs.contains(realm.root, target)) {
    try {
      await realm.fs.writeText(target, `${JSON.stringify(pipeline, null, 2)}\n`, undefined, undefined, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
    } catch (error) {
      console.error(`[oh-story-pipeline] 写入失败(${pipelinePathOf(chapterPath)}):`, error);
    }
  }
  return pipeline;
}

/** 追踪状态写入后，刷新该书已有收尾链的 tracking 步。 */
export async function refreshPipelinesForBook(realm: WorkspaceRealm, book: string): Promise<void> {
  for (const name of await listNames(realm, `${PIPELINE_ROOT}/${book || "_workspace"}`)) {
    if (!name.endsWith(".pipeline.json")) continue;
    const text = await readText(realm, `${PIPELINE_ROOT}/${book || "_workspace"}/${name}`);
    if (text === null) continue;
    try {
      const pipeline = JSON.parse(text) as ChapterPipeline;
      if (typeof pipeline.chapterPath === "string") await refreshChapterPipeline(realm, pipeline.chapterPath);
    } catch {
      // 坏 pipeline 跳过。
    }
  }
}

export async function latestPipelineSummary(realm: WorkspaceRealm, book: string): Promise<PipelineSummary | null> {
  let best: ChapterPipeline | null = null;
  let bestOrdinal = -1;
  for (const name of await listNames(realm, `${PIPELINE_ROOT}/${book || "_workspace"}`)) {
    if (!name.endsWith(".pipeline.json")) continue;
    const text = await readText(realm, `${PIPELINE_ROOT}/${book || "_workspace"}/${name}`);
    if (text === null) continue;
    try {
      const pipeline = JSON.parse(text) as ChapterPipeline;
      const ordinal = chapterOrdinalOf(pipeline.chapterPath) ?? -1;
      if (ordinal > bestOrdinal) {
        bestOrdinal = ordinal;
        best = pipeline;
      }
    } catch {
      // 坏 pipeline 跳过。
    }
  }
  if (best === null) return null;
  const open = best.steps.filter((step) => step.status === "pending" || step.status === "blocked").length;
  return { chapterPath: best.chapterPath, open, total: best.steps.length };
}

onWorkspaceWrite((event) => {
  const match = /^(.*?)\/?追踪\/_tracking-state\.json$/u.exec(event.path);
  if (match === null) return;
  void refreshPipelinesForBook(event.realm, match[1] ?? "");
});
