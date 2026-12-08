/**
 * 审阅管线 2.0 v1：把确定性规则与语义审阅合并成一条可排序队列。
 * 置信度来自证据锚点与出现次数；作者反馈按签名记入 `.oh-story/review-feedback.json`，
 * 后续排序降权。只读正文，反馈文件必须显式 confirm。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { checkConsistency } from "./consistency.js";
import { loadSemanticRecord } from "./semantic-finding-ledger.js";
import {
  REVIEW_FEEDBACK_FILE,
  REVIEW_FEEDBACK_REASONS,
  REVIEW_PIPELINE_SCHEMA_VERSION,
  type ReviewFeedbackReason,
  type ReviewFeedbackRecord,
  type ReviewPipelinePayload,
  type ReviewQueueItem
} from "./review-pipeline-contract.js";

const MAX_FEEDBACK_FILE = 2 * 1024 * 1024;
const MAX_FEEDBACK_RECORDS = 2000;

function signature(stage: string, category: string, message: string): string {
  return `${stage}:${category}:${message.replace(/\s+/gu, " ").trim()}`;
}

function levelBase(level: string): number {
  return level === "P1" ? 100 : level === "P2" ? 60 : 30;
}

function confidenceOf(level: string, base: number, anchorStatus: string | undefined, occurrences: number): number {
  let score = base;
  if (anchorStatus === "stale") score -= 0.4;
  else if (anchorStatus === "moved") score -= 0.05;
  else if (anchorStatus === undefined) score -= 0.05;
  if (occurrences >= 3) score += 0.05;
  return Math.max(0.05, Math.min(0.99, Math.round(score * 100) / 100));
}

async function readFeedback(realm: WorkspaceRealm): Promise<ReviewFeedbackRecord[]> {
  try {
    const target = await realm.fs.resolve(REVIEW_FEEDBACK_FILE, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    const info = await realm.fs.stat(target);
    if (info === undefined || info.type !== "file") return [];
    const raw = new TextDecoder("utf-8").decode(await realm.fs.readBytes(target, undefined, MAX_FEEDBACK_FILE));
    const value = JSON.parse(raw) as { readonly items?: unknown };
    if (!Array.isArray(value.items)) return [];
    return value.items.flatMap((entry) => {
      const record = entry as Partial<ReviewFeedbackRecord>;
      if (typeof record.key !== "string" || typeof record.book !== "string" || typeof record.category !== "string" || typeof record.at !== "string") return [];
      if (record.stage !== "rule" && record.stage !== "semantic") return [];
      if (!(REVIEW_FEEDBACK_REASONS as readonly string[]).includes(record.reason ?? "")) return [];
      return [record as ReviewFeedbackRecord];
    });
  } catch (error) {
    console.error("review pipeline: 反馈文件读取失败，按空处理", error);
    return [];
  }
}

export async function buildReviewPipeline(realm: WorkspaceRealm, input: { readonly book: string; readonly chapter?: number | undefined }): Promise<ReviewPipelinePayload> {
  const book = input.book.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  if (book === "") throw new Error("book 必须非空");
  const probe = await checkConsistency(realm);
  const requested = input.chapter === undefined ? undefined : probe.chapters.find((entry) => entry.ordinal === input.chapter);
  if (input.chapter !== undefined && requested === undefined) throw new Error(`没有找到第 ${String(input.chapter)} 章`);
  const consistency = await checkConsistency(realm, requested === undefined ? {} : { chapter: requested.path });
  const chapterPath = consistency.chapter?.path ?? null;
  let semanticFindings: readonly {
    readonly fingerprint: string;
    readonly level: "P1" | "P2" | "P3";
    readonly category: string;
    readonly message: string;
    readonly evidence: string;
    readonly line: number;
    readonly status: string;
    readonly occurrences: number;
    readonly anchorStatus?: string | undefined;
    readonly anchorPath?: string | undefined;
  }[] = [];
  if (chapterPath !== null) {
    try {
      const record = await loadSemanticRecord(realm, "consistency", chapterPath);
      semanticFindings = record?.findings.filter((finding) => finding.status === "open" || finding.status === "regressed") ?? [];
    } catch (error) {
      console.error("review pipeline: 语义审阅记录读取失败，按空处理", error);
    }
  }
  const feedback = await readFeedback(realm);
  const feedbackByKey = new Map(feedback.filter((record) => record.book === book).map((record) => [record.key, record]));
  const items: ReviewQueueItem[] = [];
  for (const finding of consistency.findings) {
    const key = signature("rule", finding.rule, finding.message);
    const record = feedbackByKey.get(key);
    const confidence = confidenceOf(finding.level, finding.level === "P1" ? 0.85 : 0.7, "current", 1);
    items.push({
      key,
      stage: "rule",
      level: finding.level,
      category: finding.rule,
      message: finding.message,
      evidence: finding.evidence.map((entry) => ({ path: entry.path, line: entry.line, text: entry.text })),
      confidence,
      priority: levelBase(finding.level) + confidence * 20 - (record === undefined ? 0 : 50),
      occurrences: 1,
      feedback: record === undefined ? undefined : { reason: record.reason, note: record.note, at: record.at }
    });
  }
  for (const finding of semanticFindings) {
    const key = signature("semantic", finding.category, finding.message);
    const record = feedbackByKey.get(key);
    const confidence = confidenceOf(finding.level, finding.level === "P1" ? 0.9 : finding.level === "P2" ? 0.78 : 0.62, finding.anchorStatus, finding.occurrences);
    items.push({
      key,
      stage: "semantic",
      level: finding.level,
      category: finding.category,
      message: finding.message,
      evidence: [{ path: finding.anchorPath ?? chapterPath ?? book, line: finding.line, text: finding.evidence }],
      confidence,
      priority: levelBase(finding.level) + confidence * 20 + Math.min(10, finding.occurrences) * 2 - (record === undefined ? 0 : 50),
      occurrences: finding.occurrences,
      anchorStatus: finding.anchorStatus,
      feedback: record === undefined ? undefined : { reason: record.reason, note: record.note, at: record.at }
    });
  }
  const deduped = new Map<string, ReviewQueueItem>();
  for (const item of items) {
    const existing = deduped.get(item.key);
    if (existing === undefined || item.priority > existing.priority) deduped.set(item.key, item);
  }
  const sorted = [...deduped.values()].sort((left, right) => right.priority - left.priority || left.key.localeCompare(right.key));
  return {
    schemaVersion: REVIEW_PIPELINE_SCHEMA_VERSION,
    builtAt: new Date().toISOString(),
    book,
    chapterPath,
    stageCounts: { rule: sorted.filter((item) => item.stage === "rule").length, semantic: sorted.filter((item) => item.stage === "semantic").length },
    items: sorted,
    feedbackCount: feedback.filter((record) => record.book === book).length,
    skipped: consistency.skipped,
    note: "置信度按证据锚点与出现次数估算；作者反馈只调整排序，不删除审阅记录。"
  };
}

export async function recordReviewFeedback(realm: WorkspaceRealm, input: {
  readonly book: string;
  readonly chapter?: number | undefined;
  readonly key: string;
  readonly reason: string;
  readonly note?: string | undefined;
  readonly confirm: boolean;
}): Promise<ReviewFeedbackRecord> {
  if (input.confirm !== true) throw new Error("登记审阅反馈需要 confirm: true");
  if (!(REVIEW_FEEDBACK_REASONS as readonly string[]).includes(input.reason)) throw new Error("反馈原因必须是 false-positive / wont-fix / style / deferred");
  const pipeline = await buildReviewPipeline(realm, { book: input.book, chapter: input.chapter });
  const item = pipeline.items.find((entry) => entry.key === input.key);
  if (item === undefined) throw new Error("当前审阅队列里没有这个 finding");
  const note = (input.note ?? "").trim().slice(0, 300) || undefined;
  const record: ReviewFeedbackRecord = {
    key: item.key,
    book: pipeline.book,
    chapterPath: pipeline.chapterPath,
    stage: item.stage,
    category: item.category,
    reason: input.reason as ReviewFeedbackReason,
    note,
    at: new Date().toISOString()
  };
  const existing = (await readFeedback(realm)).filter((entry) => !(entry.book === record.book && entry.key === record.key));
  const items = [record, ...existing].slice(0, MAX_FEEDBACK_RECORDS);
  const target = await realm.fs.resolve(REVIEW_FEEDBACK_FILE, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error(`${REVIEW_FEEDBACK_FILE} 不在工作区内`);
  await realm.fs.writeText(
    target,
    `${JSON.stringify({ schemaVersion: REVIEW_PIPELINE_SCHEMA_VERSION, items }, null, 2)}\n`,
    undefined,
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session })
  );
  return record;
}
