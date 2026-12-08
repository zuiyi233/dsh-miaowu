/**
 * 写后自动记录（auto-review）：章节保存后记录本章指标与一致性摘要，并挂起一次
 * 语义伏笔核对；核对由调用模型通过 `oh_story_foreshadow_review` 提交，插件只做
 * 证据原文校验与落盘，不用标题/关键词猜测命中。
 *
 * 设计边界：只写 `.oh-story/auto-review/`，不改 `foreshadows.json`、不回滚正文；
 * 模型提交的命中只是「候选」，作者确认后才落库。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { onWorkspaceWrite } from "./registry.js";
import { refreshChapterPipeline } from "./chapter-pipeline.js";
import { checkConsistency } from "./consistency.js";
import type { ConsistencyReport } from "./consistency-contract.js";

export const AUTO_REVIEW_DIR = ".oh-story/auto-review";
export const AUTO_REVIEW_SCHEMA_VERSION = 1;
const MAX_CONTENT = 2 * 1024 * 1024;

export interface ForeshadowCandidate {
  readonly id: string;
  readonly title: string;
  readonly kind: "planted" | "echoed";
  readonly evidence: string;
  readonly line: number;
  readonly confidence?: string | undefined;
  readonly note?: string | undefined;
}

export interface ForeshadowReviewState {
  readonly status: "pending" | "submitted";
  readonly pendingItems: number;
  readonly checked?: number | undefined;
  readonly absent?: number | undefined;
  readonly submittedAt?: string | undefined;
}

export interface ConsistencySummary {
  readonly findings: number;
  readonly byLevel: Readonly<Record<string, number>>;
  readonly top: readonly { readonly rule: string; readonly level: string; readonly message: string }[];
}

export interface AutoReviewRecord {
  readonly schemaVersion: number;
  readonly chapterPath: string;
  readonly chars: number;
  readonly paragraphMedian: number;
  readonly dialogueRatio: number;
  readonly foreshadowCandidates: readonly ForeshadowCandidate[];
  readonly foreshadowReview: ForeshadowReviewState;
  readonly consistency: ConsistencySummary | null;
  readonly warnings: readonly string[];
}

function isChapterPath(path: string): boolean {
  return /(^|\/)正文\/[^/]+\.md$/u.test(path);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function summarizeConsistency(report: ConsistencyReport | null): ConsistencySummary | null {
  if (!report || report.findings.length === 0) return report ? { findings: 0, byLevel: {}, top: [] } : null;
  const byLevel: Record<string, number> = {};
  for (const finding of report.findings) byLevel[finding.level] = (byLevel[finding.level] ?? 0) + 1;
  return {
    findings: report.findings.length,
    byLevel,
    top: report.findings.slice(0, 5).map((finding) => ({ rule: finding.rule, level: finding.level, message: finding.message }))
  };
}

/** 纯函数：从正文算本次记录；伏笔候选只接受模型提交的结果，不做关键词猜测。 */
export function buildAutoReview(
  chapterPath: string,
  content: string,
  options: {
    readonly candidates?: readonly ForeshadowCandidate[];
    readonly consistency?: ConsistencySummary | null;
    readonly foreshadowReview?: ForeshadowReviewState;
  } = {}
): AutoReviewRecord {
  const text = content.slice(0, MAX_CONTENT);
  const paragraphs = text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== "");
  const paragraphLengths = paragraphs.map((line) => (line.match(/[\u4e00-\u9fff]/gu) ?? []).length).filter((value) => value > 0);
  const chars = (text.match(/[\u4e00-\u9fff]/gu) ?? []).length;
  const quoted = [...text.matchAll(/[“「]([^”」]{1,400})[”」]/gu)].map((match) => match[1]).join("");
  const dialogueChars = (quoted.match(/[\u4e00-\u9fff]/gu) ?? []).length;
  const warnings: string[] = [];
  if (chars === 0) warnings.push("本章没有中文字符，跳过指标记录。");
  if (chars > 0 && chars < 1500) warnings.push(`本章只有 ${chars} 字，明显短于常规章节。`);
  return {
    schemaVersion: AUTO_REVIEW_SCHEMA_VERSION,
    chapterPath,
    chars,
    paragraphMedian: Math.round(median(paragraphLengths)),
    dialogueRatio: chars > 0 ? Math.round((dialogueChars / chars) * 1000) / 10 : 0,
    foreshadowCandidates: (options.candidates ?? []).slice(0, 50),
    foreshadowReview: options.foreshadowReview ?? { status: "pending", pendingItems: 0 },
    consistency: options.consistency ?? null,
    warnings
  };
}

interface ForeshadowItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly status: string;
  readonly book?: string | undefined;
  readonly plannedPayoffChapter?: string | undefined;
}

function parseForeshadowItems(text: string | null, book: string): ForeshadowItem[] {
  if (!text) return [];
  try {
    const payload = JSON.parse(text) as { items?: unknown };
    if (!Array.isArray(payload.items)) return [];
    const out: ForeshadowItem[] = [];
    for (const item of payload.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.title !== "string" || record.title.trim() === "") continue;
      if (typeof record.book === "string" && record.book !== "" && !sameBook(record.book, book)) continue;
      out.push({
        id: typeof record.id === "string" ? record.id : "",
        title: record.title.trim(),
        description: typeof record.description === "string" ? record.description : undefined,
        status: typeof record.status === "string" ? record.status : "planned",
        book: typeof record.book === "string" ? record.book : undefined,
        plannedPayoffChapter: typeof record.plannedPayoffChapter === "string" ? record.plannedPayoffChapter : undefined
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** 书目录是 正文/ 之前的所有段：`书名/正文/x` 或 `拆文库/书名/正文/x` 都成立。 */
function chapterBook(chapterPath: string): string {
  const parts = chapterPath.split("/");
  const index = parts.indexOf("正文");
  return index > 0 ? parts.slice(0, index).join("/") : "";
}

function sameBook(itemBook: string | undefined, book: string): boolean {
  if (itemBook === undefined || itemBook === "") return true;
  if (itemBook === book) return true;
  const base = book.split("/").pop() ?? book;
  return itemBook === base || book.endsWith(`/${itemBook}`);
}

/** 待模型核对的伏笔：未回收、未放弃的条目。 */
export async function pendingForeshadowItems(realm: WorkspaceRealm, chapterPath: string): Promise<ForeshadowItem[]> {
  const text = await readWorkspaceText(realm, ".oh-story/foreshadows.json");
  const book = chapterBook(chapterPath);
  return parseForeshadowItems(text, book)
    .filter((item) => item.status === "planned" || item.status === "planted")
    .slice(0, 100);
}

async function readWorkspaceText(realm: WorkspaceRealm, relative: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(relative, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, 512 * 1024);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

/** 读取伏笔清单并写一份本章记录；失败只留痕，不影响保存。 */
export async function reviewChapter(
  realm: WorkspaceRealm,
  chapterPath: string,
  content: string,
  deps: { readonly checkConsistencyFn?: typeof checkConsistency } = {}
): Promise<AutoReviewRecord | null> {
  if (!isChapterPath(chapterPath)) return null;
  if (content.length > MAX_CONTENT) return null;
  let consistency: ConsistencySummary | null = null;
  try {
    const report = await (deps.checkConsistencyFn ?? checkConsistency)(realm, { chapter: chapterPath });
    consistency = summarizeConsistency(report);
  } catch (error) {
    console.error("[oh-story-auto-review] 一致性检查失败:", error);
  }
  const pending = await pendingForeshadowItems(realm, chapterPath);
  const record = buildAutoReview(chapterPath, content, {
    consistency,
    foreshadowReview: { status: "pending", pendingItems: pending.length }
  });
  await writeAutoReviewRecord(realm, chapterPath, record);
  await refreshChapterPipeline(realm, chapterPath);
  return record;
}

async function writeAutoReviewRecord(realm: WorkspaceRealm, chapterPath: string, record: AutoReviewRecord): Promise<void> {
  const book = chapterBook(chapterPath);
  const file = `${AUTO_REVIEW_DIR}/${book || "_workspace"}/latest.json`;
  try {
    const target = await realm.fs.resolve(file, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return;
    await realm.fs.writeText(
      target,
      `${JSON.stringify(record, null, 2)}\n`,
      undefined,
      undefined,
      realm.sandboxPolicy.resolve({ session: realm.agent.session })
    );
  } catch (error) {
    console.error(`[oh-story-auto-review] 记录写入失败(${file}):`, error);
  }
}

export interface ForeshadowJudgmentInput {
  /** 伏笔 id；缺省时按 title 精确匹配清单条目。 */
  readonly id?: string | undefined;
  readonly title?: string | undefined;
  readonly kind: "planted" | "echoed" | "absent";
  /** planted/echoed 必填：本章原文的逐字引用，用于确定性校验，不接受概括。 */
  readonly evidence?: string | undefined;
  readonly note?: string | undefined;
  readonly confidence?: "high" | "medium" | "low" | undefined;
}

export interface ForeshadowJudgmentResult {
  readonly accepted: readonly ForeshadowCandidate[];
  readonly rejected: readonly { readonly id: string; readonly reason: string }[];
  readonly reviewed: number;
  readonly absent: number;
  readonly submittedPath: string;
}

const MIN_EVIDENCE_CHARS = 2;
const MAX_EVIDENCE_CHARS = 400;

function compact(text: string): string {
  return text.replace(/\s+/gu, "");
}

/** 在原文中定位证据引用：优先逐字命中，其次忽略空白后命中；返回 1-based 行号。 */
function locateEvidence(text: string, evidence: string): number | null {
  const raw = text.indexOf(evidence);
  if (raw >= 0) return text.slice(0, raw).split(/\r?\n/u).length;
  const needle = compact(evidence);
  if (needle === "") return null;
  let consumed = 0;
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    const packed = compact(line);
    if (packed.includes(needle)) return index + 1;
    consumed += packed.length;
    if (consumed > MAX_CONTENT) break;
  }
  return null;
}

/**
 * 落模型提交的语义伏笔判断。插件只校验「证据确实出现在本章」与条目存在，
 * 不判断语义；命中写成候选，仍要作者确认才改 `foreshadows.json`。
 */
export async function submitForeshadowJudgments(
  realm: WorkspaceRealm,
  chapterPath: string,
  judgments: readonly ForeshadowJudgmentInput[]
): Promise<ForeshadowJudgmentResult> {
  if (!isChapterPath(chapterPath)) throw new Error("只接受 正文/*.md 章节路径");
  if (judgments.length === 0) throw new Error("judgments 不能为空");
  if (judgments.length > 50) throw new Error("一次最多提交 50 条伏笔判断");
  const chapterText = await readWorkspaceText(realm, chapterPath);
  if (chapterText === null) throw new Error(`读不到章节：${chapterPath}`);
  const items = parseForeshadowItems(await readWorkspaceText(realm, ".oh-story/foreshadows.json"), chapterBook(chapterPath));
  const byKey = new Map<string, ForeshadowItem>();
  for (const item of items) {
    if (item.id !== "") byKey.set(`id:${item.id}`, item);
    byKey.set(`title:${item.title}`, item);
  }
  const accepted: ForeshadowCandidate[] = [];
  const rejected: { id: string; reason: string }[] = [];
  let absent = 0;
  const seen = new Set<string>();
  for (const judgment of judgments) {
    const key = judgment.id !== undefined && judgment.id !== ""
      ? `id:${judgment.id}`
      : judgment.title !== undefined && judgment.title !== ""
        ? `title:${judgment.title}`
        : "";
    const item = key === "" ? undefined : byKey.get(key);
    if (key === "" || item === undefined) {
      rejected.push({ id: judgment.id ?? judgment.title ?? "", reason: "伏笔清单里没有这个条目" });
      continue;
    }
    if (seen.has(item.id || item.title)) {
      rejected.push({ id: item.id || item.title, reason: "重复提交" });
      continue;
    }
    seen.add(item.id || item.title);
    if (judgment.kind === "absent") {
      absent += 1;
      continue;
    }
    if (judgment.kind !== "planted" && judgment.kind !== "echoed") {
      rejected.push({ id: item.id || item.title, reason: `未知 kind：${String(judgment.kind)}` });
      continue;
    }
    const evidence = judgment.evidence?.trim() ?? "";
    if (evidence === "") {
      rejected.push({ id: item.id || item.title, reason: "planted/echoed 必须附本章原文引用" });
      continue;
    }
    if (evidence.length > MAX_EVIDENCE_CHARS) {
      rejected.push({ id: item.id || item.title, reason: `证据引用超过 ${MAX_EVIDENCE_CHARS} 字` });
      continue;
    }
    if (compact(evidence).length < MIN_EVIDENCE_CHARS) {
      rejected.push({ id: item.id || item.title, reason: "证据引用太短" });
      continue;
    }
    const line = locateEvidence(chapterText, evidence);
    if (line === null) {
      rejected.push({ id: item.id || item.title, reason: "证据引用没有出现在本章原文里" });
      continue;
    }
    accepted.push({
      id: item.id,
      title: item.title,
      kind: judgment.kind,
      evidence,
      line,
      confidence: judgment.confidence,
      note: judgment.note
    });
  }
  if (accepted.length === 0 && rejected.length > 0 && absent === 0) {
    throw new Error(`没有可接受的判断：${rejected.map((item) => item.reason).join("；")}`);
  }
  const submittedAt = new Date().toISOString();
  const book = chapterBook(chapterPath) || "_workspace";
  const slug = chapterPath.split("/").pop()?.replace(/\.md$/u, "") ?? "chapter";
  const submission = {
    schemaVersion: AUTO_REVIEW_SCHEMA_VERSION,
    chapterPath,
    submittedAt,
    checked: judgments.length,
    absent,
    judgments: judgments.map((judgment) => ({ ...judgment })),
    accepted
  };
  const submissionPath = `${AUTO_REVIEW_DIR}/${book}/${slug}.json`;
  let previous: AutoReviewRecord | null = null;
  const latestPath = `${AUTO_REVIEW_DIR}/${book}/latest.json`;
  try {
    const target = await realm.fs.resolve(latestPath, { cwd: realm.cwd });
    if (realm.fs.contains(realm.root, target)) {
      const info = await realm.fs.stat(target).catch(() => undefined);
      if (info !== undefined && info.type === "file") {
        const bytes = await realm.fs.readBytes(target, undefined, 512 * 1024);
        const parsed = JSON.parse(new TextDecoder("utf-8").decode(bytes)) as AutoReviewRecord;
        if (parsed.chapterPath === chapterPath) previous = parsed;
      }
    }
  } catch {
    previous = null;
  }
  const record = previous !== null
    ? {
      ...previous,
      foreshadowCandidates: accepted,
      foreshadowReview: { status: "submitted" as const, pendingItems: 0, checked: judgments.length - absent, absent, submittedAt }
    }
    : buildAutoReview(chapterPath, chapterText, {
      candidates: accepted,
      foreshadowReview: { status: "submitted", pendingItems: 0, checked: judgments.length - absent, absent, submittedAt }
    });
  for (const [path, content] of [
    [submissionPath, `${JSON.stringify(submission, null, 2)}\n`],
    [latestPath, `${JSON.stringify(record, null, 2)}\n`]
  ] as const) {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) throw new Error(`${path} 不在工作区内`);
    await realm.fs.writeText(target, content, undefined, undefined, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
  }
  await refreshChapterPipeline(realm, chapterPath);
  return { accepted, rejected, reviewed: judgments.length - absent, absent, submittedPath: submissionPath };
}

onWorkspaceWrite((event) => {
  void reviewChapter(event.realm, event.path, event.content);
});

export interface ConfirmInput {
  readonly book: string;
  readonly chapter: string;
  readonly candidates: readonly { readonly id: string; readonly title: string }[];
  readonly confirm: boolean;
}

export interface ConfirmResult {
  readonly updated: readonly string[];
  readonly skipped: readonly string[];
}

/** 作者确认后，把 auto-review 的伏笔候选落成 planted；未命中或状态不符的进 skipped。 */
export async function confirmForeshadowCandidates(realm: WorkspaceRealm, input: ConfirmInput): Promise<ConfirmResult> {
  if (input.confirm !== true) throw new Error("写入伏笔状态需要 confirm: true");
  const text = await readWorkspaceText(realm, ".oh-story/foreshadows.json");
  if (!text) throw new Error("没有 .oh-story/foreshadows.json，先跑伏笔导入或面板登记");
  let payload: { schemaVersion?: number; items?: unknown[] };
  try {
    payload = JSON.parse(text) as { schemaVersion?: number; items?: unknown[] };
  } catch {
    throw new Error("foreshadows.json 不是合法 JSON");
  }
  const items = Array.isArray(payload.items) ? payload.items : [];
  const wanted = new Set(input.candidates.flatMap((candidate) => [candidate.id, candidate.title]).filter((value) => value !== ""));
  const updated: string[] = [];
  const skipped: string[] = [];
  const next = items.map((item) => {
    if (typeof item !== "object" || item === null) return item;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    const title = typeof record.title === "string" ? record.title : "";
    if (!wanted.has(id) && !wanted.has(title)) return item;
    if (record.status === "resolved" || record.status === "abandoned") {
      skipped.push(id || title);
      return item;
    }
    updated.push(id || title);
    return { ...record, status: "planted", chapter: input.chapter, source: "auto-review" };
  });
  if (updated.length > 0) {
    const target = await realm.fs.resolve(".oh-story/foreshadows.json", { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) throw new Error("foreshadows.json 不在工作区内");
    await realm.fs.writeText(
      target,
      `${JSON.stringify({ ...payload, schemaVersion: payload.schemaVersion ?? 1, items: next }, null, 2)}\n`,
      undefined,
      undefined,
      realm.sandboxPolicy.resolve({ session: realm.agent.session })
    );
  }
  return { updated: [...new Set(updated)], skipped: [...new Set(skipped)] };
}
