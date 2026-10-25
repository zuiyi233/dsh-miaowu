import { randomUUID } from "node:crypto";
import type { FsTarget } from "@deepseek-ai/dsh-fs";
import { mapFsError, readVersionedFile, WorkspaceHttpError, type WorkspaceRealm } from "../workspace-route.js";
import type { BinaryFileStore } from "./audiobook-binary.js";
import { segmentAudioPath, type CachedAudioExtension } from "./audiobook-cache.js";
import {
  AUDIOBOOK_CACHE_ROOT,
  AUDIOBOOK_SCHEMA_VERSION,
  AUDIOBOOK_TEMP_ROOT,
  AUDIOBOOK_WAVEFORM_ROOT,
  type AudiobookWaveform,
} from "./audiobook-contract.js";
import type { CommandResult, CommandRunner } from "./audiobook-export.js";

/**
 * 片段波形预览（N4-D）：纯函数把 PCM s16le 下采样成 N 个桶峰值，宿主用 ffmpeg
 * 把缓存音频解码成 8 kHz 单声道 PCM 后生成，并按音频缓存键缓存到
 * `.oh-story/audiobook/waveforms/<cacheKey>.json`。
 *
 * ffmpeg 缺失由路由探测后返回 503；解码失败、PCM 为空或超限都明确报错，不返回
 * 一段假波形。缓存键与音频缓存一致，同一片段第二次预览不再起 ffmpeg。
 */

const WAVEFORM_KEY_PATTERN = /^[0-9a-f]{64}$/u;
const WAVEFORM_MAX_BYTES = 512 * 1_024;
const PCM_MAX_BYTES = 64 * 1_024 * 1_024;
const DEFAULT_BUCKETS = 96;
const MAX_BUCKETS = 512;
const SAMPLE_RATE = 8_000;
const DECODE_TIMEOUT_MS = 60_000;
/** ffmpeg 输出 PCM 的固定格式：单声道 s16le 8 kHz。 */
const PCM_ARGS = ["-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le"] as const;

export interface AudiobookWaveformRuntime {
  readonly binary: BinaryFileStore;
  readonly runner: CommandRunner;
}

export interface WaveformRequest {
  readonly cacheKey: string;
  readonly extension: CachedAudioExtension;
  readonly segmentId: string;
  readonly buckets?: number;
}

/** buckets 夹到 1–512：路由先校验，纯函数与服务端共用同一范围。 */
export function waveformBuckets(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_BUCKETS;
  return Math.min(Math.max(value, 1), MAX_BUCKETS);
}

/**
 * PCM s16le（小端有符号 16 位）→ N 个桶峰值。
 *
 * 每个桶覆盖「样本下标区间」上连续的一段，取绝对值最大样本除以 32768（负满幅
 * 取 32768，正满幅 32767），结果在 0–1；空输入返回 N 个 0，奇数尾字节丢弃。
 * 纯同步函数，不读文件、不看时钟，供单测与宿主共用。
 */
export function pcmS16lePeaks(pcm: Uint8Array, buckets: number): number[] {
  const count = waveformBuckets(buckets);
  const peaks = new Array<number>(count).fill(0);
  const samples = Math.floor(pcm.byteLength / 2);
  if (samples === 0) return peaks;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  for (let bucket = 0; bucket < count; bucket += 1) {
    const start = Math.floor(bucket * samples / count);
    const end = Math.max(start + 1, Math.floor((bucket + 1) * samples / count));
    let peak = 0;
    for (let index = start; index < end && index < samples; index += 1) {
      const sample = view.getInt16(index * 2, true);
      const magnitude = Math.abs(sample);
      if (magnitude > peak) peak = magnitude;
    }
    peaks[bucket] = Math.min(1, peak / 32_768);
  }
  return peaks;
}

export function waveformPathFor(cacheKey: string): string {
  return `${AUDIOBOOK_WAVEFORM_ROOT}/${cacheKey}.json`;
}

function cacheKeyOrThrow(key: string): string {
  if (!WAVEFORM_KEY_PATTERN.test(key)) throw new WorkspaceHttpError(400, "缓存键无效。");
  return key;
}

async function waveformTarget(realm: WorkspaceRealm, key: string): Promise<FsTarget> {
  const root = await realm.fs.resolve(AUDIOBOOK_WAVEFORM_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) throw new WorkspaceHttpError(403, "波形缓存目录离开了 DSH 工作目录。");
  const target = await realm.fs.resolve(waveformPathFor(key), { cwd: realm.cwd });
  if (!realm.fs.contains(root, target)) throw new WorkspaceHttpError(403, "波形缓存路径离开了缓存目录。");
  return target;
}

function parseCachedWaveform(content: string, key: string, buckets: number): AudiobookWaveform | undefined {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Readonly<Record<string, unknown>>;
  if (record["schemaVersion"] !== AUDIOBOOK_SCHEMA_VERSION || record["cacheKey"] !== key) return undefined;
  if (record["buckets"] !== buckets) return undefined;
  const peaks = record["peaks"];
  if (!Array.isArray(peaks) || peaks.length !== buckets) return undefined;
  if (!peaks.every((peak) => typeof peak === "number" && Number.isFinite(peak) && peak >= 0 && peak <= 1)) return undefined;
  const durationMs = record["durationMs"];
  if (durationMs !== null && (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0)) return undefined;
  const generatedAt = record["generatedAt"];
  if (typeof generatedAt !== "number" || !Number.isFinite(generatedAt)) return undefined;
  return {
    cacheKey: key,
    segmentId: typeof record["segmentId"] === "string" ? record["segmentId"] : "",
    buckets,
    peaks: peaks as number[],
    sampleRate: SAMPLE_RATE,
    durationMs,
    generatedAt,
  };
}

async function readCachedWaveform(realm: WorkspaceRealm, key: string, buckets: number): Promise<AudiobookWaveform | undefined> {
  const target = await waveformTarget(realm, key);
  let content: string;
  try {
    content = (await readVersionedFile(realm.fs, target, WAVEFORM_MAX_BYTES)).content;
  } catch (error) {
    const mapped = mapFsError(error);
    const status = error instanceof WorkspaceHttpError ? error.status : mapped?.status;
    if (status === 404 || status === 413 || status === 415) return undefined;
    throw mapped ?? error;
  }
  return parseCachedWaveform(content, key, buckets);
}

async function writeCachedWaveform(
  realm: WorkspaceRealm,
  key: string,
  waveform: AudiobookWaveform,
): Promise<void> {
  const target = await waveformTarget(realm, key);
  const document = { schemaVersion: AUDIOBOOK_SCHEMA_VERSION, ...waveform };
  await realm.fs.writeText(
    target,
    `${JSON.stringify(document, undefined, 2)}\n`,
    undefined,
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session }),
  );
}

/** 解码目标：`.oh-story/audiobook/tmp/waveform-<uuid>.pcm`，仍在暂存根内。 */
async function decodeTarget(realm: WorkspaceRealm): Promise<FsTarget> {
  const root = await realm.fs.resolve(AUDIOBOOK_TEMP_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, root)) throw new WorkspaceHttpError(403, "导出临时目录离开了 DSH 工作目录。");
  const target = await realm.fs.resolve(`${AUDIOBOOK_TEMP_ROOT}/waveform-${randomUUID()}.pcm`, { cwd: realm.cwd });
  if (!realm.fs.contains(root, target)) throw new WorkspaceHttpError(403, "波形临时文件离开了临时目录。");
  return target;
}

/**
 * 只读缓存：命中返回波形，缺失/损坏返回 undefined。不探测 ffmpeg、不读音频、
 * 不写任何文件；GET 路由与 POST 的缓存命中分支共用它。
 */
export async function cachedSegmentWaveform(
  realm: WorkspaceRealm,
  request: WaveformRequest,
): Promise<AudiobookWaveform | undefined> {
  const key = cacheKeyOrThrow(request.cacheKey);
  const buckets = waveformBuckets(request.buckets);
  const cached = await readCachedWaveform(realm, key, buckets);
  return cached === undefined ? undefined : { ...cached, segmentId: request.segmentId };
}

/**
 * 读取/生成片段波形（调用方负责在有副作用前探测 ffmpeg）。缓存命中直接返回；
 * 缓存音频缺失或为 0 字节 409；解码失败 500；缓存写失败会抛给调用方，由路由转 500。
 */
export async function segmentWaveform(
  realm: WorkspaceRealm,
  runtime: AudiobookWaveformRuntime,
  request: WaveformRequest,
): Promise<AudiobookWaveform> {
  const key = cacheKeyOrThrow(request.cacheKey);
  const buckets = waveformBuckets(request.buckets);
  const audioRoot = await realm.fs.resolve(AUDIOBOOK_CACHE_ROOT, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, audioRoot)) throw new WorkspaceHttpError(403, "有声剧缓存目录离开了 DSH 工作目录。");
  const audioTarget = await realm.fs.resolve(segmentAudioPath(key, request.extension), { cwd: realm.cwd });
  if (!realm.fs.contains(audioRoot, audioTarget)) throw new WorkspaceHttpError(403, "波形音频路径离开了缓存目录。");
  const audioInfo = await runtime.binary.stat(audioTarget);
  if (audioInfo === undefined || audioInfo.size <= 0) throw new WorkspaceHttpError(409, "片段音频还没有生成完整。");

  const cached = await readCachedWaveform(realm, key, buckets);
  if (cached !== undefined) return { ...cached, segmentId: request.segmentId };

  const pcmTarget = await decodeTarget(realm);
  await runtime.binary.prepare(pcmTarget);
  try {
    let result: CommandResult;
    try {
      result = await runtime.runner.run("ffmpeg", [
        "-v", "error",
        "-y",
        "-i", runtime.binary.processPath(audioTarget),
        ...PCM_ARGS,
        runtime.binary.processPath(pcmTarget),
      ], { timeoutMs: DECODE_TIMEOUT_MS });
    } catch {
      throw new WorkspaceHttpError(500, "ffmpeg 无法执行，生成波形失败。");
    }
    if (result.code !== 0) throw new WorkspaceHttpError(500, "ffmpeg 无法解码缓存音频。");
    const pcm = await runtime.binary.read(pcmTarget, PCM_MAX_BYTES);
    if (pcm === undefined || pcm.byteLength === 0) throw new WorkspaceHttpError(500, "ffmpeg 没有输出可用的 PCM 数据。");
    const peaks = pcmS16lePeaks(pcm, buckets);
    const samples = Math.floor(pcm.byteLength / 2);
    const waveform: AudiobookWaveform = {
      cacheKey: key,
      segmentId: request.segmentId,
      buckets,
      peaks,
      sampleRate: SAMPLE_RATE,
      durationMs: Math.round(samples / SAMPLE_RATE * 1_000),
      generatedAt: Date.now(),
    };
    await writeCachedWaveform(realm, key, waveform);
    return waveform;
  } finally {
    await runtime.binary.remove(pcmTarget).catch(() => undefined);
  }
}
