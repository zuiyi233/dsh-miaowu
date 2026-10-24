import { randomUUID } from "node:crypto";
import type { FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { mapFsError, readVersionedFile, WorkspaceHttpError, type WorkspaceRealm } from "../workspace-route.js";
import { appendAudiobookAudit } from "./audiobook-audit.js";
import { assertAssignable, requiredSegmentVoice, resolveCast } from "./audiobook-cast.js";
import type { BinaryFileStore } from "./audiobook-binary.js";
import {
  planChapterCost,
  segmentAudioPath,
  ttsCacheKey,
  writeCachedSegment,
  type CachedAudioExtension,
} from "./audiobook-cache.js";
import {
  AUDIOBOOK_ACTIVE_JOB_STATUSES,
  AUDIOBOOK_CACHE_ROOT,
  AUDIOBOOK_JOB_ROOT,
  AUDIOBOOK_ROOT,
  AUDIOBOOK_SCHEMA_VERSION,
  type AudiobookAuditEvent,
  type AudiobookBatchCreateResult,
  type AudiobookBatchPreview,
  type AudiobookBatchSkip,
  type AudiobookCostEstimate,
  type AudiobookJob,
  type AudiobookJobRecord,
  type AudiobookJobStatus,
  type AudiobookJobWarning,
  type AudiobookProject,
  type AudiobookProjectRecord,
  type AudiobookRecoveryReport,
  type AudiobookScript,
} from "./audiobook-contract.js";
import {
  durationQcWarning,
  durationUnavailableWarning,
  measureCachedSegmentDuration,
  probeFfprobe,
} from "./audiobook-duration.js";
import type { CommandRunner } from "./audiobook-export.js";
import { loadAudiobookProject } from "./audiobook-project.js";
import { assertScriptSourceFresh, loadChapterScript } from "./audiobook-script.js";
import type { TtsClient } from "./audiobook-tts.js";

/**
 * 有声剧章节任务：成本预估、任务创建、逐段合成与断点持久化。
 *
 * 任务文档固定落 `.oh-story/audiobook/jobs/<id>.json`（schemaVersion 1），只在
 * 创建时 `createIfAbsent`，之后每次状态/计数变化都用读取到的版本做 CAS；写入
 * 一律带当前会话解析出的沙箱策略。任务里只有路径、计数与成本，没有正文全文、
 * 没有密钥。N4-B 仍不做重启自动恢复：进程重启后已存的状态原样保留，排队/运行中
 * 的残留任务可由显式请求恢复；同一任务在同一进程内只允许一个执行者，顶层失败
 * 会尽力把任务标成 failed，不让它永远停在 running。
 */

const TTS_KEY_ENV = "OH_STORY_TTS_API_KEY";
const JOB_ID_PATTERN = /^[a-zA-Z0-9-]{1,64}$/u;
const JOB_FILE_SUFFIX = ".json";
const JOB_MAX_BYTES = 1 * 1_024 * 1_024;
const JOB_STATUSES: readonly AudiobookJobStatus[] = ["queued", "running", "paused", "failed", "completed"];
const ACTIVE_STATUSES: ReadonlySet<AudiobookJobStatus> = new Set<AudiobookJobStatus>(AUDIOBOOK_ACTIVE_JOB_STATUSES);

/** 章节任务只需 TTS、二进制缓存、时钟与宿主环境；可选 runner 用于 ffprobe 时长质检。 */
export interface AudiobookJobRuntime {
  readonly tts: TtsClient;
  readonly binary: BinaryFileStore;
  readonly now: () => number;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** 宿主进程执行器；缺省时时长质检只能标记 unavailable，不能伪造通过。 */
  readonly runner?: CommandRunner;
}

/** 单次批量创建的章节上限：超过直接 400，不做静默截断。 */
export const AUDIOBOOK_BATCH_MAX_CHAPTERS = 200;
const JOB_WARNING_LIMIT = 50;
const CHAPTER_NAME_PATTERN = /^(.+)\.md$/u;

/** 模块级取消标记：只有当前进程内的执行者能看到，消费后即删除。 */
const cancellations = new Map<string, boolean>();

/** 进程内正在执行的任务 ID：同一任务并发 run 直接 409，结束后删键。 */
const inFlightJobs = new Set<string>();

/** 路由在返回 202 前用它拦住已在执行的任务，避免先答应再异步 409。 */
export function isAudiobookJobInFlight(realm: WorkspaceRealm, jobId: string): boolean {
  return inFlightJobs.has(inFlightKey(realm, jobId));
}

/** 同一进程内两个工作区可能各有同名任务文件，键里必须带工作区根。 */
function inFlightKey(realm: WorkspaceRealm, jobId: string): string {
  return `${realm.root.displayPath}\0${jobId}`;
}

/** 创建任务的进程内串行队列，键为 `项目路径\0章节`；结算后删键，长驻进程不累积。 */
const createQueues = new Map<string, Promise<void>>();

/**
 * 任务文件 CAS 冲突：另一个执行者已经推进了任务，本执行者不再尝试把状态改成
 * failed，避免覆盖别人的进度。
 */
class JobConflictError extends WorkspaceHttpError {}

/**
 * 在同一“项目+章节”上串行执行创建：并发调用排在上一笔结算之后，使“列出活动
 * 任务 → 写入新任务”在单宿主进程内成为临界区。任务 ID 随机、新文件走
 * `createIfAbsent`，文件系统层面拦不住两笔并发创建同时通过判据。上一笔无论
 * 成败队列都继续推进，任务自身的错误原样抛给调用方。
 */
function serializeCreate<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = createQueues.get(key) ?? Promise.resolve();
  const result = previous.then(task);
  const settled = result.then(() => undefined, () => undefined);
  createQueues.set(key, settled);
  void settled.then(() => {
    if (createQueues.get(key) === settled) createQueues.delete(key);
  });
  return result;
}

function invalidJob(): WorkspaceHttpError {
  return new WorkspaceHttpError(422, "有声剧任务格式无效。");
}

function hasControlCharacter(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 与项目/脚本服务同一套相对路径判据，任务文档不接受目标路径越级。 */
function relativePathOrNull(raw: string): string | null {
  const text = raw.trim();
  if (text === "" || text.startsWith("/") || text.includes("\\") || /^[A-Za-z]:/u.test(text)) return null;
  const segments = text.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".." || hasControlCharacter(segment))) return null;
  return segments.join("/");
}

function jobIdOrThrow(raw: string): string {
  if (!JOB_ID_PATTERN.test(raw)) throw new WorkspaceHttpError(400, "有声剧任务 ID 无效。");
  return raw;
}

function jobPathFor(jobId: string): string {
  return `${AUDIOBOOK_JOB_ROOT}/${jobId}${JOB_FILE_SUFFIX}`;
}

function sandboxPolicyFor(realm: WorkspaceRealm): ReturnType<WorkspaceRealm["sandboxPolicy"]["resolve"]> {
  return realm.sandboxPolicy.resolve({ session: realm.agent.session });
}

/** 解析任务目标并确认它仍在任务根内；任务根本身也必须留在工作区。 */
async function jobTarget(realm: WorkspaceRealm, jobId: string): Promise<FsTarget> {
  const root = await realm.fs.resolve(AUDIOBOOK_JOB_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) throw new WorkspaceHttpError(403, "有声剧任务目录离开了 DSH 工作目录。");
  const target = await realm.fs.resolve(jobPathFor(jobId), { cwd: realm.cwd });
  if (!realm.fs.contains(root, target)) throw new WorkspaceHttpError(403, "有声剧任务路径离开了任务目录。");
  return target;
}

function serializeJob(job: AudiobookJob): string {
  return `${JSON.stringify(job, undefined, 2)}\n`;
}

async function persistNewJob(realm: WorkspaceRealm, job: AudiobookJob): Promise<AudiobookJobRecord> {
  const target = await jobTarget(realm, job.id);
  try {
    const outcome = await realm.fs.writeText(
      target,
      serializeJob(job),
      { kind: "createIfAbsent" },
      undefined,
      sandboxPolicyFor(realm),
    );
    return { job, version: String(outcome.version) };
  } catch (error) {
    const mapped = mapFsError(error);
    if (mapped?.status === 412) throw new WorkspaceHttpError(409, "有声剧任务已存在。");
    throw mapped ?? new WorkspaceHttpError(500, "有声剧任务写入失败。");
  }
}

async function persistJob(realm: WorkspaceRealm, job: AudiobookJob, version: string): Promise<AudiobookJobRecord> {
  const target = await jobTarget(realm, job.id);
  try {
    const outcome = await realm.fs.writeText(
      target,
      serializeJob(job),
      { kind: "replaceIfVersion", version: version as FsVersion },
      undefined,
      sandboxPolicyFor(realm),
    );
    return { job, version: String(outcome.version) };
  } catch (error) {
    const mapped = mapFsError(error);
    if (mapped?.status === 412) throw new JobConflictError(409, "有声剧任务已被其他执行修改，请刷新后重试。");
    throw mapped ?? new WorkspaceHttpError(500, "有声剧任务写入失败。");
  }
}

function requireTtsKey(runtime: AudiobookJobRuntime): string {
  const apiKey = (runtime.env[TTS_KEY_ENV] ?? "").trim();
  if (apiKey === "") throw new WorkspaceHttpError(503, `缺少 TTS API 密钥（${TTS_KEY_ENV}）。`);
  return apiKey;
}

function audioExtension(project: AudiobookProject): CachedAudioExtension {
  return project.tts.responseFormat;
}

function cacheKeyFor(project: AudiobookProject, voice: string, text: string): string {
  return ttsCacheKey({
    baseUrl: project.tts.baseUrl,
    model: project.tts.model,
    voice,
    speed: project.tts.speed,
    responseFormat: audioExtension(project),
    text,
  });
}

/** 章节名就是脚本文件名：`正文/第0001章_开篇.md` → `第0001章_开篇`。 */
function chapterNameOfSource(sourcePath: string): string {
  const name = sourcePath.slice(sourcePath.lastIndexOf("/") + 1);
  const match = CHAPTER_NAME_PATTERN.exec(name);
  return match?.[1] ?? name;
}

/** 审计里的音色标签：整章单一音色写该音色，多音色章节写 `multiple`。 */
function voiceLabel(cast: ReturnType<typeof resolveCast>, script: AudiobookScript): string {
  const voices = new Set(script.segments.map((segment) => requiredSegmentVoice(cast, segment)));
  return voices.size === 1 ? ([...voices][0] ?? "") : "multiple";
}

/**
 * 审计写入是旁路可观测性：任务文件已经落盘时，审计写失败不能让付费任务回滚，
 * 也不能把已经完成的章节重新标成失败；这里吞掉审计错误并在任务层面保持原结果。
 */
async function auditJobSafe(
  realm: WorkspaceRealm,
  runtime: AudiobookJobRuntime,
  job: AudiobookJob,
  event: AudiobookAuditEvent,
  project: AudiobookProject,
  requests = job.actualRequests,
  voice = project.cast.find((member) => member.kind === "narrator")?.voice ?? "",
): Promise<void> {
  try {
    await appendAudiobookAudit(realm, {
      jobId: job.id,
      chapter: job.chapter,
      event,
      model: project.tts.model,
      voice,
      chars: job.chars,
      cacheHits: job.cacheHits,
      requests,
      estimatedCost: job.estimatedCost,
      actualRequests: job.actualRequests,
      at: runtime.now(),
    });
  } catch {
    // 审计落盘失败不改变任务结果；任务文件与缓存仍以各自 CAS 为准。
  }
}

function pushWarning(warnings: AudiobookJobWarning[], warning: AudiobookJobWarning): void {
  if (warnings.length >= JOB_WARNING_LIMIT) return;
  if (warnings.some((entry) => entry.segmentId === warning.segmentId && entry.code === warning.code)) return;
  warnings.push(warning);
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function emptyEstimate(): AudiobookCostEstimate {
  return { segments: 0, chars: 0, cacheHits: 0, requests: 0, estimatedCost: 0 };
}

function addEstimate(total: AudiobookCostEstimate, next: AudiobookCostEstimate): AudiobookCostEstimate {
  return {
    segments: total.segments + next.segments,
    chars: total.chars + next.chars,
    cacheHits: total.cacheHits + next.cacheHits,
    requests: total.requests + next.requests,
    estimatedCost: roundCost(total.estimatedCost + next.estimatedCost),
  };
}

/** 缓存命中探测与缓存模块同一套守界：解析后的目标必须仍在缓存根内。 */
async function cachedAudioTarget(
  realm: WorkspaceRealm,
  key: string,
  extension: CachedAudioExtension,
): Promise<FsTarget> {
  const cacheRoot = await realm.fs.resolve(AUDIOBOOK_CACHE_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, cacheRoot)) throw new WorkspaceHttpError(403, "有声剧缓存目录离开了 DSH 工作目录。");
  const target = await realm.fs.resolve(segmentAudioPath(key, extension), { cwd: realm.cwd });
  if (!realm.fs.contains(cacheRoot, target)) throw new WorkspaceHttpError(403, "有声剧缓存路径离开了缓存目录。");
  return target;
}

/**
 * 章节成本预估：先要求运行时密钥（缺密钥 503，不触碰文件系统），再按每段解析
 * 出的音色构造缓存键并用二进制存储确认是否已有音频；命中数交给
 * `planChapterCost` 做与缓存模块一致的计费（只计未命中的字符）。未指派说话人
 * 的对白在密钥检查之后、任何缓存/计费之前返回 409。
 */
export async function planChapterJob(
  realm: WorkspaceRealm,
  record: AudiobookProjectRecord,
  script: AudiobookScript,
  runtime: AudiobookJobRuntime,
): Promise<AudiobookCostEstimate> {
  requireTtsKey(runtime);
  const project = record.project;
  const cast = resolveCast(project);
  assertAssignable(cast, script);
  const extension = audioExtension(project);
  const keys = await Promise.all(script.segments.map(async (segment) => {
    const key = cacheKeyFor(project, requiredSegmentVoice(cast, segment), segment.text);
    const cached = await runtime.binary.stat(await cachedAudioTarget(realm, key, extension));
    // 零字节缓存文件（写入中断）不算命中，与导出「size <= 0 即未生成」保持一致。
    return cached === undefined || cached.size <= 0 ? undefined : key;
  }));
  const cached = new Set(keys.filter((key): key is string => key !== undefined));
  return planChapterCost(project, script, cached, (segment) => requiredSegmentVoice(cast, segment));
}

/**
 * 创建章节任务：脚本缺失 409；预估后超过单章字符上限 409；同一项目+章节已有
 * 排队/运行/暂停任务时 409。新任务状态 queued、计数归零，成本取预估未命中。
 * “列出活动任务 → 写入新任务”整段按项目+章节在进程内串行，并发创建只有一个
 * 能通过判据。`autoResume` 写进任务，供显式恢复入口判断是否自动续跑。
 */
export async function createChapterJob(
  realm: WorkspaceRealm,
  record: AudiobookProjectRecord,
  chapter: string,
  runtime: AudiobookJobRuntime,
  options: { readonly autoResume?: boolean } = {},
): Promise<AudiobookJobRecord> {
  return await serializeCreate(`${record.path}\0${chapter.trim()}`, async () => {
    const scriptRecord = await loadChapterScript(realm, record.path, chapter);
    if (scriptRecord === undefined) throw new WorkspaceHttpError(409, "章节脚本不存在，请先生成脚本。");
    const script = scriptRecord.script;
    if (script.segments.length === 0) throw new WorkspaceHttpError(409, "章节脚本没有可生成的片段。");
    const estimate = await planChapterJob(realm, record, script, runtime);
    if (estimate.chars > record.project.tts.maxCharsPerChapter) {
      throw new WorkspaceHttpError(409, `章节字符数超过单章上限（${String(record.project.tts.maxCharsPerChapter)}）。`);
    }
    const active = (await listAudiobookJobs(realm)).some((job) =>
      job.projectPath === record.path && job.chapter === script.chapter && ACTIVE_STATUSES.has(job.status));
    if (active) throw new WorkspaceHttpError(409, "该章节已有排队或进行中的有声剧任务。");
    const now = runtime.now();
    const job: AudiobookJob = {
      schemaVersion: AUDIOBOOK_SCHEMA_VERSION,
      id: randomUUID(),
      projectPath: record.path,
      chapter: script.chapter,
      sourcePath: script.sourcePath,
      status: "queued",
      totalSegments: estimate.segments,
      completedSegments: 0,
      failedSegments: [],
      chars: estimate.chars,
      estimatedCost: estimate.estimatedCost,
      actualRequests: 0,
      cacheHits: estimate.cacheHits,
      autoResume: options.autoResume === true,
      warnings: [],
      recoveryReason: null,
      createdAt: now,
      updatedAt: now,
      outputPath: null,
    };
    const created = await persistNewJob(realm, job);
    await auditJobSafe(
      realm,
      runtime,
      created.job,
      "created",
      record.project,
      estimate.requests,
      voiceLabel(resolveCast(record.project), script),
    );
    return created;
  });
}

/**
 * 批量创建预览（零写入）：先确认密钥，再按项目章节顺序逐章检查活动任务、脚本、
 * 源文件新鲜度、说话人指派与单章字符上限；不合格章节进 `skipped`，其余给出
 * 预估值与合计。超过 200 章直接 400，不静默截断。
 */
export async function planChapterBatch(
  realm: WorkspaceRealm,
  record: AudiobookProjectRecord,
  chapters: readonly string[],
  runtime: AudiobookJobRuntime,
): Promise<AudiobookBatchPreview> {
  const unique: string[] = [];
  for (const raw of chapters) {
    const chapter = raw.trim();
    if (chapter !== "" && !unique.includes(chapter)) unique.push(chapter);
  }
  if (unique.length === 0) throw new WorkspaceHttpError(400, "没有可创建任务的章节。");
  if (unique.length > AUDIOBOOK_BATCH_MAX_CHAPTERS) {
    throw new WorkspaceHttpError(400, `一次最多创建 ${String(AUDIOBOOK_BATCH_MAX_CHAPTERS)} 个章节任务。`);
  }
  requireTtsKey(runtime);
  const activeJobs = await listAudiobookJobs(realm);
  const skipped: AudiobookBatchSkip[] = [];
  const estimates: { chapter: string; estimate: AudiobookCostEstimate }[] = [];
  let total = emptyEstimate();
  for (const chapter of unique) {
    if (activeJobs.some((job) => job.projectPath === record.path && job.chapter === chapter && ACTIVE_STATUSES.has(job.status))) {
      skipped.push({ chapter, reason: "active", message: "该章节已有排队或进行中的有声剧任务。" });
      continue;
    }
    const scriptRecord = await loadChapterScript(realm, record.path, chapter);
    if (scriptRecord === undefined) {
      skipped.push({ chapter, reason: "missing-script", message: "章节脚本不存在，请先生成脚本。" });
      continue;
    }
    if (scriptRecord.script.segments.length === 0) {
      skipped.push({ chapter, reason: "empty-script", message: "章节脚本没有可生成的片段。" });
      continue;
    }
    try {
      await assertScriptSourceFresh(realm, scriptRecord.script);
    } catch (error) {
      if (error instanceof WorkspaceHttpError && error.status === 409) {
        skipped.push({ chapter, reason: "stale-source", message: error.message });
        continue;
      }
      throw error;
    }
    let estimate: AudiobookCostEstimate;
    try {
      estimate = await planChapterJob(realm, record, scriptRecord.script, runtime);
    } catch (error) {
      if (error instanceof WorkspaceHttpError && error.status === 409) {
        skipped.push({ chapter, reason: "unassigned", message: error.message });
        continue;
      }
      throw error;
    }
    if (estimate.chars > record.project.tts.maxCharsPerChapter) {
      skipped.push({
        chapter,
        reason: "over-limit",
        message: `章节字符数超过单章上限（${String(record.project.tts.maxCharsPerChapter)}）。`,
      });
      continue;
    }
    estimates.push({ chapter, estimate });
    total = addEstimate(total, estimate);
  }
  return { estimates, skipped, total };
}

/**
 * 批量创建：先按 `planChapterBatch` 判定可创建章节，再逐章走单章创建（保留
 * “同一项目+章节只有一个活动任务”的串行判据）。计划后到创建前被别的调用抢先
 * 的章节落进 `skipped.conflict`，不会重复建任务或重复计费。
 */
export async function createChapterJobs(
  realm: WorkspaceRealm,
  record: AudiobookProjectRecord,
  chapters: readonly string[],
  runtime: AudiobookJobRuntime,
  options: { readonly autoResume?: boolean } = {},
): Promise<AudiobookBatchCreateResult> {
  const preview = await planChapterBatch(realm, record, chapters, runtime);
  const skipped: AudiobookBatchSkip[] = [...preview.skipped];
  const jobs: AudiobookJob[] = [];
  for (const item of preview.estimates) {
    try {
      const created = await createChapterJob(realm, record, item.chapter, runtime, { autoResume: options.autoResume === true });
      jobs.push(created.job);
    } catch (error) {
      if (error instanceof WorkspaceHttpError && error.status === 409) {
        skipped.push({ chapter: item.chapter, reason: "conflict", message: error.message });
        continue;
      }
      throw error;
    }
  }
  return { jobs, skipped };
}

/**
 * 执行章节任务：先确认密钥（503 在改状态之前）再置 running；每次执行都从内容
 * 寻址缓存重算完成数（暂停/失败重跑不会重复累计），实际请求数保持累计。逐段
 * 检查取消标记、命中缓存则跳过请求、未命中才合成并写缓存；单段失败只记录到
 * failedSegments 并继续后续段。每段结束后用 CAS 持久化，冲突返回 409；最终
 * 有任何失败段则 failed，否则 completed。
 *
 * 同一任务在同一进程内只允许一个执行者，第二次调用直接 409。任务加载成功后的
 * 任何顶层失败都会尽力把 queued/running 的任务标成 failed（CAS 冲突除外），
 * 不让任务永远停在 running；任务文件已被其他执行者推进时保留对方状态。
 */
export async function runChapterJob(
  realm: WorkspaceRealm,
  jobId: string,
  runtime: AudiobookJobRuntime,
): Promise<AudiobookJob> {
  const id = jobIdOrThrow(jobId);
  const flightKey = inFlightKey(realm, id);
  if (inFlightJobs.has(flightKey)) throw new WorkspaceHttpError(409, "该有声剧任务正在执行，请等待当前执行结束。");
  inFlightJobs.add(flightKey);
  try {
    const loaded = await loadAudiobookJob(realm, id);
    try {
      // 密钥检查也放在这里：queued/running 的任务缺密钥时要落成 failed，不能卡住章节。
      const apiKey = requireTtsKey(runtime);
      return await executeChapterJob(realm, loaded, apiKey, runtime);
    } catch (error) {
      await markAudiobookJobFailed(realm, loaded.job.id, runtime, error);
      throw error;
    }
  } finally {
    inFlightJobs.delete(flightKey);
  }
}

/** 尽力把失败的任务落成 failed；不覆盖已完成/暂停状态，也不与 CAS 冲突对抗。
 * 传入 `expectedVersion` 时只在任务版本未变时落盘，避免路由门禁失败误改另一个执行者刚认领的任务。 */
export async function markAudiobookJobFailed(
  realm: WorkspaceRealm,
  jobId: string,
  runtime: AudiobookJobRuntime,
  error: unknown,
  expectedVersion?: string,
): Promise<void> {
  if (error instanceof JobConflictError) return;
  try {
    const current = await loadAudiobookJob(realm, jobId);
    if (current.job.status !== "queued" && current.job.status !== "running") return;
    if (expectedVersion !== undefined && current.version !== expectedVersion) return;
    await persistJob(realm, {
      ...current.job,
      status: "failed",
      updatedAt: runtime.now(),
    }, current.version);
  } catch {
    // 任务文件已被其他执行者推进或不可写：保留原状态，让调用方看到原始错误。
  }
}

async function executeChapterJob(
  realm: WorkspaceRealm,
  loaded: AudiobookJobRecord,
  apiKey: string,
  runtime: AudiobookJobRuntime,
): Promise<AudiobookJob> {
  const projectRecord = await loadAudiobookProject(realm, loaded.job.projectPath);
  const scriptRecord = await loadChapterScript(realm, loaded.job.projectPath, loaded.job.chapter);
  if (scriptRecord === undefined) throw new WorkspaceHttpError(409, "章节脚本不存在，无法执行有声剧任务。");
  const project = projectRecord.project;
  const cast = resolveCast(project);
  const extension = audioExtension(project);
  const script = scriptRecord.script;
  if (script.segments.length === 0) throw new WorkspaceHttpError(409, "章节脚本没有可生成的片段。");
  // 排队后脚本/角色表可能被改过：执行前再拦一次未指派，任务落 failed 而不是用错音色。
  assertAssignable(cast, script);

  let record = await persistJob(realm, {
    ...loaded.job,
    status: "running",
    // 以当前脚本为准：脚本在排队后被重新生成时，总数与本次执行保持一致。
    totalSegments: script.segments.length,
    completedSegments: 0,
    failedSegments: [],
    recoveryReason: null,
    updatedAt: runtime.now(),
  }, loaded.version);

  let completed = 0;
  let actualRequests = record.job.actualRequests;
  let cacheHits = record.job.cacheHits;
  const failed: { readonly segmentId: string; readonly error: string }[] = [];
  const warnings: AudiobookJobWarning[] = [...record.job.warnings];
  // 时长质检：执行前探测一次 ffprobe；不可用时明确记 unavailable，绝不伪造通过。
  const durationRuntime = runtime.runner === undefined
    ? undefined
    : { binary: runtime.binary, runner: runtime.runner };
  const ffprobeReady = durationRuntime === undefined ? false : await probeFfprobe(durationRuntime);
  if (!ffprobeReady) {
    pushWarning(warnings, durationUnavailableWarning("", "ffprobe 不可用，跳过 TTS 时长质检。"));
  }

  for (const segment of script.segments) {
    if (cancellations.get(record.job.id) === true) {
      const paused = await persistJob(realm, {
        ...record.job,
        status: "paused",
        completedSegments: completed,
        failedSegments: [...failed],
        actualRequests,
        cacheHits,
        warnings: [...warnings],
        updatedAt: runtime.now(),
      }, record.version);
      cancellations.delete(record.job.id);
      await auditJobSafe(
        realm,
        runtime,
        paused.job,
        "paused",
        project,
        paused.job.actualRequests,
        voiceLabel(cast, script),
      );
      return paused.job;
    }

    const voice = requiredSegmentVoice(cast, segment);
    const key = cacheKeyFor(project, voice, segment.text);
    const cached = await runtime.binary.stat(await cachedAudioTarget(realm, key, extension));
    if (cached === undefined || cached.size <= 0) {
      try {
        const bytes = await runtime.tts.synthesize({
          baseUrl: project.tts.baseUrl,
          model: project.tts.model,
          voice,
          text: segment.text,
          responseFormat: extension,
          speed: project.tts.speed,
          apiKey,
        });
        await writeCachedSegment(realm, runtime.binary, key, extension, bytes, {
          model: project.tts.model,
          voice,
          responseFormat: extension,
          speed: project.tts.speed,
          text: segment.text,
          createdAt: runtime.now(),
        });
        completed += 1;
        actualRequests += 1;
      } catch (error) {
        failed.push({ segmentId: segment.id, error: error instanceof Error ? error.message : "未知错误" });
      }
    } else {
      completed += 1;
      cacheHits += 1;
    }

    // 合成的和命中的片段都做一次实测时长质检；时长缓存让重跑不再起 ffprobe。
    if (ffprobeReady && durationRuntime !== undefined) {
      try {
        const durationMs = await measureCachedSegmentDuration(realm, durationRuntime, key, extension);
        const warning = durationQcWarning(segment.id, segment.text.length, durationMs);
        if (warning !== undefined) pushWarning(warnings, warning);
      } catch {
        pushWarning(warnings, durationUnavailableWarning("", "读取实测时长失败，跳过 TTS 时长质检。"));
      }
    }

    record = await persistJob(realm, {
      ...record.job,
      completedSegments: completed,
      failedSegments: [...failed],
      actualRequests,
      cacheHits,
      warnings: [...warnings],
      updatedAt: runtime.now(),
    }, record.version);
  }

  cancellations.delete(record.job.id);
  const finished = (await persistJob(realm, {
    ...record.job,
    status: failed.length > 0 ? "failed" : "completed",
    completedSegments: completed,
    failedSegments: [...failed],
    actualRequests,
    cacheHits,
    warnings: [...warnings],
    updatedAt: runtime.now(),
  }, record.version)).job;
  await auditJobSafe(
    realm,
    runtime,
    finished,
    finished.status === "completed" ? "completed" : "failed",
    project,
    finished.actualRequests,
    voiceLabel(cast, script),
  );
  return finished;
}

/**
 * 读取任务文档：ID 仅接受 `[a-zA-Z0-9-]{1,64}`（400），路径必须留在任务根内
 * （403），缺失 404，坏 JSON、错误 schemaVersion、id 与文件名不一致 422。
 */
export async function loadAudiobookJob(realm: WorkspaceRealm, jobId: string): Promise<AudiobookJobRecord> {
  const id = jobIdOrThrow(jobId);
  const target = await jobTarget(realm, id);
  let file: Awaited<ReturnType<typeof readVersionedFile>>;
  try {
    file = await readVersionedFile(realm.fs, target, JOB_MAX_BYTES);
  } catch (error) {
    const mapped = mapFsError(error);
    const status = error instanceof WorkspaceHttpError ? error.status : mapped?.status;
    if (status === 404) throw new WorkspaceHttpError(404, "有声剧任务不存在。");
    throw mapped ?? error;
  }
  let value: unknown;
  try {
    value = JSON.parse(file.content);
  } catch {
    throw invalidJob();
  }
  const job = normalizeJob(value);
  if (job.id !== id) throw invalidJob();
  return { job, version: String(file.version) };
}

/** 请求取消：只阻止后续片段；已写入的缓存与已完成计数保留，标记由执行者消费。 */
export function cancelAudiobookJob(jobId: string): void {
  if (JOB_ID_PATTERN.test(jobId)) cancellations.set(jobId, true);
}

/** 列出任务根下的有效任务；目录缺失返回空，坏文件跳过，不因单个坏任务丢整份清单。 */
export async function listAudiobookJobs(realm: WorkspaceRealm): Promise<AudiobookJob[]> {
  const root = await realm.fs.resolve(AUDIOBOOK_JOB_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) return [];
  const info = await realm.fs.stat(root).catch(() => undefined);
  if (info?.type !== "directory") return [];
  const entries = await realm.fs.listDir(root).catch(() => []);
  const jobs: AudiobookJob[] = [];
  for (const entry of entries) {
    if (entry.type !== "file" || !entry.name.endsWith(JOB_FILE_SUFFIX)) continue;
    const id = entry.name.slice(0, -JOB_FILE_SUFFIX.length);
    if (!JOB_ID_PATTERN.test(id)) continue;
    try {
      jobs.push((await loadAudiobookJob(realm, id)).job);
    } catch {
      // 坏任务文件只影响自身，列表继续返回其余任务。
    }
  }
  jobs.sort((left, right) => right.createdAt - left.createdAt || left.id.localeCompare(right.id));
  return jobs;
}

/**
 * 重启后显式恢复：不创建新任务、不起后台定时器。
 *
 * 1. 扫描任务文件；没有进程内执行者的残留 `running` 用 CAS 改判 `paused` 并写明
 *    恢复原因（与执行者并发时 CAS 冲突只跳过，不覆盖别人进度）。
 * 2. 对 `autoResume: true` 的 `queued`/`paused` 任务，按所属项目的章节顺序串行
 *    续跑；缺密钥、已在执行或不满足条件的任务只进 `skipped`，不改状态。
 * 3. 续跑复用内容寻址缓存，已合成片段不会再计费；已完成/失败任务不再重跑，所以
 *    第二次调用是幂等的。
 */
export async function recoverAudiobookJobs(
  realm: WorkspaceRealm,
  runtime: AudiobookJobRuntime,
): Promise<AudiobookRecoveryReport> {
  const listed = await listAudiobookJobs(realm);
  const paused: { jobId: string; chapter: string }[] = [];
  const resumed: { jobId: string; chapter: string; status: AudiobookJobStatus }[] = [];
  const skipped: { jobId: string; chapter: string; reason: string }[] = [];
  const errors: { jobId: string; chapter: string; message: string }[] = [];
  const projects = new Map<string, AudiobookProjectRecord | undefined>();
  const chapterOrder = new Map<string, readonly string[]>();
  const loadProject = async (path: string): Promise<AudiobookProjectRecord | undefined> => {
    if (projects.has(path)) return projects.get(path);
    let record: AudiobookProjectRecord | undefined;
    try {
      record = await loadAudiobookProject(realm, path);
    } catch {
      record = undefined;
    }
    projects.set(path, record);
    chapterOrder.set(path, record === undefined ? [] : record.project.source.chapters.map(chapterNameOfSource));
    return record;
  };
  const jobs: AudiobookJobRecord[] = [];
  for (const job of listed) {
    try {
      jobs.push(await loadAudiobookJob(realm, job.id));
      await loadProject(job.projectPath);
    } catch (error) {
      errors.push({ jobId: job.id, chapter: job.chapter, message: error instanceof Error ? error.message : "任务读取失败。" });
    }
  }
  const orderOf = (job: AudiobookJob): number => {
    const chapters = chapterOrder.get(job.projectPath) ?? [];
    const index = chapters.indexOf(job.chapter);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  jobs.sort((left, right) => left.job.projectPath.localeCompare(right.job.projectPath)
    || orderOf(left.job) - orderOf(right.job)
    || left.job.chapter.localeCompare(right.job.chapter, "zh-Hans-CN")
    || left.job.createdAt - right.job.createdAt);
  const latest = new Map<string, AudiobookJobRecord>();
  for (const record of jobs) latest.set(record.job.id, record);

  // 第一轮：残留 running → paused。已在执行的任务只跳过，绝不改状态。
  for (const record of jobs) {
    if (record.job.status !== "running") continue;
    if (isAudiobookJobInFlight(realm, record.job.id)) {
      skipped.push({ jobId: record.job.id, chapter: record.job.chapter, reason: "in-flight" });
      continue;
    }
    try {
      const pausedRecord = await persistJob(realm, {
        ...record.job,
        status: "paused",
        recoveryReason: "进程重启后检测到没有执行者的 running 任务，已标记为暂停。",
        updatedAt: runtime.now(),
      }, record.version);
      latest.set(record.job.id, pausedRecord);
      paused.push({ jobId: record.job.id, chapter: record.job.chapter });
      const project = projects.get(record.job.projectPath);
      if (project !== undefined) {
        await auditJobSafe(realm, runtime, pausedRecord.job, "recovered", project.project);
      }
    } catch (error) {
      if (error instanceof WorkspaceHttpError && error.status === 409) {
        skipped.push({ jobId: record.job.id, chapter: record.job.chapter, reason: "conflict" });
        continue;
      }
      errors.push({
        jobId: record.job.id,
        chapter: record.job.chapter,
        message: error instanceof Error ? error.message : "恢复任务状态失败。",
      });
    }
  }

  // 第二轮：autoResume 的 queued/paused 按章节顺序串行续跑。
  const candidates = [...latest.values()]
    .filter((record) => record.job.autoResume
      && (record.job.status === "queued" || record.job.status === "paused")
      && !isAudiobookJobInFlight(realm, record.job.id))
    .sort((left, right) => left.job.projectPath.localeCompare(right.job.projectPath)
      || orderOf(left.job) - orderOf(right.job)
      || left.job.chapter.localeCompare(right.job.chapter, "zh-Hans-CN"));
  // 非自动续跑的排队/暂停任务只报告，交给用户显式恢复，不擅自计费。
  for (const record of [...latest.values()].sort((left, right) =>
    left.job.projectPath.localeCompare(right.job.projectPath)
    || orderOf(left.job) - orderOf(right.job)
    || left.job.chapter.localeCompare(right.job.chapter, "zh-Hans-CN"))) {
    if (!record.job.autoResume
      && (record.job.status === "queued" || record.job.status === "paused")
      && !isAudiobookJobInFlight(realm, record.job.id)) {
      skipped.push({ jobId: record.job.id, chapter: record.job.chapter, reason: "manual" });
    }
  }
  let ttsKeyPresent = true;
  try {
    requireTtsKey(runtime);
  } catch {
    ttsKeyPresent = false;
  }
  for (const record of candidates) {
    if (!ttsKeyPresent) {
      skipped.push({ jobId: record.job.id, chapter: record.job.chapter, reason: "missing-tts-key" });
      continue;
    }
    if (isAudiobookJobInFlight(realm, record.job.id)) {
      skipped.push({ jobId: record.job.id, chapter: record.job.chapter, reason: "in-flight" });
      continue;
    }
    try {
      const done = await runChapterJob(realm, record.job.id, runtime);
      resumed.push({ jobId: record.job.id, chapter: record.job.chapter, status: done.status });
    } catch (error) {
      errors.push({
        jobId: record.job.id,
        chapter: record.job.chapter,
        message: error instanceof Error ? error.message : "续跑失败。",
      });
    }
  }

  return { scanned: listed.length, paused, resumed, skipped, errors };
}

function asJobRecord(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidJob();
  return value as Readonly<Record<string, unknown>>;
}

function jobText(value: unknown, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.trim() === "")) throw invalidJob();
  return value;
}

function jobRelativePath(value: unknown): string {
  const path = relativePathOrNull(jobText(value));
  if (path === null) throw invalidJob();
  return path;
}

/** 章节名就是脚本文件名，与脚本服务一样不接受路径分隔符或控制字符。 */
function jobChapter(value: unknown): string {
  const chapter = jobText(value);
  if (chapter === "." || chapter === ".." || chapter.includes("/") || chapter.includes("\\") || hasControlCharacter(chapter)) {
    throw invalidJob();
  }
  return chapter;
}

function jobInteger(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalidJob();
  return value;
}

function jobCost(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw invalidJob();
  return value;
}

function jobChoice<T extends string>(value: unknown, options: readonly T[]): T {
  if (typeof value === "string") {
    const found = options.find((option) => option === value);
    if (found !== undefined) return found;
  }
  throw invalidJob();
}

function jobFailures(value: unknown): readonly { readonly segmentId: string; readonly error: string }[] {
  if (!Array.isArray(value)) throw invalidJob();
  const entries: readonly unknown[] = value;
  return entries.map((entry) => {
    const record = asJobRecord(entry);
    return {
      segmentId: jobText(record["segmentId"]),
      error: jobText(record["error"], true),
    };
  });
}

function jobOutputPath(value: unknown): string | null {
  return value === null ? null : jobRelativePath(value);
}

const JOB_WARNING_CODES = ["duration-qc", "duration-unavailable"] as const;

function jobNullableNumber(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidJob();
  return value;
}

/** 告警解析：缺省视为空数组（旧任务文档兼容），形状或代码不对按 422。 */
function jobWarnings(value: unknown): readonly AudiobookJobWarning[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalidJob();
  const entries: readonly unknown[] = value;
  return entries.map((entry) => {
    const record = asJobRecord(entry);
    const segmentId = record["segmentId"];
    if (typeof segmentId !== "string") throw invalidJob();
    return {
      segmentId,
      code: jobChoice(record["code"], JOB_WARNING_CODES),
      message: jobText(record["message"], true),
      expectedSeconds: jobNullableNumber(record["expectedSeconds"]),
      actualSeconds: jobNullableNumber(record["actualSeconds"]),
      ratio: jobNullableNumber(record["ratio"]),
    };
  });
}

function jobOptionalBoolean(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw invalidJob();
  return value;
}

/** 完整校验并重建任务文档：只接受 schemaVersion 1，丢弃未知字段。 */
function normalizeJob(value: unknown): AudiobookJob {
  const record = asJobRecord(value);
  if (record["schemaVersion"] !== AUDIOBOOK_SCHEMA_VERSION) throw invalidJob();
  const id = jobText(record["id"]);
  if (!JOB_ID_PATTERN.test(id)) throw invalidJob();
  const projectPath = jobRelativePath(record["projectPath"]);
  if (!projectPath.startsWith(`${AUDIOBOOK_ROOT}/`)) throw invalidJob();
  const totalSegments = jobInteger(record["totalSegments"]);
  const completedSegments = jobInteger(record["completedSegments"]);
  if (completedSegments > totalSegments) throw invalidJob();
  const recoveryReason = record["recoveryReason"];
  return {
    schemaVersion: AUDIOBOOK_SCHEMA_VERSION,
    id,
    projectPath,
    chapter: jobChapter(record["chapter"]),
    sourcePath: jobRelativePath(record["sourcePath"]),
    status: jobChoice(record["status"], JOB_STATUSES),
    totalSegments,
    completedSegments,
    failedSegments: jobFailures(record["failedSegments"]),
    chars: jobInteger(record["chars"]),
    estimatedCost: jobCost(record["estimatedCost"]),
    actualRequests: jobInteger(record["actualRequests"]),
    cacheHits: record["cacheHits"] === undefined ? 0 : jobInteger(record["cacheHits"]),
    autoResume: jobOptionalBoolean(record["autoResume"]),
    warnings: jobWarnings(record["warnings"]),
    recoveryReason: recoveryReason === undefined || recoveryReason === null
      ? null
      : jobText(recoveryReason, true),
    createdAt: jobInteger(record["createdAt"]),
    updatedAt: jobInteger(record["updatedAt"]),
    outputPath: jobOutputPath(record["outputPath"]),
  };
}
