/**
 * 关联体检：把散在各模块的信号收成一张按“严重度 × 逾期”排序的只读清单。
 * 不新造事实、不写文件；所有条目都能回到证据路径或对应面板。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { buildCreativeIndex } from "./creative-index.js";
import { loadForeshadows, overdueReminders } from "./foreshadows.js";
import { loadCandidates } from "./tasks.js";
import { listSemanticReviews, semanticBookOf } from "./semantic-review.js";
import { listThreads } from "./threads.js";
import {
  RELATION_TRIAGE_SCHEMA_VERSION,
  type RelationMetrics,
  type RelationTriageItem,
  type RelationTriagePayload,
  type TriageSeverity
} from "./relation-triage-contract.js";

const MAX_STORE_BYTES = 2 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

function toMs(value: string | number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function ageDays(at: number, now: number): number {
  return Math.max(0, Math.floor((now - at) / DAY_MS));
}

function bump(severity: TriageSeverity): TriageSeverity {
  if (severity === "P2") return "P1";
  if (severity === "P1") return "P0";
  return severity;
}

function severityOfLevel(level: string): TriageSeverity {
  return level === "P1" ? "P0" : level === "P2" ? "P1" : "P2";
}

function rank(severity: TriageSeverity): number {
  return severity === "P0" ? 0 : severity === "P1" ? 1 : severity === "P2" ? 2 : 3;
}

function ordinalOf(label: string | undefined): number | null {
  if (label === undefined) return null;
  const digits = label.match(/\d+/u)?.[0];
  return digits === undefined ? null : Number(digits);
}

function bookMatches(candidate: string, name: string): boolean {
  return candidate === name || candidate.endsWith(`/${name}`) || name.endsWith(`/${candidate}`);
}

export async function buildRelationTriage(realm: WorkspaceRealm): Promise<RelationTriagePayload> {
  const now = Date.now();
  const generatedAt = new Date(now).toISOString();
  const index = await buildCreativeIndex(realm);
  const reviews = await listSemanticReviews(realm);
  const foreshadows = await loadForeshadows(realm, MAX_STORE_BYTES);
  const threads = await listThreads(realm);
  const candidates = await loadCandidates(realm);

  const latestOf = (book: string): string | undefined =>
    index.books.find((entry) => bookMatches(book, entry.name))?.latestChapter ?? undefined;

  const items: RelationTriageItem[] = [];
  const push = (item: Omit<RelationTriageItem, "ageDays"> & { readonly at: string }): void => {
    const ms = toMs(item.at, now);
    items.push({ ...item, at: new Date(ms).toISOString(), ageDays: ageDays(ms, now) });
  };

  // 1) 未关闭的语义 finding 与失效证据
  const activeFindings = new Set<string>();
  for (const record of reviews.records) {
    const book = semanticBookOf(record.target);
    for (const finding of record.findings) {
      const isActive = finding.status === "open" || finding.status === "regressed";
      if (isActive) activeFindings.add(`${record.kind}\n${record.target}\n${finding.fingerprint}`);
      if (isActive) {
        const base = severityOfLevel(finding.level);
        push({
          id: `finding:${record.kind}:${record.target}:${finding.fingerprint}`,
          kind: finding.status === "regressed" ? "finding-regressed" : "finding-open",
          severity: finding.status === "regressed" ? bump(base) : base,
          title: `${finding.status === "regressed" ? "复发" : "待处理"} ${finding.level} ${finding.category}：${finding.message}`,
          detail: `${record.target}${finding.occurrences > 1 ? ` · 第 ${String(finding.occurrences)} 次` : ""}${finding.anchorStatus === "moved" ? " · 证据已移动" : ""}`,
          book,
          path: finding.anchorPath ?? record.target,
          line: finding.line,
          at: finding.firstSeenAt
        });
      }
      if (isActive && finding.anchorStatus === "stale") {
        push({
          id: `anchor:${record.kind}:${record.target}:${finding.fingerprint}`,
          kind: "anchor-stale",
          severity: finding.level === "P1" ? "P0" : "P1",
          title: `证据失效：${finding.category}`,
          detail: `${finding.message}（${record.target}）`,
          book,
          path: finding.anchorPath ?? record.target,
          line: finding.line,
          at: finding.lastSeenAt
        });
      }
    }
  }

  // 2) 逾期伏笔
  const paidKeys = new Set<string>();
  for (const book of index.books) {
    if (book.latestChapter === null) continue;
    for (const item of overdueReminders(foreshadows, book.latestChapter, book.name)) {
      if (paidKeys.has(item.id)) continue;
      paidKeys.add(item.id);
      const evidence = item.evidence?.[0];
      push({
        id: `foreshadow:${item.id}`,
        kind: "foreshadow-overdue",
        severity: "P1",
        title: `伏笔逾期：${item.id} ${item.title}`,
        detail: `计划 ${item.plannedPayoffChapter ?? "?"} 回收，已写到 ${book.latestChapter}`,
        book: book.name,
        path: evidence?.path,
        line: evidence?.line,
        at: new Date(item.updatedAt || now).toISOString()
      });
    }
  }

  // 3) 逾期线索与失效证据
  for (const item of threads.items) {
    if (item.status !== "open") continue;
    const latest = item.book === undefined ? undefined : latestOf(item.book);
    const planned = ordinalOf(item.plannedCloseChapter);
    const current = ordinalOf(latest);
    if (planned !== null && current !== null && planned < current) {
      const evidence = item.evidence[0];
      push({
        id: `thread:${item.id}:overdue`,
        kind: "thread-overdue",
        severity: item.importance >= 4 ? "P1" : "P2",
        title: `线索逾期：${item.title}`,
        detail: `计划 ${item.plannedCloseChapter ?? "?"} 关闭，已写到 ${latest ?? "?"}`,
        book: item.book,
        path: evidence?.resolvedPath ?? evidence?.path,
        line: evidence?.line,
        at: new Date(item.updatedAt || now).toISOString()
      });
    }
    for (const evidence of item.evidence) {
      if (evidence.status !== "stale") continue;
      push({
        id: `thread:${item.id}:stale:${evidence.path}:${String(evidence.line)}`,
        kind: "anchor-stale",
        severity: "P2",
        title: `线索证据失效：${item.title}`,
        detail: evidence.quote === "" ? evidence.path : evidence.quote,
        book: item.book,
        path: evidence.resolvedPath ?? evidence.path,
        line: evidence.line,
        at: new Date(item.updatedAt || now).toISOString()
      });
    }
  }

  // 4) 过期对标
  for (const book of index.books) {
    if (book.benchmark?.stale !== true) continue;
    push({
      id: `benchmark:${book.benchmark.slug}:${book.name}`,
      kind: "benchmark-stale",
      severity: "P2",
      title: `对标过期：${book.name}`,
      detail: `${book.benchmark.role === "main" ? "主对标" : book.benchmark.role} ${book.benchmark.slug} 的拆文依据已变化`,
      book: book.name,
      path: `.oh-story/benchmark/${book.benchmark.slug}/推荐.json`,
      line: 1,
      at: generatedAt
    });
  }

  // 5) 悬空候选
  for (const candidate of candidates) {
    if (candidate.kind !== "semantic-fix" || (candidate.status !== "proposed" && candidate.status !== "confirmed")) continue;
    const kind = typeof candidate.payload.kind === "string" ? candidate.payload.kind : "";
    const target = typeof candidate.payload.target === "string" ? candidate.payload.target : candidate.target ?? "";
    const fingerprint = typeof candidate.payload.findingFingerprint === "string" ? candidate.payload.findingFingerprint : "";
    const key = `${kind}\n${target}\n${fingerprint}`;
    if (kind !== "" && target !== "" && fingerprint !== "" && activeFindings.has(key)) continue;
    push({
      id: `candidate:${candidate.id}`,
      kind: "candidate-dangling",
      severity: "P2",
      title: `候选悬空：${candidate.title}`,
      detail: `对应的审阅项已关闭或不存在（${kind || "unknown"}）`,
      path: candidate.target,
      line: 1,
      at: new Date(candidate.createdAt).toISOString()
    });
  }

  // 6) 收尾链未闭环
  for (const book of index.books) {
    if (book.pipeline === null || book.pipeline.open <= 0) continue;
    push({
      id: `pipeline:${book.name}`,
      kind: "pipeline-open",
      severity: "P2",
      title: `收尾链未闭环：${book.name}`,
      detail: `${String(book.pipeline.open)}/${String(book.pipeline.total)} 项未完成`,
      book: book.name,
      path: book.pipeline.chapterPath,
      line: 1,
      at: generatedAt
    });
  }

  const totals: Record<TriageSeverity, number> = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const item of items) totals[item.severity] += 1;

  const findings = { total: 0, open: 0, regressed: 0, fixed: 0, verified: 0, dismissed: 0 };
  for (const record of reviews.records) {
    for (const finding of record.findings) {
      findings.total += 1;
      findings[finding.status] += 1;
    }
  }

  const threadMetrics = { open: 0, closed: 0, abandoned: 0, closedOnTime: 0, closedLate: 0 };
  for (const item of threads.items) {
    threadMetrics[item.status] += 1;
    if (item.status !== "closed") continue;
    const planned = ordinalOf(item.plannedCloseChapter);
    const closed = ordinalOf(item.closedChapter);
    if (planned === null || closed === null) continue;
    if (closed <= planned) threadMetrics.closedOnTime += 1;
    else threadMetrics.closedLate += 1;
  }

  const semanticFixCandidates = candidates.filter((candidate) => candidate.kind === "semantic-fix");
  const metrics: RelationMetrics = {
    findings,
    threads: threadMetrics,
    candidates: {
      semanticFixProposed: semanticFixCandidates.filter((candidate) => candidate.status === "proposed" || candidate.status === "confirmed").length,
      semanticFixApplied: semanticFixCandidates.filter((candidate) => candidate.status === "applied").length
    },
    benchmarks: { stale: index.books.filter((book) => book.benchmark?.stale === true).length }
  };

  items.sort((left, right) =>
    rank(left.severity) - rank(right.severity)
    || right.ageDays - left.ageDays
    || left.title.localeCompare(right.title)
  );

  return {
    schemaVersion: RELATION_TRIAGE_SCHEMA_VERSION,
    generatedAt,
    items,
    totals,
    metrics
  };
}
