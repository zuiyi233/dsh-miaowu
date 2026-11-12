import type { FsTarget } from "@deepseek-ai/dsh-fs";
import { mapFsError, WorkspaceHttpError, type WorkspaceRealm } from "../workspace-route.js";
import type { BinaryFileStore } from "./audiobook-binary.js";
import { segmentAudioPath } from "./audiobook-cache.js";
import { AUDIOBOOK_DURATION_ROOT } from "./audiobook-duration.js";
import {
  AUDIOBOOK_CACHE_ROOT,
  AUDIOBOOK_JOB_ROOT,
  AUDIOBOOK_TEMP_ROOT,
  AUDIOBOOK_WAVEFORM_ROOT,
  type AudiobookGcCandidate,
  type AudiobookGcFailure,
  type AudiobookGcKind,
  type AudiobookGcResult,
  type AudiobookGcSkipped,
} from "./audiobook-contract.js";
import { listAudiobookJobs, loadAudiobookJob } from "./audiobook-jobs.js";

/**
 * 有声剧孤儿文件治理（N4-D）：`POST /oh-story/audiobook/gc`。
 *
 * 只碰 `.oh-story/audiobook/` 下的派生文件：
 * - `cache/<key>/` 缺少 `meta.json` 且目录超过最小年龄（写入中断）→ 整目录候选；
 * - 缓存目录里 0 字节的 `audio.mp3`/`audio.wav` → 单文件候选；
 * - `waveforms/<key>.json`、`durations/<key>.json` 对应的 `cache/<key>/` 下已没有
 *   任何非空音频（音频被清或丢失）→ 单文件候选；两者都是按音频缓存键内容寻址
 *   的派生缓存，删除后随音频重建可再生，键形状不符的陌生文件不认识、不收；
 * - `tmp/<uuid>/` 超过阈值未修改的导出暂存残留 → 整目录候选；
 * - 显式 `includeJobs: true` 时，终态且超龄的任务文件 → 单文件候选。
 *
 * 绝不碰 `有声剧/` 用户音频、`素材/授权.json` 与未超龄的 job。默认只预览、零
 * 删除；`confirm: true` 必须同时给出预览时的候选路径（`paths`），服务端用同一
 * `includeJobs` 重新扫描后只删“请求路径 ∩ 当前候选”，并在删除前逐条复核条件
 * （目录 mtime、0 字节、meta 缺失、音频是否回来了、任务终态/超龄）仍成立，条件
 * 变化只进 `skipped` 不盲删。所有候选先用 `realm.fs.resolve` + `contains` 确认
 * 仍在对应根目录内，再用 `lstat` 拒绝符号链接（不跟随、不穿越）；删目录前再扫
 * 一遍树内符号链接，找不到 mtime 的目录保守跳过。
 */

const DEFAULT_TMP_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_JOB_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;
/** 无 meta 缓存目录的最小年龄：刚写入/正在写入的缓存目录不算孤儿。 */
export const AUDIOBOOK_GC_CACHE_MIN_AGE_MS = 10 * 60 * 1_000;
const MAX_CANDIDATES = 500;
const MAX_TREE_DEPTH = 8;
const AUDIO_FILE_PATTERN = /^audio\.(?:mp3|wav)$/u;
const JOB_FILE_SUFFIX = ".json";
/** 波形/时长缓存按音频缓存键内容寻址：文件名必须是 `<64 位十六进制>.json`。 */
const DERIVED_CACHE_FILE_PATTERN = /^([0-9a-f]{64})\.json$/u;

/** 各候选种类所属的派生根目录：删除与复核都据此把路径夹回对应根内。 */
const CANDIDATE_ROOTS: Readonly<Record<AudiobookGcKind, string>> = {
  "cache-without-meta": AUDIOBOOK_CACHE_ROOT,
  "empty-audio": AUDIOBOOK_CACHE_ROOT,
  "stale-tmp": AUDIOBOOK_TEMP_ROOT,
  "stale-job": AUDIOBOOK_JOB_ROOT,
  "orphan-waveform": AUDIOBOOK_WAVEFORM_ROOT,
  "orphan-duration": AUDIOBOOK_DURATION_ROOT,
};

const ORPHAN_WAVEFORM_REASON = "波形缓存对应的片段音频已不存在，缓存无法再被读取，属于可随音频重建的派生残留。";
const ORPHAN_DURATION_REASON = "时长缓存对应的片段音频已不存在，缓存无法再被读取，属于可随音频重建的派生残留。";

export interface AudiobookGcRuntime {
  readonly binary: BinaryFileStore;
  readonly now?: () => number;
}

export interface AudiobookGcOptions {
  readonly confirm: boolean;
  readonly includeJobs?: boolean;
  /**
   * 预览时展示、确认时要删的候选路径。确认模式必填（非空）；缺省或空数组按 400
   * 拒绝，避免“重新扫描后把没展示过的候选一起删掉”。
   */
  readonly paths?: readonly string[];
  /** 测试/脚本注入的当前时间；缺省用运行时时钟。 */
  readonly now?: number;
  readonly tmpMaxAgeMs?: number;
  readonly jobMaxAgeMs?: number;
}

interface CandidateInternal extends AudiobookGcCandidate {
  readonly directory: boolean;
}

interface ScanLimits {
  readonly now: number;
  readonly tmpMaxAgeMs: number;
  readonly jobMaxAgeMs: number;
}

function invalid(message: string): WorkspaceHttpError {
  return new WorkspaceHttpError(400, message);
}

function scanLimits(runtime: AudiobookGcRuntime, options: AudiobookGcOptions): ScanLimits {
  const now = options.now ?? runtime.now?.() ?? Date.now();
  const tmpMaxAgeMs = options.tmpMaxAgeMs ?? DEFAULT_TMP_MAX_AGE_MS;
  const jobMaxAgeMs = options.jobMaxAgeMs ?? DEFAULT_JOB_MAX_AGE_MS;
  if (!Number.isFinite(tmpMaxAgeMs) || tmpMaxAgeMs < 0) throw invalid("tmpMaxAgeMs 必须是有限的非负数。");
  if (!Number.isFinite(jobMaxAgeMs) || jobMaxAgeMs < 0) throw invalid("jobMaxAgeMs 必须是有限的非负数。");
  return { now, tmpMaxAgeMs, jobMaxAgeMs };
}

async function resolveUnder(realm: WorkspaceRealm, rootPath: string, path: string): Promise<FsTarget> {
  const root = await realm.fs.resolve(rootPath, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) throw new WorkspaceHttpError(403, "有声剧派生目录离开了 DSH 工作目录。");
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  if (!realm.fs.contains(root, target)) throw new WorkspaceHttpError(403, "有声剧派生路径离开了所属目录。");
  return target;
}

/** lstat：符号链接不跟随；缺失返回 undefined，其他错误上抛。 */
async function lstatType(realm: WorkspaceRealm, path: string): Promise<"file" | "directory" | "symlink" | "other" | undefined> {
  try {
    const info = await realm.fs.lstat(path, { cwd: realm.cwd });
    return info?.type;
  } catch (error) {
    const mapped = mapFsError(error);
    const status = error instanceof WorkspaceHttpError ? error.status : mapped?.status;
    if (status === 404) return undefined;
    throw mapped ?? error;
  }
}

async function bytesOf(realm: WorkspaceRealm, binary: BinaryFileStore, target: FsTarget, fallback?: number): Promise<number> {
  const stat = await binary.stat(target);
  if (stat !== undefined) return stat.size;
  if (fallback !== undefined) return fallback;
  const info = await realm.fs.stat(target).catch(() => undefined);
  return info?.type === "file" ? (info.size ?? 0) : 0;
}

/** 目录树字节数：只累加普通文件；遇到符号链接直接计入 0（候选本身另有校验）。 */
async function treeBytes(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  rootPath: string,
  path: string,
  depth = 0,
): Promise<number> {
  if (depth > MAX_TREE_DEPTH) return 0;
  const target = await resolveUnder(realm, rootPath, path);
  const info = await realm.fs.stat(target).catch(() => undefined);
  if (info === undefined) return 0;
  if (info.type !== "directory") return await bytesOf(realm, binary, target, info.size);
  const entries = await realm.fs.listDir(target).catch(() => []);
  let total = 0;
  for (const entry of entries) {
    total += await treeBytes(realm, binary, rootPath, `${path}/${entry.name}`, depth + 1);
  }
  return total;
}

/** 树内是否有符号链接：候选目录只要含链接就整目录跳过，不做“删一半”。 */
async function hasSymlinkInTree(realm: WorkspaceRealm, path: string, depth = 0): Promise<boolean> {
  if (depth > MAX_TREE_DEPTH) return true;
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  const info = await realm.fs.stat(target).catch(() => undefined);
  if (info?.type !== "directory") return false;
  const entries = await realm.fs.listDir(target).catch(() => []);
  for (const entry of entries) {
    const child = `${path}/${entry.name}`;
    if (await lstatType(realm, child) === "symlink") return true;
    if (entry.type === "directory" && await hasSymlinkInTree(realm, child, depth + 1)) return true;
  }
  return false;
}

async function cacheCandidates(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  now: number,
): Promise<CandidateInternal[]> {
  const root = await realm.fs.resolve(AUDIOBOOK_CACHE_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) return [];
  const info = await realm.fs.stat(root).catch(() => undefined);
  if (info?.type !== "directory") return [];
  const entries = await realm.fs.listDir(root).catch(() => []);
  const candidates: CandidateInternal[] = [];
  for (const entry of entries) {
    if (entry.type !== "directory") continue;
    const dirPath = `${AUDIOBOOK_CACHE_ROOT}/${entry.name}`;
    if (await lstatType(realm, dirPath) === "symlink") continue;
    if (await hasSymlinkInTree(realm, dirPath)) continue;
    const metaType = await lstatType(realm, `${dirPath}/meta.json`);
    if (metaType === undefined) {
      // 目录刚建好、meta/audio 还在写入时不能当成孤儿：拿不到 mtime 也保守跳过。
      const target = await realm.fs.resolve(dirPath, { cwd: realm.cwd });
      if (!realm.fs.contains(root, target)) continue;
      const mtime = await binary.mtimeMs?.(target);
      if (mtime === undefined || now - mtime < AUDIOBOOK_GC_CACHE_MIN_AGE_MS) continue;
      candidates.push({
        path: dirPath,
        kind: "cache-without-meta",
        bytes: await treeBytes(realm, binary, AUDIOBOOK_CACHE_ROOT, dirPath),
        reason: "缓存目录缺少 meta.json，属于写入中断的派生文件。",
        directory: true,
      });
      continue;
    }
    // meta 自身是符号链接时无法信任整目录，跳过而不是删掉。
    if (metaType === "symlink") continue;
    const children = await realm.fs.listDir(await realm.fs.resolve(dirPath, { cwd: realm.cwd })).catch(() => []);
    for (const child of children) {
      if (child.type !== "file" || !AUDIO_FILE_PATTERN.test(child.name)) continue;
      const audioPath = `${dirPath}/${child.name}`;
      const audioTarget = await realm.fs.resolve(audioPath, { cwd: realm.cwd });
      if (!realm.fs.contains(root, audioTarget)) continue;
      if (await lstatType(realm, audioPath) === "symlink") continue;
      if (await bytesOf(realm, binary, audioTarget, child.size) === 0) {
        candidates.push({
          path: audioPath,
          kind: "empty-audio",
          bytes: 0,
          reason: "缓存音频为 0 字节，无法作为片段使用。",
          directory: false,
        });
      }
    }
  }
  return candidates;
}

/** 缓存键下是否仍有可用的片段音频：`cache/<key>/audio.mp3|wav` 存在且非空。 */
async function cachedAudioUsable(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  audioRoot: FsTarget,
  key: string,
): Promise<boolean> {
  for (const ext of ["mp3", "wav"] as const) {
    const path = segmentAudioPath(key, ext);
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(audioRoot, target)) continue;
    if (await lstatType(realm, path) !== "file") continue;
    if (await bytesOf(realm, binary, target) > 0) return true;
  }
  return false;
}

/** 从固定路径 `<root>/<64hex>.json` 里取缓存键；形状不符返回 undefined（保守跳过）。 */
function derivedCacheKeyOf(path: string, rootPath: string): string | undefined {
  const match = DERIVED_CACHE_FILE_PATTERN.exec(path.slice(rootPath.length + 1));
  return match?.[1];
}

/**
 * 波形/时长缓存孤儿：文件按音频缓存键内容寻址，对应的 `cache/<key>/` 下已没有
 * 任何非空音频时永远无法再被读取，只剩随音频重建的成本，因此可收为候选。刚写入
 * 或拿不到 mtime 的沿用无 meta 缓存的 10 分钟门槛，避开音频重建进行中的并发窗口；
 * 键形状不符、目录条目与符号链接一律跳过（宁可漏报不误报）。
 */
async function derivedCacheCandidates(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  now: number,
  rootPath: string,
  kind: "orphan-waveform" | "orphan-duration",
  reason: string,
): Promise<CandidateInternal[]> {
  const root = await realm.fs.resolve(rootPath, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) return [];
  const info = await realm.fs.stat(root).catch(() => undefined);
  if (info?.type !== "directory") return [];
  const entries = await realm.fs.listDir(root).catch(() => []);
  const audioRoot = await realm.fs.resolve(AUDIOBOOK_CACHE_ROOT, { cwd: realm.cwd });
  const candidates: CandidateInternal[] = [];
  for (const entry of entries) {
    if (entry.type !== "file") continue;
    const key = DERIVED_CACHE_FILE_PATTERN.exec(entry.name)?.[1];
    if (key === undefined) continue;
    const path = `${rootPath}/${entry.name}`;
    if (await lstatType(realm, path) !== "file") continue;
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(root, target)) continue;
    if (await cachedAudioUsable(realm, binary, audioRoot, key)) continue;
    const mtime = await binary.mtimeMs?.(target);
    if (mtime === undefined || now - mtime < AUDIOBOOK_GC_CACHE_MIN_AGE_MS) continue;
    candidates.push({
      path,
      kind,
      bytes: await bytesOf(realm, binary, target, entry.size),
      reason,
      directory: false,
    });
  }
  return candidates;
}

async function tmpCandidates(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  now: number,
  maxAgeMs: number,
): Promise<CandidateInternal[]> {
  const root = await realm.fs.resolve(AUDIOBOOK_TEMP_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) return [];
  const info = await realm.fs.stat(root).catch(() => undefined);
  if (info?.type !== "directory") return [];
  const entries = await realm.fs.listDir(root).catch(() => []);
  const candidates: CandidateInternal[] = [];
  for (const entry of entries) {
    const path = `${AUDIOBOOK_TEMP_ROOT}/${entry.name}`;
    if (await lstatType(realm, path) === "symlink") continue;
    if (entry.type === "directory" && await hasSymlinkInTree(realm, path)) continue;
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(root, target)) continue;
    const mtime = await binary.mtimeMs?.(target);
    // 拿不到 mtime 就保守跳过：不按“看起来像残留”删除。
    if (mtime === undefined || now - mtime <= maxAgeMs) continue;
    candidates.push({
      path,
      kind: "stale-tmp",
      bytes: entry.type === "directory"
        ? await treeBytes(realm, binary, AUDIOBOOK_TEMP_ROOT, path)
        : await bytesOf(realm, binary, target, entry.size),
      reason: `导出暂存超过 ${String(Math.round(maxAgeMs / 60_000))} 分钟未修改，属于残留。`,
      directory: entry.type === "directory",
    });
  }
  return candidates;
}

async function jobCandidates(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  now: number,
  maxAgeMs: number,
): Promise<CandidateInternal[]> {
  const root = await realm.fs.resolve(AUDIOBOOK_JOB_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) return [];
  const info = await realm.fs.stat(root).catch(() => undefined);
  if (info?.type !== "directory") return [];
  const jobs = await listAudiobookJobs(realm);
  const candidates: CandidateInternal[] = [];
  for (const job of jobs) {
    if (job.status !== "completed" && job.status !== "failed") continue;
    if (now - job.updatedAt <= maxAgeMs) continue;
    const path = `${AUDIOBOOK_JOB_ROOT}/${job.id}.json`;
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(root, target)) continue;
    if (await lstatType(realm, path) !== "file") continue;
    candidates.push({
      path,
      kind: "stale-job",
      bytes: await bytesOf(realm, binary, target),
      reason: `历史任务超过 ${String(Math.round(maxAgeMs / 86_400_000))} 天未更新。`,
      directory: false,
    });
  }
  return candidates;
}

async function scan(
  realm: WorkspaceRealm,
  runtime: AudiobookGcRuntime,
  options: AudiobookGcOptions,
  limits: ScanLimits,
): Promise<CandidateInternal[]> {
  const { now, tmpMaxAgeMs, jobMaxAgeMs } = limits;
  const candidates = [
    ...await cacheCandidates(realm, runtime.binary, now),
    ...await derivedCacheCandidates(realm, runtime.binary, now, AUDIOBOOK_WAVEFORM_ROOT, "orphan-waveform", ORPHAN_WAVEFORM_REASON),
    ...await derivedCacheCandidates(realm, runtime.binary, now, AUDIOBOOK_DURATION_ROOT, "orphan-duration", ORPHAN_DURATION_REASON),
    ...await tmpCandidates(realm, runtime.binary, now, tmpMaxAgeMs),
    ...(options.includeJobs === true ? await jobCandidates(realm, runtime.binary, now, jobMaxAgeMs) : []),
  ];
  candidates.sort((left, right) => left.path.localeCompare(right.path, "zh-Hans-CN"));
  return candidates.slice(0, MAX_CANDIDATES);
}

/** 删除前再扫一遍树内符号链接：任何链接都按 403 拒绝，避免穿越到工作区外。 */
async function assertNoSymlinkInTree(realm: WorkspaceRealm, path: string, depth = 0): Promise<void> {
  if (depth > MAX_TREE_DEPTH) throw new WorkspaceHttpError(409, "暂存目录层级过深，跳过删除。");
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  const info = await realm.fs.stat(target).catch(() => undefined);
  if (info?.type !== "directory") return;
  const entries = await realm.fs.listDir(target).catch(() => []);
  for (const entry of entries) {
    const child = `${path}/${entry.name}`;
    if (await lstatType(realm, child) === "symlink") {
      throw new WorkspaceHttpError(403, "派生目录内包含符号链接，拒绝删除。");
    }
    if (entry.type === "directory") await assertNoSymlinkInTree(realm, child, depth + 1);
  }
}

async function deleteCandidate(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  candidate: CandidateInternal,
): Promise<void> {
  const rootPath = CANDIDATE_ROOTS[candidate.kind];
  const target = await resolveUnder(realm, rootPath, candidate.path);
  if (await lstatType(realm, candidate.path) === "symlink") {
    throw new WorkspaceHttpError(403, "候选路径是符号链接，拒绝删除。");
  }
  if (!candidate.directory) {
    await binary.remove(target);
    return;
  }
  await assertNoSymlinkInTree(realm, candidate.path);
  if (binary.removeTree !== undefined) {
    await binary.removeTree(target);
    return;
  }
  // 没有递归删除能力的后端不做“删一半”的降级：明确失败，等调用方人工处理。
  throw new WorkspaceHttpError(500, "当前二进制存储不支持递归删除目录。");
}

/** 任务文件的 ID 从固定路径里取：`.oh-story/audiobook/jobs/<id>.json`。 */
function jobIdOfCandidate(path: string): string {
  return path.slice(AUDIOBOOK_JOB_ROOT.length + 1, path.length - JOB_FILE_SUFFIX.length);
}

/**
 * 删除前复核候选条件：预览到确认之间文件可能被继续写入（空音频写完、meta 落盘、
 * 目录又被动过、任务被重新执行）。任何条件不再成立都返回 true，调用方只把路径
 * 记进 `skipped`，不冒险删除。
 */
async function candidateChanged(
  realm: WorkspaceRealm,
  binary: BinaryFileStore,
  candidate: CandidateInternal,
  limits: ScanLimits,
): Promise<boolean> {
  switch (candidate.kind) {
    case "cache-without-meta": {
      if (await lstatType(realm, candidate.path) !== "directory") return true;
      if (await hasSymlinkInTree(realm, candidate.path)) return true;
      if (await lstatType(realm, `${candidate.path}/meta.json`) !== undefined) return true;
      const target = await resolveUnder(realm, AUDIOBOOK_CACHE_ROOT, candidate.path);
      const mtime = await binary.mtimeMs?.(target);
      return mtime === undefined || limits.now - mtime < AUDIOBOOK_GC_CACHE_MIN_AGE_MS;
    }
    case "empty-audio": {
      if (await lstatType(realm, candidate.path) !== "file") return true;
      const target = await resolveUnder(realm, AUDIOBOOK_CACHE_ROOT, candidate.path);
      return await bytesOf(realm, binary, target) !== 0;
    }
    case "stale-tmp": {
      const type = await lstatType(realm, candidate.path);
      if (type === undefined || type === "symlink") return true;
      const target = await resolveUnder(realm, AUDIOBOOK_TEMP_ROOT, candidate.path);
      const mtime = await binary.mtimeMs?.(target);
      return mtime === undefined || limits.now - mtime <= limits.tmpMaxAgeMs;
    }
    case "orphan-waveform":
    case "orphan-duration": {
      if (await lstatType(realm, candidate.path) !== "file") return true;
      const key = derivedCacheKeyOf(candidate.path, CANDIDATE_ROOTS[candidate.kind]);
      if (key === undefined) return true;
      const audioRoot = await realm.fs.resolve(AUDIOBOOK_CACHE_ROOT, { cwd: realm.cwd });
      // 音频回来了：缓存不再孤儿，删掉会白白损失一次有效命中。
      if (await cachedAudioUsable(realm, binary, audioRoot, key)) return true;
      const target = await resolveUnder(realm, CANDIDATE_ROOTS[candidate.kind], candidate.path);
      const mtime = await binary.mtimeMs?.(target);
      return mtime === undefined || limits.now - mtime < AUDIOBOOK_GC_CACHE_MIN_AGE_MS;
    }
    case "stale-job": {
      if (await lstatType(realm, candidate.path) !== "file") return true;
      try {
        const current = (await loadAudiobookJob(realm, jobIdOfCandidate(candidate.path))).job;
        if (current.status !== "completed" && current.status !== "failed") return true;
        return limits.now - current.updatedAt <= limits.jobMaxAgeMs;
      } catch {
        // 任务文件读不出来就无法确认它仍是终态/超龄，保守跳过。
        return true;
      }
    }
  }
}

/**
 * 治理入口：预览零删除；确认后只删除“请求路径 ∩ 重新扫描的候选”，删除前逐条
 * 复核条件，未预览/条件变化/切换 includeJobs 带来的任务文件都不删。候选上限
 * 500，超过的部分下一轮再处理，避免一次请求产生无界删除。
 */
export async function gcAudiobookFiles(
  realm: WorkspaceRealm,
  runtime: AudiobookGcRuntime,
  options: AudiobookGcOptions,
): Promise<AudiobookGcResult> {
  const limits = scanLimits(runtime, options);
  const candidates = await scan(realm, runtime, options, limits);
  const totals = {
    files: candidates.length,
    bytes: candidates.reduce((sum, candidate) => sum + candidate.bytes, 0),
  };
  const deleted: { path: string; bytes: number }[] = [];
  const failed: AudiobookGcFailure[] = [];
  const skipped: AudiobookGcSkipped[] = [];
  if (options.confirm) {
    const requested = options.paths ?? [];
    if (requested.length === 0) throw invalid("确认删除必须提供预览时的候选路径列表（paths）。");
    const byPath = new Map(candidates.map((candidate) => [candidate.path, candidate] as const));
    for (const path of new Set(requested)) {
      const candidate = byPath.get(path);
      if (candidate === undefined) {
        skipped.push({ path, reason: "not-candidate" });
        continue;
      }
      try {
        if (await candidateChanged(realm, runtime.binary, candidate, limits)) {
          skipped.push({ path, reason: "changed" });
          continue;
        }
        await deleteCandidate(realm, runtime.binary, candidate);
        deleted.push({ path: candidate.path, bytes: candidate.bytes });
      } catch (error) {
        // 条件复核抛 409（例如暂存目录层级过深）同样只跳过，不盲删。
        if (error instanceof WorkspaceHttpError && error.status === 409) {
          skipped.push({ path, reason: "changed" });
          continue;
        }
        failed.push({
          path,
          // 不透传 fs/未知异常原文（可能含绝对路径）；WorkspaceHttpError 的文案是固定中文。
          message: error instanceof WorkspaceHttpError ? error.message : "删除失败。",
        });
      }
    }
  }
  return {
    mode: options.confirm ? "confirmed" : "preview",
    includeJobs: options.includeJobs === true,
    candidates: candidates.map((candidate) => ({
      path: candidate.path,
      kind: candidate.kind,
      bytes: candidate.bytes,
      reason: candidate.reason,
    })),
    totals,
    deleted,
    failed,
    skipped,
  };
}
