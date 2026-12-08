/**
 * 语义 finding 的档案层：记录跨次审阅的生命周期（待处理 / 待验证 / 已修复 / 复发 / 已忽略）。
 *
 * 审阅提交按 fingerprint 合并而不是整表覆盖；候选应用后回写 fixed，下一次审阅缺席
 * 才升为 verified，重新出现则降为 regressed。这里只碰 `.oh-story/semantic-review/`，
 * 不改目标正文，也不依赖任务或面板模块，供审阅服务与任务应用共用。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import {
  SEMANTIC_REVIEW_KINDS,
  SEMANTIC_REVIEW_SCHEMA_VERSION,
  SEMANTIC_REVIEW_STATUSES,
  type SemanticReviewFinding,
  type SemanticReviewKind,
  type SemanticReviewRecord,
  type SemanticReviewStatus
} from "./semantic-review-contract.js";

export const SEMANTIC_REVIEW_DIR = ".oh-story/semantic-review";

export type AcceptedSemanticFinding = Omit<SemanticReviewFinding, "status" | "firstSeenAt" | "lastSeenAt" | "occurrences">;
const MAX_RECORD_BYTES = 512 * 1024;
const MAX_VERIFIED_KEPT = 50;

const STATUSES = new Set<string>(SEMANTIC_REVIEW_STATUSES);

function compact(value: string): string {
  return value.replace(/\s+/gu, "");
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function isKind(value: unknown): value is SemanticReviewKind {
  return typeof value === "string" && (SEMANTIC_REVIEW_KINDS as readonly string[]).includes(value);
}

export function isSemanticStatus(value: unknown): value is SemanticReviewStatus {
  return typeof value === "string" && STATUSES.has(value);
}

export function semanticReviewPath(kind: SemanticReviewKind, target: string): string {
  return `${SEMANTIC_REVIEW_DIR}/${kind}/${target.replace(/\.md$/u, "")}.json`;
}

/** 兼容 schema v1 记录：旧 finding 只有 dismissed，没有 status / 时间 / 次数。 */
export function normalizeSemanticFinding(raw: unknown, fallbackAt: string): SemanticReviewFinding | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const fingerprint = asString(record.fingerprint);
  const level = record.level;
  const evidence = asString(record.evidence);
  if (fingerprint === "" || evidence === "" || (level !== "P1" && level !== "P2" && level !== "P3")) return null;
  const dismissed = record.dismissed === true;
  const status: SemanticReviewStatus = isSemanticStatus(record.status)
    ? record.status
    : dismissed
      ? "dismissed"
      : "open";
  return {
    fingerprint,
    level,
    category: asString(record.category),
    message: asString(record.message),
    evidence,
    line: typeof record.line === "number" && Number.isFinite(record.line) ? record.line : 0,
    suggestion: optionalString(record.suggestion),
    dismissed: status === "dismissed",
    status,
    firstSeenAt: optionalString(record.firstSeenAt) ?? fallbackAt,
    lastSeenAt: optionalString(record.lastSeenAt) ?? fallbackAt,
    occurrences: positiveInt(record.occurrences, 1),
    candidateId: optionalString(record.candidateId),
    resolvedAt: optionalString(record.resolvedAt),
    anchorHash: optionalString(record.anchorHash),
    anchorPath: optionalString(record.anchorPath),
    anchorStatus: record.anchorStatus === "moved" || record.anchorStatus === "stale" ? record.anchorStatus : record.anchorStatus === "current" ? "current" : undefined
  };
}

export function normalizeSemanticRecord(raw: unknown): SemanticReviewRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (!isKind(record.kind)) return null;
  const target = asString(record.target);
  if (target === "") return null;
  const submittedAt = asString(record.submittedAt);
  const fallbackAt = submittedAt === "" ? new Date(0).toISOString() : submittedAt;
  const findings = Array.isArray(record.findings)
    ? record.findings.map((finding) => normalizeSemanticFinding(finding, fallbackAt)).filter((finding): finding is SemanticReviewFinding => finding !== null)
    : [];
  return {
    schemaVersion: SEMANTIC_REVIEW_SCHEMA_VERSION,
    kind: record.kind,
    target,
    submittedAt: fallbackAt,
    findings
  };
}

function pruneFindings(findings: readonly SemanticReviewFinding[]): SemanticReviewFinding[] {
  const verified = findings
    .filter((finding) => finding.status === "verified")
    .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt));
  const keptVerified = new Set(verified.slice(0, MAX_VERIFIED_KEPT).map((finding) => finding.fingerprint));
  return findings.filter((finding) => finding.status !== "verified" || keptVerified.has(finding.fingerprint));
}

/**
 * 把一次新提交合并进旧档案：
 * - 再次出现：open/regressed 保持，fixed/verified 降为 regressed，dismissed 保持忽略；
 * - 本次缺席：open/regressed 升为 fixed（待验证），fixed 升为 verified（连续两次缺席）；
 * - 已忽略项既不因缺席升级，也不因再次出现被唤醒。
 */
export function mergeSemanticFindings(
  previous: SemanticReviewRecord | null,
  accepted: readonly AcceptedSemanticFinding[],
  now: string
): SemanticReviewFinding[] {
  const previousByFingerprint = new Map((previous?.findings ?? []).map((finding) => [finding.fingerprint, finding]));
  const matched = new Set<string>();
  const merged: SemanticReviewFinding[] = [];
  for (const finding of accepted) {
    const before = previousByFingerprint.get(finding.fingerprint)
      ?? (previous?.findings ?? []).find((item) =>
        !matched.has(item.fingerprint)
        && item.category.trim() === finding.category.trim()
        && compact(item.evidence) === compact(finding.evidence)
      );
    if (before !== undefined) matched.add(before.fingerprint);
    if (before === undefined) {
      merged.push({
        ...finding,
        fingerprint: finding.fingerprint,
        dismissed: false,
        status: "open",
        firstSeenAt: now,
        lastSeenAt: now,
        occurrences: 1,
        candidateId: undefined,
        resolvedAt: undefined
      });
      continue;
    }
    const status: SemanticReviewStatus = before.status === "dismissed"
      ? "dismissed"
      : before.status === "fixed" || before.status === "verified"
        ? "regressed"
        : before.status === "regressed"
          ? "regressed"
          : "open";
    merged.push({
      ...finding,
      fingerprint: finding.fingerprint,
      dismissed: status === "dismissed",
      status,
      firstSeenAt: before.firstSeenAt,
      lastSeenAt: now,
      occurrences: before.occurrences + 1,
      candidateId: before.candidateId,
      resolvedAt: status === "regressed" ? undefined : before.resolvedAt
    });
  }
  for (const before of previous?.findings ?? []) {
    if (matched.has(before.fingerprint)) continue;
    if (before.status === "dismissed" || before.status === "verified") {
      merged.push(before);
      continue;
    }
    if (before.status === "fixed") {
      merged.push({ ...before, status: "verified" });
      continue;
    }
    merged.push({ ...before, status: "fixed", resolvedAt: now });
  }
  return pruneFindings(merged);
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, MAX_RECORD_BYTES);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function writeText(realm: WorkspaceRealm, path: string, content: string): Promise<void> {
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error(`${path} 不在工作区内`);
  await realm.fs.writeText(target, content, undefined, undefined, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
}

export async function loadSemanticRecord(
  realm: WorkspaceRealm,
  kind: SemanticReviewKind,
  target: string
): Promise<SemanticReviewRecord | null> {
  const raw = await readText(realm, semanticReviewPath(kind, target));
  if (raw === null) return null;
  try {
    return normalizeSemanticRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function saveSemanticRecord(realm: WorkspaceRealm, record: SemanticReviewRecord): Promise<void> {
  await writeText(realm, semanticReviewPath(record.kind, record.target), `${JSON.stringify(record, null, 2)}\n`);
}

export async function markSemanticFindingStaged(
  realm: WorkspaceRealm,
  input: { readonly kind: SemanticReviewKind; readonly target: string; readonly fingerprint: string; readonly candidateId: string }
): Promise<boolean> {
  const record = await loadSemanticRecord(realm, input.kind, input.target);
  if (record === null) return false;
  let changed = false;
  const findings = record.findings.map((finding) => {
    if (finding.fingerprint !== input.fingerprint) return finding;
    changed = true;
    return { ...finding, candidateId: input.candidateId };
  });
  if (!changed) return false;
  await saveSemanticRecord(realm, { ...record, findings });
  return true;
}

/** 候选被拒绝/搁置时清掉 finding 上的 candidateId，避免面板一直显示“已登记”。 */
export async function clearSemanticFindingCandidate(
  realm: WorkspaceRealm,
  candidate: { readonly kind: string; readonly target?: string | undefined; readonly payload: Record<string, unknown> }
): Promise<boolean> {
  if (candidate.kind !== "semantic-fix") return false;
  const kind = candidate.payload.kind;
  const target = asString(candidate.payload.target) === "" ? asString(candidate.target) : asString(candidate.payload.target);
  const fingerprint = asString(candidate.payload.findingFingerprint);
  if (!isKind(kind) || target === "" || fingerprint === "") return false;
  const record = await loadSemanticRecord(realm, kind, target);
  if (record === null) return false;
  let changed = false;
  const findings = record.findings.map((finding) => {
    if (finding.fingerprint !== fingerprint || finding.candidateId === undefined) return finding;
    changed = true;
    return { ...finding, candidateId: undefined };
  });
  if (!changed) return false;
  await saveSemanticRecord(realm, { ...record, findings });
  return true;
}

/**
 * 候选应用成功后把对应 finding 置为 fixed（待验证）。找不到记录或 fingerprint 时返回 false，
 * 由调用方决定是否只记日志——文件已经写入，不能因为档案回写失败把应用结果报成失败。
 */
export async function markSemanticFindingApplied(
  realm: WorkspaceRealm,
  candidate: { readonly kind: string; readonly id: string; readonly target?: string | undefined; readonly payload: Record<string, unknown> }
): Promise<boolean> {
  if (candidate.kind !== "semantic-fix") return false;
  const kind = candidate.payload.kind;
  const target = asString(candidate.payload.target) === "" ? asString(candidate.target) : asString(candidate.payload.target);
  const fingerprint = asString(candidate.payload.findingFingerprint);
  if (!isKind(kind) || target === "" || fingerprint === "") return false;
  const record = await loadSemanticRecord(realm, kind, target);
  if (record === null) return false;
  let changed = false;
  const now = new Date().toISOString();
  const findings = record.findings.map((finding) => {
    if (finding.fingerprint !== fingerprint) return finding;
    if (finding.status === "verified") return finding;
    changed = true;
    return {
      ...finding,
      status: "fixed" as const,
      dismissed: false,
      resolvedAt: now,
      candidateId: candidate.id
    };
  });
  if (!changed) return false;
  await saveSemanticRecord(realm, { ...record, findings });
  return true;
}
