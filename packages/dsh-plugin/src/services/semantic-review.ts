/**
 * 统一语义审阅：模型读材料后提交带原文证据的 findings，插件只校验证据、
 * 行号与条目格式，并把结果落到 `.oh-story/semantic-review/{kind}/` 供面板查看。
 *
 * 判断归模型，校验归脚本；规则引擎的结果不在这里覆盖，只并列展示。
 */
import { createHash } from "node:crypto";
import { checkConsistency } from "./consistency.js";
import { pendingForeshadowItems } from "./auto-review.js";
import { loadStateLedger } from "./state-ledger.js";
import { refreshChapterPipeline } from "./chapter-pipeline.js";
import { stageCandidateRecord } from "./tasks.js";
import { captureAnchor, resolveAnchor, resolveInText } from "./evidence-anchor.js";
import {
  loadSemanticRecord,
  markSemanticFindingStaged,
  mergeSemanticFindings,
  normalizeSemanticRecord,
  saveSemanticRecord,
  semanticReviewPath,
  SEMANTIC_REVIEW_DIR,
  type AcceptedSemanticFinding
} from "./semantic-finding-ledger.js";
import type { WorkspaceRealm } from "../workspace-route.js";
import {
  SEMANTIC_REVIEW_KINDS,
  SEMANTIC_REVIEW_LEVELS,
  SEMANTIC_REVIEW_SCHEMA_VERSION,
  type SemanticReviewFinding,
  type SemanticReviewKind,
  type SemanticReviewLevel,
  type SemanticReviewListPayload,
  type SemanticReviewRecord
} from "./semantic-review-contract.js";

const MAX_TARGET_BYTES = 512 * 1024;
const MAX_TARGET_CHARS = 120_000;
const MAX_MESSAGE = 500;
const MAX_CATEGORY = 40;
const MAX_EVIDENCE = 400;
const MAX_FINDINGS = 30;

export interface SemanticFindingInput {
  readonly level: SemanticReviewLevel;
  readonly category: string;
  readonly message: string;
  readonly evidence: string;
  readonly suggestion?: string | undefined;
}

export interface SemanticReviewPrepared {
  readonly kind: SemanticReviewKind;
  readonly target: string;
  readonly text: string;
  readonly contextFiles: readonly string[];
  readonly ruleFindings: readonly string[];
  readonly foreshadows: readonly { readonly id: string; readonly title: string; readonly status: string }[];
  readonly activeRules: readonly string[];
}

export interface SemanticReviewSubmitResult {
  readonly accepted: readonly SemanticReviewFinding[];
  readonly rejected: readonly { readonly message: string; readonly reason: string }[];
  readonly path: string;
}

function isKind(value: unknown): value is SemanticReviewKind {
  return typeof value === "string" && (SEMANTIC_REVIEW_KINDS as readonly string[]).includes(value);
}

function assertKind(value: unknown): SemanticReviewKind {
  if (!isKind(value)) throw new Error(`kind 只能是 ${SEMANTIC_REVIEW_KINDS.join("/")}，实际是 ${String(value)}`);
  return value;
}

function isChapter(target: string): boolean {
  return /(^|\/)正文\/[^/]+\.md$/u.test(target);
}

function isBlueprint(target: string): boolean {
  return /(^|\/)大纲\/[^/]+\.md$/u.test(target);
}

/** 目标所属的书目录：`书名/正文/x`、`拆文库/书名/大纲/x` 都取标记目录之前的前缀。 */
export function semanticBookOf(target: string): string {
  const parts = target.split("/");
  for (const marker of ["正文", "大纲"]) {
    const index = parts.indexOf(marker);
    if (index > 0) return parts.slice(0, index).join("/");
  }
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function sanitizeTarget(target: string): string {
  const normalized = target.trim().replaceAll("\\", "/").replace(/\/{2,}/gu, "/");
  if (normalized === "" || normalized.startsWith("/") || /^[A-Za-z]:/u.test(normalized) || normalized.split("/").includes("..")) {
    throw new Error("target 必须是工作区相对路径");
  }
  return normalized;
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, MAX_TARGET_BYTES);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function listNames(realm: WorkspaceRealm, path: string): Promise<string[]> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    const entries = await realm.fs.listDir(target);
    return entries.map((entry) => `${entry.name}${entry.type === "directory" ? "/" : ""}`).sort();
  } catch {
    return [];
  }
}

function compact(text: string): string {
  return text.replace(/\s+/gu, "");
}

function lineOf(text: string, evidence: string): number {
  const raw = text.indexOf(evidence);
  if (raw >= 0) return text.slice(0, raw).split(/\r?\n/u).length;
  let packed = "";
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    packed += compact(line);
    if (packed.includes(compact(evidence))) return index + 1;
  }
  return 0;
}

function fingerprintOf(kind: SemanticReviewKind, target: string, finding: SemanticFindingInput): string {
  return createHash("sha256").update(`${kind}\n${target}\n${compact(finding.category)}\n${compact(finding.evidence)}`).digest("hex").slice(0, 12);
}

function renderPrepared(prepared: SemanticReviewPrepared): string {
  const lines = [
    `<oh-story-semantic-review kind="${prepared.kind}" target="${prepared.target}">`,
    prepared.kind === "consistency"
      ? "这是本章的语义一致性复核。逐段检查：人物位置/时间线、能力与规则、已知事实是否被违反、称呼与关系是否突变。"
      : "这是蓝图的语义校验。逐章检查：核心事件与卷纲/设定是否矛盾、人物动机是否成立、爽点是否真的成立、章首钩子是否独立可读。",
    "判断原则：按语义读，不按关键词或字段是否出现来判；规则检查覆盖不到的才由你补。",
    "每条 finding 需要：level（P1 硬伤 / P2 可能问题 / P3 建议）、category、message（一句可执行的话）、evidence（目标文件里的逐字引用）。插件会校验引用确实存在。",
    "提交调用本工具 op:\"submit\"；提交只形成审阅记录，不改正文、不覆盖规则结果。",
    ...(prepared.ruleFindings.length > 0 ? ["", "规则引擎已报告（不要重复）：", ...prepared.ruleFindings.map((item) => `- ${item}`)] : []),
    ...(prepared.activeRules.length > 0
      ? ["", "设定台账里的 active 规则（逐条按语义判断正文是否绕开；正文给出明确例外或代价时不算违反）：", ...prepared.activeRules.map((item) => `- ${item}`)]
      : []),
    ...(prepared.foreshadows.length > 0 ? ["", "本章待核对伏笔：", ...prepared.foreshadows.map((item) => `- ${item.id} ${item.title}（${item.status}）`)] : []),
    ...(prepared.contextFiles.length > 0 ? ["", "可参考的工作区文件（用 read 工具自行读取）：", ...prepared.contextFiles.map((item) => `- ${item}`)] : []),
    "",
    "目标文件内容：",
    prepared.text,
    "</oh-story-semantic-review>"
  ];
  return lines.join("\n");
}

export async function prepareSemanticReview(
  realm: WorkspaceRealm,
  kindInput: unknown,
  targetInput: unknown,
  deps: { readonly checkConsistencyFn?: typeof checkConsistency } = {}
): Promise<{ prepared: SemanticReviewPrepared; message: string }> {
  const kind = assertKind(kindInput);
  const target = sanitizeTarget(asString(targetInput));
  if (kind === "consistency" && !isChapter(target)) throw new Error("consistency 的 target 必须是 正文/*.md");
  if (kind === "blueprint" && !isBlueprint(target)) throw new Error("blueprint 的 target 必须是 大纲/*.md");
  const text = await readText(realm, target);
  if (text === null) throw new Error(`读不到目标文件：${target}`);
  if (text.length > MAX_TARGET_CHARS) throw new Error(`目标文件超过 ${MAX_TARGET_CHARS} 字，先拆分再复核`);
  const book = semanticBookOf(target);
  const prefix = book === "" ? "" : `${book}/`;
  const contextFiles = [
    ...(await listNames(realm, `${prefix}设定`)).slice(0, 40).map((name) => `${prefix}设定/${name}`),
    ...(await listNames(realm, `${prefix}大纲`)).slice(0, 40).map((name) => `${prefix}大纲/${name}`),
    ...(await listNames(realm, `${prefix}追踪`)).slice(0, 20).map((name) => `${prefix}追踪/${name}`)
  ];
  const ruleFindings: string[] = [];
  const foreshadows: { id: string; title: string; status: string }[] = [];
  const activeRules: string[] = [];
  if (kind === "consistency") {
    try {
      const report = await (deps.checkConsistencyFn ?? checkConsistency)(realm, { chapter: target });
      ruleFindings.push(...report.findings.slice(0, 20).map((finding) => `${finding.level} ${finding.rule} ${finding.message}`));
    } catch (error) {
      console.error("[oh-story-semantic-review] 规则检查失败:", error);
    }
    foreshadows.push(...(await pendingForeshadowItems(realm, target)).map((item) => ({ id: item.id, title: item.title, status: item.status })));
    if (book !== "") {
      const ledger = await loadStateLedger(realm, book);
      activeRules.push(...ledger.rules.filter((rule) => rule.status === "active").slice(0, 20)
        .map((rule) => `${rule.title}（${rule.scope}）`));
    }
  }
  const prepared: SemanticReviewPrepared = { kind, target, text, contextFiles, ruleFindings, foreshadows, activeRules };
  return { prepared, message: renderPrepared(prepared) };
}

/** 单条审阅记录：只读目标自己的文件，不扫描整个目录；锚点状态随读取解析。 */
export async function readSemanticReview(
  realm: WorkspaceRealm,
  kindInput: unknown,
  targetInput: unknown
): Promise<SemanticReviewRecord | null> {
  const kind = assertKind(kindInput);
  const target = sanitizeTarget(asString(targetInput));
  const record = await loadSemanticRecord(realm, kind, target);
  return record === null ? null : resolveRecordAnchors(realm, record);
}

export async function submitSemanticReview(
  realm: WorkspaceRealm,
  kindInput: unknown,
  targetInput: unknown,
  inputs: readonly SemanticFindingInput[]
): Promise<SemanticReviewSubmitResult> {
  const kind = assertKind(kindInput);
  const target = sanitizeTarget(asString(targetInput));
  if (inputs.length === 0) throw new Error("findings 不能为空");
  if (inputs.length > MAX_FINDINGS) throw new Error(`一次最多提交 ${MAX_FINDINGS} 条 findings`);
  const text = await readText(realm, target);
  if (text === null) throw new Error(`读不到目标文件：${target}`);
  const accepted: AcceptedSemanticFinding[] = [];
  const rejected: { message: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    const level = input.level;
    const category = String(input.category ?? "").trim();
    const message = String(input.message ?? "").trim();
    const evidence = String(input.evidence ?? "").trim();
    if (!SEMANTIC_REVIEW_LEVELS.includes(level)) {
      rejected.push({ message, reason: `level 必须是 ${SEMANTIC_REVIEW_LEVELS.join("/")}` });
      continue;
    }
    if (category === "" || category.length > MAX_CATEGORY) {
      rejected.push({ message, reason: `category 必须非空且不超过 ${MAX_CATEGORY} 字` });
      continue;
    }
    if (message === "" || message.length > MAX_MESSAGE) {
      rejected.push({ message, reason: `message 必须非空且不超过 ${MAX_MESSAGE} 字` });
      continue;
    }
    if (evidence === "" || evidence.length > MAX_EVIDENCE) {
      rejected.push({ message, reason: `evidence 必须非空且不超过 ${MAX_EVIDENCE} 字` });
      continue;
    }
    const line = lineOf(text, evidence);
    if (line === 0) {
      rejected.push({ message, reason: "evidence 没有出现在目标文件里，必须逐字引用" });
      continue;
    }
    const finding: SemanticFindingInput = { level, category, message, evidence, suggestion: input.suggestion };
    const fingerprint = fingerprintOf(kind, target, finding);
    if (seen.has(fingerprint)) {
      rejected.push({ message, reason: "重复提交" });
      continue;
    }
    seen.add(fingerprint);
    const anchor = captureAnchor(text, evidence);
    accepted.push({
      fingerprint,
      level,
      category,
      message,
      evidence,
      line,
      suggestion: typeof input.suggestion === "string" && input.suggestion.trim() !== "" ? input.suggestion.trim() : undefined,
      dismissed: false,
      anchorHash: anchor.contextHash,
      anchorPath: target,
      anchorStatus: "current"
    });
  }
  if (accepted.length === 0) {
    throw new Error(`没有可接受的 findings：${rejected.map((item) => item.reason).join("；")}`);
  }
  const path = semanticReviewPath(kind, target);
  const now = new Date().toISOString();
  const previous = await loadSemanticRecord(realm, kind, target);
  const merged = mergeSemanticFindings(previous, accepted, now);
  const record: SemanticReviewRecord = {
    schemaVersion: SEMANTIC_REVIEW_SCHEMA_VERSION,
    kind,
    target,
    submittedAt: now,
    findings: merged
  };
  await saveSemanticRecord(realm, record);
  if (kind === "consistency") await refreshChapterPipeline(realm, target);
  return { accepted: merged.slice(0, accepted.length), rejected, path };
}

export async function dismissSemanticFinding(
  realm: WorkspaceRealm,
  input: { readonly kind: unknown; readonly target: unknown; readonly fingerprint: unknown; readonly confirm: unknown }
): Promise<{ readonly dismissed: boolean; readonly path: string }> {
  if (input.confirm !== true) throw new Error("忽略审阅项需要 confirm: true");
  const kind = assertKind(input.kind);
  const target = sanitizeTarget(asString(input.target));
  const fingerprint = asString(input.fingerprint);
  const path = semanticReviewPath(kind, target);
  const record = await loadSemanticRecord(realm, kind, target);
  if (record === null) throw new Error(`没有审阅记录：${path}`);
  let found = false;
  const findings = record.findings.map((finding) => {
    if (finding.fingerprint !== fingerprint) return finding;
    found = true;
    return { ...finding, dismissed: true, status: "dismissed" as const };
  });
  if (!found) throw new Error(`记录里没有 fingerprint=${fingerprint}`);
  await saveSemanticRecord(realm, { ...record, findings });
  return { dismissed: true, path };
}

export async function restoreSemanticFinding(
  realm: WorkspaceRealm,
  input: { readonly kind: unknown; readonly target: unknown; readonly fingerprint: unknown; readonly confirm: unknown }
): Promise<{ readonly restored: boolean; readonly path: string }> {
  if (input.confirm !== true) throw new Error("恢复审阅项需要 confirm: true");
  const kind = assertKind(input.kind);
  const target = sanitizeTarget(asString(input.target));
  const fingerprint = asString(input.fingerprint);
  const path = semanticReviewPath(kind, target);
  const record = await loadSemanticRecord(realm, kind, target);
  if (record === null) throw new Error(`没有审阅记录：${path}`);
  let found = false;
  const findings = record.findings.map((finding) => {
    if (finding.fingerprint !== fingerprint) return finding;
    found = true;
    return { ...finding, dismissed: false, status: "open" as const, resolvedAt: undefined };
  });
  if (!found) throw new Error(`记录里没有 fingerprint=${fingerprint}`);
  await saveSemanticRecord(realm, { ...record, findings });
  return { restored: true, path };
}

async function walkJson(realm: WorkspaceRealm, directory: string, depth: number): Promise<string[]> {
  if (depth < 0) return [];
  const entries = await listNames(realm, directory);
  const out: string[] = [];
  for (const name of entries) {
    const path = `${directory}/${name}`;
    if (name.endsWith("/")) out.push(...await walkJson(realm, path.slice(0, -1), depth - 1));
    else if (name.endsWith(".json")) out.push(path);
  }
  return out;
}

async function resolveRecordAnchors(realm: WorkspaceRealm, record: SemanticReviewRecord): Promise<SemanticReviewRecord> {
  const text = await readText(realm, record.target);
  const findings: SemanticReviewFinding[] = [];
  for (const finding of record.findings) {
    if (finding.evidence === "") {
      findings.push(finding);
      continue;
    }
    if (text !== null) {
      const resolved = resolveInText(text, finding.evidence, finding.line, finding.anchorHash);
      findings.push({ ...finding, line: resolved.line, anchorPath: record.target, anchorStatus: resolved.status });
      continue;
    }
    const resolved = await resolveAnchor(realm, {
      path: record.target,
      quote: finding.evidence,
      line: finding.line,
      hash: finding.anchorHash
    });
    findings.push({ ...finding, line: resolved.line, anchorPath: resolved.path, anchorStatus: resolved.status });
  }
  return { ...record, findings };
}

export async function listSemanticReviews(realm: WorkspaceRealm, kindInput?: unknown): Promise<SemanticReviewListPayload> {
  const kinds = kindInput === undefined || kindInput === "" || kindInput === "all" ? [...SEMANTIC_REVIEW_KINDS] : [assertKind(kindInput)];
  const records: SemanticReviewRecord[] = [];
  for (const kind of kinds) {
    for (const path of await walkJson(realm, `${SEMANTIC_REVIEW_DIR}/${kind}`, 6)) {
      const raw = await readText(realm, path);
      if (raw === null) continue;
      try {
        const record = normalizeSemanticRecord(JSON.parse(raw));
        if (record !== null) records.push(await resolveRecordAnchors(realm, record));
      } catch {
        // 坏记录跳过，面板不应因单条损坏整体失败。
      }
    }
  }
  records.sort((left, right) => right.submittedAt.localeCompare(left.submittedAt));
  return { directory: SEMANTIC_REVIEW_DIR, records };
}

/** 把一条审阅 finding 登记成待改候选（不写目标文件，作者在任务面板确认后才应用）。 */
export async function stageSemanticFindingTask(
  realm: WorkspaceRealm,
  input: { readonly kind: unknown; readonly target: unknown; readonly fingerprint: unknown; readonly confirm: unknown; readonly content?: unknown }
): Promise<{ readonly candidateId: string; readonly title: string; readonly target: string; readonly hasContent: boolean }> {
  if (input.confirm !== true) throw new Error("登记待改需要 confirm: true");
  const kind = assertKind(input.kind);
  const target = sanitizeTarget(asString(input.target));
  const fingerprint = asString(input.fingerprint);
  const path = semanticReviewPath(kind, target);
  const record = await loadSemanticRecord(realm, kind, target);
  if (record === null) throw new Error(`没有审阅记录：${path}`);
  const finding = record.findings.find((item) => item.fingerprint === fingerprint);
  if (finding === undefined) throw new Error(`记录里没有 fingerprint=${fingerprint}`);
  if (finding.dismissed || finding.status === "dismissed") throw new Error("这条 finding 已被忽略，先恢复再登记");
  const content = asString(input.content);
  if (content !== "" && content.trim() === "") throw new Error("content 不能只有空白");
  const payload: Record<string, unknown> = {
    findingFingerprint: fingerprint,
    kind,
    message: finding.message,
    evidence: finding.evidence,
    suggestion: finding.suggestion ?? null
  };
  if (content !== "") payload.content = content;
  const candidate = await stageCandidateRecord(realm, {
    kind: "semantic-fix",
    title: `[${finding.level}] ${finding.message}`,
    description: [finding.category, finding.suggestion ?? "", `证据：${finding.evidence}`].filter((part) => part !== "").join("；"),
    target,
    payload,
    runId: undefined
  });
  await markSemanticFindingStaged(realm, { kind, target, fingerprint, candidateId: candidate.id });
  return { candidateId: candidate.id, title: candidate.title, target, hasContent: content !== "" };
}
