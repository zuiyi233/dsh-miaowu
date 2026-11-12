import { randomUUID } from "node:crypto";
import type { FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { mapFsError, readVersionedFile, WorkspaceHttpError, type WorkspaceRealm } from "../workspace-route.js";
import {
  AUDIOBOOK_LEASE_FILE,
  AUDIOBOOK_SCHEMA_VERSION,
  type AudiobookLease,
} from "./audiobook-contract.js";

/**
 * 有声剧批量执行租约与后台批次执行器。
 *
 * 跨进程互斥：批量创建后的自动执行、恢复续跑都是付费批次，此前只有进程内守卫，
 * 两个宿主进程可以同时对同一工作区双跑。现在批次开始前先拿
 * `.oh-story/audiobook/lease.json`（读-改-写按版本 CAS，与任务/脚本同套
 * `replaceIfVersion` 语义），持有期间每章结算续期，批次结束释放（写 holder:null
 * 空标记——DSH fs 缺删除 API，文件保留、下次获取覆盖）。他人持有且未过期时 409，
 * 文案带持有方与剩余时间；过期、损坏或已释放的租约按 CAS 接管。
 *
 * 后台化：批次用 `setImmediate` 启动，让出当前请求的响应周期；调用方在同步段
 * 就能拿到租约竞争结果（409 先于 202/200 响应冒出，不做"先答应再异步失败"）。
 * 逐章执行由调用方注入的 `run` 完成，单章失败在任务层显式落盘（failed 状态与
 * 审计），批次不因单章中断；每章结算后续租，续租失败（被其他进程接管）立即
 * 中止剩余章节，防止双跑。进程重启后批次自然消失，任务保持 paused/queued，等
 * 用户显式恢复——不自动续跑是既有决策。
 */

/**
 * 租约 TTL：只需覆盖单章最长执行时间（每章结算都会续期）。按最大口径推导：
 * 默认单章上限 20_000 字符（audiobook-project 默认项目）、语速 4 字/秒
 * （TTS_CHARS_PER_SECOND，时长质检同口径）→ 单章约 5_000 秒音频；实测
 * OpenAI 兼容 TTS 每段秒级返回，吞吐按 ≥3 倍实时计 → 单章墙钟约 1_700 秒，
 * 加上每段 ffprobe（30 秒上限）与 TTS 重试（120 秒超时）余量，取 30 分钟。
 * 更大 `maxCharsPerChapter` 的项目靠逐章续期覆盖；持有进程崩溃后最多 TTL
 * 即可被其他进程接管。
 */
export const AUDIOBOOK_LEASE_TTL_MS = 30 * 60 * 1_000;

const LEASE_MAX_BYTES = 4 * 1_024;
/** CAS 竞争的重试次数：两次都冲突说明并发获取激烈，直接 409 让调用方稍后重试。 */
const LEASE_ACQUIRE_ATTEMPTS = 2;
/** 续期 CAS 同样只重试一次：租约被接管时续期方应让位而不是对抗。 */
const LEASE_RENEW_ATTEMPTS = 2;

/** 持有方标识：宿主进程内随机生成一次，同进程的批次视为同一持有方。 */
const LEASE_HOLDER = `pid-${String(process.pid)}-${randomUUID().slice(0, 8)}`;

/** 批次执行的一项：任务 ID 与章节名（仅用于日志与报告，不做定位依据）。 */
export interface AudiobookBatchEntry {
  readonly jobId: string;
  readonly chapter: string;
}

/** 批次执行选项：`run` 注入单章执行（route 的 deps.runJob / 测试桩）。 */
export interface AudiobookBatchOptions<TRuntime> {
  readonly run: (realm: WorkspaceRealm, jobId: string, runtime: TRuntime) => Promise<unknown>;
  readonly onError?: (message: string, error: unknown) => void;
}

/** 成功获取的租约句柄：释放与续期按 holder 匹配，版本每次操作重新读取。 */
export interface AudiobookBatchLease {
  readonly holder: string;
  readonly expiresAt: number;
}

/** 批次执行对运行时的最小要求：只有时钟（结构化兼容 AudiobookJobRuntime/路由运行时）。 */
export interface AudiobookBatchClock {
  readonly now: () => number;
}

/** 同一工作区同时只允许一个后台批次（进程内守卫，跨进程由租约文件保证）。 */
const activeBatches = new Set<string>();
/** 已启动批次的结算 promise：`audiobookResumeIdle` 等待用，结算后自行移除。 */
const batchSettled = new Map<string, Promise<void>[]>();

function batchKey(realm: WorkspaceRealm): string {
  return realm.root.displayPath;
}

function leaseBase(): string {
  return AUDIOBOOK_LEASE_FILE.slice(0, AUDIOBOOK_LEASE_FILE.lastIndexOf("/"));
}

function invalidLeaseFile(): WorkspaceHttpError {
  return new WorkspaceHttpError(409, "有声剧批量执行租约文件异常，无法读取或覆盖，请检查 .oh-story/audiobook/lease.json。");
}

/** 解析租约文档；坏 JSON、错误 schema 或字段类型不对都视为损坏（可被接管覆盖）。 */
function parseLease(content: string): AudiobookLease | undefined {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Readonly<Record<string, unknown>>;
  if (record["schemaVersion"] !== AUDIOBOOK_SCHEMA_VERSION) return undefined;
  const holder = record["holder"];
  if (holder !== null && typeof holder !== "string") return undefined;
  const parsed: { acquiredAt: number | null; expiresAt: number | null } = { acquiredAt: null, expiresAt: null };
  for (const key of ["acquiredAt", "expiresAt"] as const) {
    const raw = record[key];
    if (raw === null) continue;
    if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
    parsed[key] = raw;
  }
  return { schemaVersion: AUDIOBOOK_SCHEMA_VERSION, holder, ...parsed };
}

/** 解析租约目标并确认它仍在 `.oh-story/audiobook/` 内。 */
async function leaseTarget(realm: WorkspaceRealm): Promise<FsTarget> {
  const root = await realm.fs.resolve(leaseBase(), { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) throw new WorkspaceHttpError(403, "有声剧租约目录离开了 DSH 工作目录。");
  const target = await realm.fs.resolve(AUDIOBOOK_LEASE_FILE, { cwd: realm.cwd });
  if (!realm.fs.contains(root, target)) throw new WorkspaceHttpError(403, "有声剧租约路径离开了租约目录。");
  return target;
}

interface LeaseRead {
  /** undefined 表示文档损坏（可覆盖）；有效文档含 holder 状态。 */
  readonly lease: AudiobookLease | undefined;
  readonly version: string;
}

/** 读租约：缺失返回 undefined；超限/类型异常显式 409（fs 无删除 API，无法自愈）。 */
async function readLease(realm: WorkspaceRealm): Promise<LeaseRead | undefined> {
  const target = await leaseTarget(realm);
  let file: Awaited<ReturnType<typeof readVersionedFile>>;
  try {
    file = await readVersionedFile(realm.fs, target, LEASE_MAX_BYTES);
  } catch (error) {
    const mapped = mapFsError(error);
    const status = error instanceof WorkspaceHttpError ? error.status : mapped?.status;
    if (status === 404) return undefined;
    throw invalidLeaseFile();
  }
  return { lease: parseLease(file.content), version: String(file.version) };
}

async function writeLease(
  realm: WorkspaceRealm,
  document: AudiobookLease,
  intent: { kind: "createIfAbsent" } | { kind: "replaceIfVersion"; version: string },
): Promise<boolean> {
  const target = await leaseTarget(realm);
  try {
    await realm.fs.writeText(
      target,
      `${JSON.stringify(document, undefined, 2)}\n`,
      intent.kind === "createIfAbsent" ? intent : { kind: "replaceIfVersion", version: intent.version as FsVersion },
      undefined,
      realm.sandboxPolicy.resolve({ session: realm.agent.session }),
    );
    return true;
  } catch (error) {
    const mapped = mapFsError(error);
    if (mapped?.status === 412) return false;
    throw mapped ?? error;
  }
}

/** 他人仍持有且未过期的租约 → 409（文案含持有方与剩余秒数）。 */
function heldByOther(lease: AudiobookLease, holder: string, now: number): WorkspaceHttpError | undefined {
  if (lease.holder === null || lease.holder === holder) return undefined;
  const expiresAt = lease.expiresAt ?? 0;
  if (expiresAt <= now) return undefined;
  const remaining = Math.ceil((expiresAt - now) / 1_000);
  return new WorkspaceHttpError(
    409,
    `有声剧批量执行租约由 ${lease.holder} 持有，约 ${String(remaining)} 秒后过期，届时可接管。`,
  );
}

/**
 * 获取批量执行租约：同进程已有批次 409；租约被他人持有且未过期 409；过期/
 * 释放/损坏的文档 CAS 接管。成功即占用进程内批次槽，调用方必须以
 * `releaseAudiobookBatchLease` 收尾（批次执行器的 finally 会释放）。
 */
export async function acquireAudiobookBatchLease(
  realm: WorkspaceRealm,
  now: number,
  options: { readonly holder?: string } = {},
): Promise<AudiobookBatchLease> {
  const key = batchKey(realm);
  if (activeBatches.has(key)) {
    throw new WorkspaceHttpError(409, "有声剧批量执行已在后台进行，请等待其完成或稍后再试。");
  }
  const holder = options.holder ?? LEASE_HOLDER;
  const expiresAt = now + AUDIOBOOK_LEASE_TTL_MS;
  for (let attempt = 0; attempt < LEASE_ACQUIRE_ATTEMPTS; attempt += 1) {
    const existing = await readLease(realm);
    const document: AudiobookLease = {
      schemaVersion: AUDIOBOOK_SCHEMA_VERSION,
      holder,
      acquiredAt: now,
      expiresAt,
    };
    if (existing === undefined) {
      // 文件不存在走 createIfAbsent；412 说明另一进程刚建，重读判定。
      if (await writeLease(realm, document, { kind: "createIfAbsent" })) {
        activeBatches.add(key);
        return { holder, expiresAt };
      }
      continue;
    }
    if (existing.lease !== undefined) {
      const held = heldByOther(existing.lease, holder, now);
      if (held !== undefined) throw held;
    }
    if (await writeLease(realm, document, { kind: "replaceIfVersion", version: existing.version })) {
      activeBatches.add(key);
      return { holder, expiresAt };
    }
  }
  throw new WorkspaceHttpError(409, "有声剧批量执行租约竞争失败，请稍后重试。");
}

/**
 * 续期：读到的租约仍是自己才 CAS 推后过期时间；被接管/释放/文件异常都返回
 * false，调用方据此中止批次（宁可停也不双跑）。
 */
export async function renewAudiobookBatchLease(
  realm: WorkspaceRealm,
  lease: AudiobookBatchLease,
  now: number,
): Promise<boolean> {
  for (let attempt = 0; attempt < LEASE_RENEW_ATTEMPTS; attempt += 1) {
    let existing: LeaseRead | undefined;
    try {
      existing = await readLease(realm);
    } catch {
      // 租约读不出来就无法确认仍归自己：保守让位，不冒险继续双跑。
      return false;
    }
    if (existing === undefined || existing.lease?.holder !== lease.holder) return false;
    const document: AudiobookLease = {
      schemaVersion: AUDIOBOOK_SCHEMA_VERSION,
      holder: lease.holder,
      acquiredAt: existing.lease.acquiredAt,
      expiresAt: now + AUDIOBOOK_LEASE_TTL_MS,
    };
    if (await writeLease(realm, document, { kind: "replaceIfVersion", version: existing.version })) return true;
  }
  return false;
}

/**
 * 释放：只覆盖仍写着自己 holder 的租约（被接管后不动对方的）；进程内批次槽
 * 一并清掉。幂等，可重复调用。
 */
export async function releaseAudiobookBatchLease(realm: WorkspaceRealm, lease: AudiobookBatchLease): Promise<void> {
  activeBatches.delete(batchKey(realm));
  let existing: LeaseRead | undefined;
  try {
    existing = await readLease(realm);
  } catch {
    return;
  }
  if (existing === undefined || existing.lease?.holder !== lease.holder) return;
  const released: AudiobookLease = {
    schemaVersion: AUDIOBOOK_SCHEMA_VERSION,
    holder: null,
    acquiredAt: null,
    expiresAt: null,
  };
  await writeLease(realm, released, { kind: "replaceIfVersion", version: existing.version }).catch(() => undefined);
}

function trackBatchSettled(realm: WorkspaceRealm, finished: Promise<void>): void {
  const key = batchKey(realm);
  const list = batchSettled.get(key) ?? [];
  // finished 已在批次收尾吞掉所有 rejection；settled 供 idle 等待，结算后移除自身防累积。
  const settled = finished.then(
    () => undefined,
    () => undefined,
  );
  const removeSelf = (): void => {
    const current = batchSettled.get(key);
    if (current === undefined) return;
    const index = current.indexOf(settled);
    if (index >= 0) void current.splice(index, 1);
  };
  list.push(settled);
  batchSettled.set(key, list);
  void settled.finally(removeSelf);
}

/**
 * 等待工作区（缺省全部）的后台批次结算。生产代码不等待——请求已即时返回；
 * 供测试与运维脚本观察批次是否跑完。
 */
export async function audiobookResumeIdle(realm?: WorkspaceRealm): Promise<void> {
  const pending = realm === undefined
    ? [...batchSettled.values()].flat()
    : [...(batchSettled.get(batchKey(realm)) ?? [])];
  await Promise.allSettled(pending);
}

/**
 * 逐章执行批次：单章失败不中断（任务层已显式落盘 failed/审计），每章结算后
 * 续期；续期失败说明租约被其他进程接管，立即中止剩余章节防止双跑。
 */
async function runBatchEntries<TRuntime extends AudiobookBatchClock>(
  realm: WorkspaceRealm,
  runtime: TRuntime,
  lease: AudiobookBatchLease,
  entries: readonly AudiobookBatchEntry[],
  run: (realm: WorkspaceRealm, jobId: string, runtime: TRuntime) => Promise<unknown>,
  onError?: (message: string, error: unknown) => void,
): Promise<void> {
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) break;
    try {
      await run(realm, entry.jobId, runtime);
    } catch (error) {
      onError?.(`有声剧任务 ${entry.jobId}（${entry.chapter}）后台执行失败`, error);
    }
    if (index < entries.length - 1 && !await renewAudiobookBatchLease(realm, lease, runtime.now())) {
      onError?.("有声剧批量执行租约被其他进程接管，剩余章节中止（任务保持原状态，可再次恢复）。", undefined);
      return;
    }
  }
}

/** 批次结束的统一收尾：释放租约并结算 tracked promise。 */
function finishBatch(
  realm: WorkspaceRealm,
  lease: AudiobookBatchLease,
  onError: ((message: string, error: unknown) => void) | undefined,
  settle: () => void,
): (outcome: Promise<void>) => Promise<void> {
  return (outcome: Promise<void>) => outcome
    .finally(() => {
      void releaseAudiobookBatchLease(realm, lease)
        .catch((error: unknown) => {
          onError?.("有声剧批量执行租约释放失败", error);
        })
        .finally(() => settle());
    });
}

/**
 * 启动后台批次：同步段完成租约竞争（409 冒给调用方），成功后 `setImmediate`
 * 让出响应周期再逐章执行；批次无论成败都释放租约并清槽。空批次直接返回，
 * 不获取租约。
 */
export function startAudiobookBatch<TRuntime extends AudiobookBatchClock>(
  realm: WorkspaceRealm,
  runtime: TRuntime,
  entries: readonly AudiobookBatchEntry[],
  options: AudiobookBatchOptions<TRuntime> & { readonly now?: () => number; readonly holder?: string },
): Promise<void> {
  if (entries.length === 0) return Promise.resolve();
  const now = options.now ?? runtime.now;
  return (async (): Promise<void> => {
    const lease = await acquireAudiobookBatchLease(
      realm,
      now(),
      options.holder === undefined ? {} : { holder: options.holder },
    );
    let settle: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => { settle = resolve; });
    trackBatchSettled(realm, finished);
    // setImmediate 让出当前请求的响应周期：章节真正开始执行前，调用方先拿到 202/200。
    setImmediate(() => {
      void finishBatch(realm, lease, options.onError, settle)(
        runBatchEntries(realm, runtime, lease, entries, options.run, options.onError)
          .catch((error: unknown) => {
            options.onError?.("有声剧后台批次异常结束", error);
          }),
      );
    });
  })();
}

/** 恢复流程的后台续跑：调用方已持有租约，直接登记 setImmediate 批次。 */
export function launchBatchWithLease<TRuntime extends AudiobookBatchClock>(
  realm: WorkspaceRealm,
  runtime: TRuntime,
  lease: AudiobookBatchLease,
  entries: readonly AudiobookBatchEntry[],
  run: (realm: WorkspaceRealm, jobId: string, runtime: TRuntime) => Promise<unknown>,
  onError?: (message: string, error: unknown) => void,
): void {
  let settle: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => { settle = resolve; });
  trackBatchSettled(realm, finished);
  setImmediate(() => {
    void finishBatch(realm, lease, onError, settle)(
      runBatchEntries(realm, runtime, lease, entries, run, onError)
        .catch((error: unknown) => {
          onError?.("有声剧后台恢复批次异常结束", error);
        }),
    );
  });
}
