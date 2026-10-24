import type { FsTarget } from "@deepseek-ai/dsh-fs";
import { mapFsError, WorkspaceHttpError, type WorkspaceRealm } from "../workspace-route.js";
import type { BinaryFileStore } from "./audiobook-binary.js";
import {
  AUDIOBOOK_CACHE_ROOT,
  AUDIOBOOK_JOB_ROOT,
  AUDIOBOOK_TEMP_ROOT,
  type AudiobookGcCandidate,
  type AudiobookGcFailure,
  type AudiobookGcResult,
} from "./audiobook-contract.js";
import { listAudiobookJobs } from "./audiobook-jobs.js";

/**
 * 有声剧孤儿文件治理（N4-D）：`POST /oh-story/audiobook/gc`。
 *
 * 只碰 `.oh-story/audiobook/` 下的派生文件：
 * - `cache/<key>/` 缺少 `meta.json`（写入中断）→ 整目录候选；
 * - 缓存目录里 0 字节的 `audio.mp3`/`audio.wav` → 单文件候选；
 * - `tmp/<uuid>/` 超过阈值未修改的导出暂存残留 → 整目录候选；
 * - 显式 `includeJobs: true` 时，终态且超龄的任务文件 → 单文件候选。
 *
 * 绝不碰 `有声剧/` 用户音频、`素材/授权.json` 与未超龄的 job。默认只预览、零
 * 删除；`confirm: true` 才删。所有候选先用 `realm.fs.resolve` + `contains` 确认
 * 仍在对应根目录内，再用 `lstat` 拒绝符号链接（不跟随、不穿越）；删目录前再扫
 * 一遍树内符号链接，找不到 mtime 的暂存目录保守跳过。
 */

const DEFAULT_TMP_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_JOB_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;
const MAX_CANDIDATES = 500;
const MAX_TREE_DEPTH = 8;
const AUDIO_FILE_PATTERN = /^audio\.(?:mp3|wav)$/u;

export interface AudiobookGcRuntime {
  readonly binary: BinaryFileStore;
  readonly now?: () => number;
}

export interface AudiobookGcOptions {
  readonly confirm: boolean;
  readonly includeJobs?: boolean;
  /** 测试/脚本注入的当前时间；缺省用运行时时钟。 */
  readonly now?: number;
  readonly tmpMaxAgeMs?: number;
  readonly jobMaxAgeMs?: number;
}

interface CandidateInternal extends AudiobookGcCandidate {
  readonly directory: boolean;
}

function invalid(message: string): WorkspaceHttpError {
  return new WorkspaceHttpError(400, message);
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

async function cacheCandidates(realm: WorkspaceRealm, binary: BinaryFileStore): Promise<CandidateInternal[]> {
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
): Promise<CandidateInternal[]> {
  const now = options.now ?? runtime.now?.() ?? Date.now();
  const tmpMaxAgeMs = options.tmpMaxAgeMs ?? DEFAULT_TMP_MAX_AGE_MS;
  const jobMaxAgeMs = options.jobMaxAgeMs ?? DEFAULT_JOB_MAX_AGE_MS;
  if (!Number.isFinite(tmpMaxAgeMs) || tmpMaxAgeMs < 0) throw invalid("tmpMaxAgeMs 必须是有限的非负数。");
  if (!Number.isFinite(jobMaxAgeMs) || jobMaxAgeMs < 0) throw invalid("jobMaxAgeMs 必须是有限的非负数。");
  const candidates = [
    ...await cacheCandidates(realm, runtime.binary),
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
  const rootPath = candidate.kind === "stale-job" ? AUDIOBOOK_JOB_ROOT : candidate.kind === "stale-tmp" ? AUDIOBOOK_TEMP_ROOT : AUDIOBOOK_CACHE_ROOT;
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

/**
 * 治理入口：预览零删除；确认后只删扫描出的候选并逐条报告成功/失败。候选上限
 * 500，超过的部分下一轮再处理，避免一次请求产生无界删除。
 */
export async function gcAudiobookFiles(
  realm: WorkspaceRealm,
  runtime: AudiobookGcRuntime,
  options: AudiobookGcOptions,
): Promise<AudiobookGcResult> {
  const candidates = await scan(realm, runtime, options);
  const totals = {
    files: candidates.length,
    bytes: candidates.reduce((sum, candidate) => sum + candidate.bytes, 0),
  };
  const deleted: { path: string; bytes: number }[] = [];
  const failed: AudiobookGcFailure[] = [];
  if (options.confirm) {
    for (const candidate of candidates) {
      try {
        await deleteCandidate(realm, runtime.binary, candidate);
        deleted.push({ path: candidate.path, bytes: candidate.bytes });
      } catch (error) {
        failed.push({
          path: candidate.path,
          message: error instanceof Error ? error.message : "删除失败。",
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
  };
}
