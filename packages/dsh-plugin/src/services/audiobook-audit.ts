import type { FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { mapFsError, readVersionedFile, WorkspaceHttpError, type WorkspaceRealm } from "../workspace-route.js";
import {
  AUDIOBOOK_AUDIT_FILE,
  type AudiobookAuditEvent,
  type AudiobookAuditRecord,
  type AudiobookAuditSummary,
  type AudiobookAuditView,
} from "./audiobook-contract.js";

/**
 * 有声剧请求审计（N4-D）：`.oh-story/audiobook/audit.jsonl` 逐行追加。
 *
 * 只记 jobId、章节、事件、模型、音色、字符数、缓存命中、请求数、成本与时间；
 * 不落正文、不落密钥、不落端点。文件按保留上限截断（保留最近 400 条），单行
 * JSON 便于人工查看与 `limit` 读取；坏行只跳过自身，不影响其余记录。
 *
 * 追加在同一宿主进程内用模块级队列串行，读取到的最新版本做 CAS 写回，避免
 * 多个任务同时追加时互相覆盖；跨进程并发仍按 CAS 冲突失败，由调用方决定是否
 * 降级（任务本身不因审计写失败而回滚）。追加失败保持 best-effort，但在进程内
 * 累计失败次数（`appendFailures`），随 `GET /oh-story/audiobook/audit` 的汇总
 * 一起返回——写不进审计不能静默到无法观测。
 */

const AUDIT_MAX_BYTES = 2 * 1_024 * 1_024;
const AUDIT_MAX_RECORDS = 400;
export const AUDIOBOOK_AUDIT_MAX_LIMIT = 200;
const AUDIT_EVENTS: readonly AudiobookAuditEvent[] = ["created", "completed", "failed", "paused", "recovered"];

export type AudiobookAuditEntry = AudiobookAuditRecord;

function auditBase(): string {
  return AUDIOBOOK_AUDIT_FILE.slice(0, AUDIOBOOK_AUDIT_FILE.lastIndexOf("/"));
}

function invalidAudit(message: string): WorkspaceHttpError {
  return new WorkspaceHttpError(500, message);
}

/** 解析审计文件目标并确认它仍在 `.oh-story/audiobook/` 内。 */
async function auditTarget(realm: WorkspaceRealm): Promise<{ readonly root: FsTarget; readonly target: FsTarget }> {
  const root = await realm.fs.resolve(auditBase(), { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) throw new WorkspaceHttpError(403, "有声剧审计目录离开了 DSH 工作目录。");
  const target = await realm.fs.resolve(AUDIOBOOK_AUDIT_FILE, { cwd: realm.cwd });
  if (!realm.fs.contains(root, target)) throw new WorkspaceHttpError(403, "有声剧审计路径离开了审计目录。");
  return { root, target };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function auditNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function auditText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** 单行解析：字段不全/类型不对/事件未知都视为坏行丢弃，不抛错。 */
export function parseAuditLine(line: string): AudiobookAuditRecord | undefined {
  const text = line.trim();
  if (text === "") return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const event = value["event"];
  if (typeof event !== "string" || !AUDIT_EVENTS.includes(event as AudiobookAuditEvent)) return undefined;
  const jobId = auditText(value["jobId"]);
  const chapter = auditText(value["chapter"]);
  const model = auditText(value["model"]);
  const voice = auditText(value["voice"]);
  const chars = auditNumber(value["chars"]);
  const cacheHits = auditNumber(value["cacheHits"]);
  const requests = auditNumber(value["requests"]);
  const estimatedCost = auditNumber(value["estimatedCost"]);
  const actualRequests = auditNumber(value["actualRequests"]);
  const at = auditNumber(value["at"]);
  if (jobId === undefined || chapter === undefined || model === undefined || voice === undefined
    || chars === undefined || cacheHits === undefined || requests === undefined
    || estimatedCost === undefined || actualRequests === undefined || at === undefined) {
    return undefined;
  }
  return {
    jobId,
    chapter,
    event: event as AudiobookAuditEvent,
    model,
    voice,
    chars,
    cacheHits,
    requests,
    estimatedCost,
    actualRequests,
    at,
  };
}

/** 读审计文件：缺失/超限/不可读按空处理；调用方据此展示“暂无审计”。 */
async function readAuditLines(realm: WorkspaceRealm): Promise<{ readonly records: AudiobookAuditRecord[]; readonly version: string | null }> {
  const { target } = await auditTarget(realm);
  let file: Awaited<ReturnType<typeof readVersionedFile>>;
  try {
    file = await readVersionedFile(realm.fs, target, AUDIT_MAX_BYTES);
  } catch (error) {
    const mapped = mapFsError(error);
    const status = error instanceof WorkspaceHttpError ? error.status : mapped?.status;
    if (status === 404) return { records: [], version: null };
    if (status === 413) throw invalidAudit("有声剧审计文件超过读取上限。");
    throw mapped ?? error;
  }
  const records: AudiobookAuditRecord[] = [];
  for (const line of file.content.split("\n")) {
    const record = parseAuditLine(line);
    if (record !== undefined) records.push(record);
  }
  return { records, version: String(file.version) };
}

let appendQueue: Promise<void> = Promise.resolve();
/** 进程内累计的审计追加失败次数：单调递增、不落盘，宿主重启清零。 */
let auditAppendFailures = 0;

/** 读取当前进程的审计追加失败累计，供汇总响应观测。 */
export function audiobookAuditAppendFailures(): number {
  return auditAppendFailures;
}

/**
 * 追加一条审计记录：模块内串行，按最新版本 CAS 写回，保留最近 400 条。
 * 返回的 Promise 在真正落盘后结算（失败仍 reject），调用方可 await 让它与任务
 * 写入同序；失败在队列推进分支计数，不打断后续追加。
 */
export function appendAudiobookAudit(realm: WorkspaceRealm, entry: AudiobookAuditRecord): Promise<void> {
  const task = appendQueue.then(() => appendNow(realm, entry));
  // 队列必须继续推进：单条失败只影响该条，后续追加仍要执行。
  appendQueue = task.then(
    () => undefined,
    () => {
      auditAppendFailures += 1;
      return undefined;
    },
  );
  return task;
}

async function appendNow(realm: WorkspaceRealm, entry: AudiobookAuditRecord): Promise<void> {
  const { target } = await auditTarget(realm);
  const existing = await readAuditLines(realm);
  const lines = existing.records.map((record) => JSON.stringify(record));
  lines.push(JSON.stringify(entry));
  const kept = lines.slice(-AUDIT_MAX_RECORDS);
  const content = `${kept.join("\n")}\n`;
  const intent = existing.version === null
    ? { kind: "createIfAbsent" as const }
    : { kind: "replaceIfVersion" as const, version: existing.version as FsVersion };
  try {
    await realm.fs.writeText(
      target,
      content,
      intent,
      undefined,
      realm.sandboxPolicy.resolve({ session: realm.agent.session }),
    );
  } catch (error) {
    const mapped = mapFsError(error);
    if (mapped?.status === 412) throw new WorkspaceHttpError(409, "有声剧审计文件已被其他执行修改。");
    throw mapped ?? error;
  }
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * 汇总：`records` 与 `events` 统计全部事件（含同一任务的 created/completed 等），
 * 字符/缓存命中/请求/成本按**每个 jobId 最新一条**求和——同一任务的事件是新旧
 * 快照，直接相加会把同一批成本算两遍。同一毫秒的多条按文件追加顺序取最后一条。
 * `appendFailures` 由调用方传入（进程内计数，纯函数不读时钟与全局状态）。
 */
export function summarizeAudit(
  records: readonly AudiobookAuditRecord[],
  appendFailures: number,
): AudiobookAuditSummary {
  const events: Record<AudiobookAuditEvent, number> = { created: 0, completed: 0, failed: 0, paused: 0, recovered: 0 };
  const latestByJob = new Map<string, AudiobookAuditRecord>();
  let lastAt: number | null = null;
  for (const record of records) {
    events[record.event] += 1;
    const previous = latestByJob.get(record.jobId);
    if (previous === undefined || record.at >= previous.at) latestByJob.set(record.jobId, record);
    lastAt = lastAt === null ? record.at : Math.max(lastAt, record.at);
  }
  let chars = 0;
  let cacheHits = 0;
  let requests = 0;
  let actualRequests = 0;
  let estimatedCost = 0;
  for (const record of latestByJob.values()) {
    chars += record.chars;
    cacheHits += record.cacheHits;
    requests += record.requests;
    actualRequests += record.actualRequests;
    estimatedCost += record.estimatedCost;
  }
  return {
    records: records.length,
    chars,
    cacheHits,
    requests,
    actualRequests,
    estimatedCost: roundCost(estimatedCost),
    lastAt,
    events,
    appendFailures,
  };
}

/**
 * 读最近 `limit` 条（最新在前）与全量汇总。`limit` 已由路由校验为 1–200；
 * 这里再夹一次，避免服务被直接调用时越界。
 */
export async function readAudiobookAudit(realm: WorkspaceRealm, limit: number): Promise<AudiobookAuditView> {
  const safeLimit = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), AUDIOBOOK_AUDIT_MAX_LIMIT) : 50;
  const existing = await readAuditLines(realm);
  // 同一时间戳的多条记录按追加顺序取最新在前；稳定排序保留 reverse 的相对次序。
  const ordered = [...existing.records].reverse().sort((left, right) => right.at - left.at);
  return {
    records: ordered.slice(0, safeLimit),
    summary: summarizeAudit(existing.records, audiobookAuditAppendFailures()),
  };
}
