import { describe, expect, it } from "vitest";
import { memoryBinaryFileStore } from "../src/services/audiobook-binary.js";
import {
  AUDIOBOOK_JOB_ROOT,
  type AudiobookJob,
} from "../src/services/audiobook-contract.js";
import { gcAudiobookFiles } from "../src/services/audiobook-gc.js";
import type { BinaryFileStore } from "../src/services/audiobook-binary.js";
import { memoryRealm } from "./audiobook-fixtures.js";

const NOW = 1_760_000_000_000;
const DAY = 24 * 60 * 60 * 1_000;
const CACHE = ".oh-story/audiobook/cache";
const TMP = ".oh-story/audiobook/tmp";
const USER_AUDIO = "有声剧/长夜行/音频/第0001章_开篇.mp3";
const ORPHAN_KEY = "a".repeat(64);
const EMPTY_KEY = "b".repeat(64);
const SYMLINK_KEY = "c".repeat(64);
const HEALTHY_KEY = "d".repeat(64);
const ORPHAN_AUDIO = `${CACHE}/${ORPHAN_KEY}/audio.mp3`;
const EMPTY_AUDIO = `${CACHE}/${EMPTY_KEY}/audio.mp3`;
const HEALTHY_AUDIO = `${CACHE}/${HEALTHY_KEY}/audio.mp3`;
const OLD_TMP_FILE = `${TMP}/old-job/part.mp3`;
const FRESH_TMP_FILE = `${TMP}/fresh-job/part.mp3`;
const SYMLINK_ESCAPE = `${CACHE}/${SYMLINK_KEY}/escape`;

interface JobSeedOptions {
  readonly id: string;
  readonly updatedAt: number;
  readonly status?: AudiobookJob["status"];
}

function jobDocument(options: JobSeedOptions): string {
  const job: AudiobookJob = {
    schemaVersion: 1,
    id: options.id,
    projectPath: "有声剧/长夜行/project.json",
    chapter: "第0001章_开篇",
    sourcePath: "正文/第0001章_开篇.md",
    status: options.status ?? "completed",
    totalSegments: 1,
    completedSegments: 1,
    failedSegments: [],
    chars: 3,
    estimatedCost: 0.000045,
    actualRequests: 1,
    cacheHits: 0,
    autoResume: false,
    warnings: [],
    recoveryReason: null,
    createdAt: NOW - 40 * DAY,
    updatedAt: options.updatedAt,
    outputPath: null,
  };
  return JSON.stringify(job);
}

/** 孤儿治理夹具：用户音频、健康缓存、无 meta 缓存、零字节音频、新旧暂存与历史任务各一份。 */
function gcFixture(options: { readonly includeSymlink?: boolean } = {}) {
  const state = memoryRealm({
    [USER_AUDIO]: "user-audio",
    [`${CACHE}/${ORPHAN_KEY}/audio.mp3`]: "orphan-bytes",
    [`${CACHE}/${EMPTY_KEY}/meta.json`]: "{}",
    [`${CACHE}/${EMPTY_KEY}/audio.mp3`]: "",
    [`${CACHE}/${HEALTHY_KEY}/meta.json`]: "{}",
    [`${CACHE}/${HEALTHY_KEY}/audio.mp3`]: "ok",
    [OLD_TMP_FILE]: "old-temp",
    [FRESH_TMP_FILE]: "fresh-temp",
    [`${AUDIOBOOK_JOB_ROOT}/old-job.json`]: jobDocument({ id: "old-job", updatedAt: NOW - 31 * DAY }),
    [`${AUDIOBOOK_JOB_ROOT}/new-job.json`]: jobDocument({ id: "new-job", updatedAt: NOW - DAY }),
  }, options.includeSymlink === true ? { symlinks: [SYMLINK_ESCAPE] } : {});
  const base = memoryBinaryFileStore();
  base.files.set(ORPHAN_AUDIO, new Uint8Array([1, 2, 3]));
  base.files.set(EMPTY_AUDIO, new Uint8Array());
  base.files.set(HEALTHY_AUDIO, new Uint8Array([9]));
  base.files.set(OLD_TMP_FILE, new Uint8Array([1, 2]));
  base.files.set(FRESH_TMP_FILE, new Uint8Array([3]));
  const mtimes = new Map<string, number>([
    [`${TMP}/old-job`, NOW - 48 * 60 * 60 * 1_000],
    [`${TMP}/fresh-job`, NOW - 60 * 1_000],
  ]);
  const binary: BinaryFileStore = {
    ...base,
    mtimeMs: async (target) => mtimes.get(target.displayPath),
  };
  return { ...state, base, binary };
}

describe("孤儿文件治理", () => {
  it("默认预览零删除：只列出派生孤儿，用户音频与健康缓存不入选", async () => {
    const fixture = gcFixture();
    const before = [...fixture.base.files.keys()];

    const result = await gcAudiobookFiles(fixture.realm, { binary: fixture.binary, now: () => NOW }, { confirm: false, now: NOW });

    expect(result.mode).toBe("preview");
    expect(result.deleted).toEqual([]);
    expect(result.candidates.map((candidate) => [candidate.path, candidate.kind]).sort()).toEqual([
      [`${CACHE}/${EMPTY_KEY}/audio.mp3`, "empty-audio"],
      [`${CACHE}/${ORPHAN_KEY}`, "cache-without-meta"],
      [OLD_TMP_FILE.replace(/\/part\.mp3$/u, ""), "stale-tmp"],
    ].sort());
    expect(result.totals.bytes).toBe(3 + 2);
    expect(fixture.writes).toEqual([]);
    expect([...fixture.base.files.keys()]).toEqual(before);
    expect(fixture.read(USER_AUDIO)).toBe("user-audio");
    expect(fixture.read(`${CACHE}/${HEALTHY_KEY}/audio.mp3`)).toBe("ok");
  });

  it("confirm 只删孤儿：用户音频、健康缓存与新暂存保留，默认不动 job 历史", async () => {
    const fixture = gcFixture();

    const result = await gcAudiobookFiles(fixture.realm, { binary: fixture.binary, now: () => NOW }, { confirm: true, now: NOW });

    expect(result.mode).toBe("confirmed");
    expect(result.failed).toEqual([]);
    expect(result.deleted).toHaveLength(3);
    expect(fixture.base.files.has(ORPHAN_AUDIO)).toBe(false);
    expect(fixture.base.files.has(EMPTY_AUDIO)).toBe(false);
    expect(fixture.base.files.has(OLD_TMP_FILE)).toBe(false);
    expect(fixture.base.files.has(FRESH_TMP_FILE)).toBe(true);
    expect(fixture.base.files.has(HEALTHY_AUDIO)).toBe(true);
    expect(fixture.read(USER_AUDIO)).toBe("user-audio");
    expect(fixture.read(`${AUDIOBOOK_JOB_ROOT}/old-job.json`)).toBeDefined();
    expect(fixture.read(`${AUDIOBOOK_JOB_ROOT}/new-job.json`)).toBeDefined();
  });

  it("includeJobs 且超龄才删历史任务；新任务与非终态任务保留", async () => {
    const oldJob = jobDocument({ id: "old-job", updatedAt: NOW - 31 * DAY });
    const newJob = jobDocument({ id: "new-job", updatedAt: NOW - DAY });
    const activeJob = jobDocument({ id: "active-job", updatedAt: NOW - 40 * DAY, status: "paused" });
    const seed = memoryRealm({
      [`${AUDIOBOOK_JOB_ROOT}/old-job.json`]: oldJob,
      [`${AUDIOBOOK_JOB_ROOT}/new-job.json`]: newJob,
      [`${AUDIOBOOK_JOB_ROOT}/active-job.json`]: activeJob,
    });
    const binary = memoryBinaryFileStore();
    binary.files.set(`${AUDIOBOOK_JOB_ROOT}/old-job.json`, new Uint8Array([1]));
    binary.files.set(`${AUDIOBOOK_JOB_ROOT}/new-job.json`, new Uint8Array([1]));
    binary.files.set(`${AUDIOBOOK_JOB_ROOT}/active-job.json`, new Uint8Array([1]));
    const result = await gcAudiobookFiles(
      seed.realm,
      { binary, now: () => NOW },
      { confirm: false, includeJobs: true, now: NOW },
    );

    expect(result.candidates.map((candidate) => candidate.path)).toEqual([`${AUDIOBOOK_JOB_ROOT}/old-job.json`]);

    const removed = await gcAudiobookFiles(
      seed.realm,
      { binary, now: () => NOW },
      { confirm: true, includeJobs: true, now: NOW },
    );
    expect(removed.deleted.map((entry) => entry.path)).toEqual([`${AUDIOBOOK_JOB_ROOT}/old-job.json`]);
    expect(binary.files.has(`${AUDIOBOOK_JOB_ROOT}/old-job.json`)).toBe(false);
    expect(binary.files.has(`${AUDIOBOOK_JOB_ROOT}/new-job.json`)).toBe(true);
    expect(binary.files.has(`${AUDIOBOOK_JOB_ROOT}/active-job.json`)).toBe(true);
  });

  it("符号链接候选被跳过，不穿越到工作区外", async () => {
    const fixture = gcFixture({ includeSymlink: true });

    const preview = await gcAudiobookFiles(fixture.realm, { binary: fixture.binary, now: () => NOW }, { confirm: false, now: NOW });
    expect(preview.candidates.some((candidate) => candidate.path.includes(SYMLINK_KEY))).toBe(false);
    expect(preview.candidates.some((candidate) => candidate.path.includes("escape"))).toBe(false);

    const result = await gcAudiobookFiles(fixture.realm, { binary: fixture.binary, now: () => NOW }, { confirm: true, now: NOW });
    expect(result.deleted.some((entry) => entry.path.includes(SYMLINK_KEY))).toBe(false);
    expect(result.failed).toEqual([]);
    expect(fixture.read(USER_AUDIO)).toBe("user-audio");
    // 目录 b 的零字节音频照常删除，含链接的目录 c 原样保留。
    expect(fixture.base.files.has(EMPTY_AUDIO)).toBe(false);
    expect(fixture.read(SYMLINK_ESCAPE)).toBeUndefined();
  });
});
