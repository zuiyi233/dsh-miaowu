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
const HOUR = 60 * 60 * 1_000;
const CACHE = ".oh-story/audiobook/cache";
const TMP = ".oh-story/audiobook/tmp";
const USER_AUDIO = "有声剧/长夜行/音频/第0001章_开篇.mp3";
const ORPHAN_KEY = "a".repeat(64);
const EMPTY_KEY = "b".repeat(64);
const SYMLINK_KEY = "c".repeat(64);
const HEALTHY_KEY = "d".repeat(64);
const ORPHAN_DIR = `${CACHE}/${ORPHAN_KEY}`;
const EMPTY_DIR = `${CACHE}/${EMPTY_KEY}`;
const ORPHAN_AUDIO = `${ORPHAN_DIR}/audio.mp3`;
const EMPTY_AUDIO = `${EMPTY_DIR}/audio.mp3`;
const HEALTHY_AUDIO = `${CACHE}/${HEALTHY_KEY}/audio.mp3`;
const OLD_TMP_DIR = `${TMP}/old-job`;
const OLD_TMP_FILE = `${OLD_TMP_DIR}/part.mp3`;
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
    [`${ORPHAN_DIR}/audio.mp3`]: "orphan-bytes",
    [`${EMPTY_DIR}/meta.json`]: "{}",
    [`${EMPTY_DIR}/audio.mp3`]: "",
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
    // 无 meta 的缓存目录必须超龄才算孤儿；其余缓存目录健康，mtime 只用于守卫。
    [ORPHAN_DIR, NOW - 2 * HOUR],
    [EMPTY_DIR, NOW - 2 * HOUR],
    [`${CACHE}/${HEALTHY_KEY}`, NOW - 2 * HOUR],
    [OLD_TMP_DIR, NOW - 48 * HOUR],
    [`${TMP}/fresh-job`, NOW - 60 * 1_000],
  ]);
  const binary: BinaryFileStore = {
    ...base,
    mtimeMs: async (target) => mtimes.get(target.displayPath),
  };
  return { ...state, base, binary, mtimes };
}

function runtime(fixture: ReturnType<typeof gcFixture>) {
  return { binary: fixture.binary, now: () => NOW };
}

describe("孤儿文件治理", () => {
  it("默认预览零删除：只列出派生孤儿，用户音频与健康缓存不入选", async () => {
    const fixture = gcFixture();
    const before = [...fixture.base.files.keys()];

    const result = await gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: false, now: NOW });

    expect(result.mode).toBe("preview");
    expect(result.deleted).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.candidates.map((candidate) => [candidate.path, candidate.kind]).sort()).toEqual([
      [`${EMPTY_DIR}/audio.mp3`, "empty-audio"],
      [ORPHAN_DIR, "cache-without-meta"],
      [OLD_TMP_DIR, "stale-tmp"],
    ].sort());
    expect(result.totals.bytes).toBe(3 + 2);
    expect(fixture.writes).toEqual([]);
    expect([...fixture.base.files.keys()]).toEqual(before);
    expect(fixture.read(USER_AUDIO)).toBe("user-audio");
    expect(fixture.read(HEALTHY_AUDIO)).toBe("ok");
  });

  it("confirm 只删预览里指定的子集，未请求的候选保留", async () => {
    const fixture = gcFixture();
    const preview = await gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: false, now: NOW });
    const requested = preview.candidates
      .filter((candidate) => candidate.kind !== "stale-tmp")
      .map((candidate) => candidate.path);

    const confirmed = await gcAudiobookFiles(fixture.realm, runtime(fixture), {
      confirm: true,
      paths: requested,
      now: NOW,
    });

    expect(confirmed.mode).toBe("confirmed");
    expect(confirmed.deleted.map((entry) => entry.path).sort()).toEqual(requested.sort());
    expect(confirmed.failed).toEqual([]);
    expect(confirmed.skipped).toEqual([]);
    expect(fixture.base.files.has(ORPHAN_AUDIO)).toBe(false);
    expect(fixture.base.files.has(EMPTY_AUDIO)).toBe(false);
    // 暂存残留未在确认请求里出现：不删。
    expect(fixture.base.files.has(OLD_TMP_FILE)).toBe(true);
    expect(fixture.base.files.has(FRESH_TMP_FILE)).toBe(true);
    expect(fixture.base.files.has(HEALTHY_AUDIO)).toBe(true);
    expect(fixture.read(USER_AUDIO)).toBe("user-audio");
    expect(fixture.read(`${AUDIOBOOK_JOB_ROOT}/old-job.json`)).toBeDefined();
    expect(fixture.read(`${AUDIOBOOK_JOB_ROOT}/new-job.json`)).toBeDefined();
  });

  it("确认缺 paths / 空数组一律 400，零写入", async () => {
    const fixture = gcFixture();
    await expect(gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: true, now: NOW }))
      .rejects.toMatchObject({ status: 400 });
    await expect(gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: true, paths: [], now: NOW }))
      .rejects.toMatchObject({ status: 400 });
    expect(fixture.writes).toEqual([]);
    expect(fixture.base.files.has(ORPHAN_AUDIO)).toBe(true);
  });

  it("includeJobs 且超龄才删历史任务；新任务与非终态任务保留", async () => {
    const seed = memoryRealm({
      [`${AUDIOBOOK_JOB_ROOT}/old-job.json`]: jobDocument({ id: "old-job", updatedAt: NOW - 31 * DAY }),
      [`${AUDIOBOOK_JOB_ROOT}/new-job.json`]: jobDocument({ id: "new-job", updatedAt: NOW - DAY }),
      [`${AUDIOBOOK_JOB_ROOT}/active-job.json`]: jobDocument({ id: "active-job", updatedAt: NOW - 40 * DAY, status: "paused" }),
    });
    const binary = memoryBinaryFileStore();
    binary.files.set(`${AUDIOBOOK_JOB_ROOT}/old-job.json`, new Uint8Array([1]));
    binary.files.set(`${AUDIOBOOK_JOB_ROOT}/new-job.json`, new Uint8Array([1]));
    binary.files.set(`${AUDIOBOOK_JOB_ROOT}/active-job.json`, new Uint8Array([1]));
    const jobPath = `${AUDIOBOOK_JOB_ROOT}/old-job.json`;

    const preview = await gcAudiobookFiles(
      seed.realm,
      { binary, now: () => NOW },
      { confirm: false, includeJobs: true, now: NOW },
    );
    expect(preview.candidates.map((candidate) => candidate.path)).toEqual([jobPath]);

    const removed = await gcAudiobookFiles(
      seed.realm,
      { binary, now: () => NOW },
      { confirm: true, includeJobs: true, paths: [jobPath], now: NOW },
    );
    expect(removed.deleted.map((entry) => entry.path)).toEqual([jobPath]);
    expect(binary.files.has(jobPath)).toBe(false);
    expect(binary.files.has(`${AUDIOBOOK_JOB_ROOT}/new-job.json`)).toBe(true);
    expect(binary.files.has(`${AUDIOBOOK_JOB_ROOT}/active-job.json`)).toBe(true);
  });

  it("切换 includeJobs 后只删预览里出现过的路径，未预览的任务不删", async () => {
    const fixture = gcFixture();
    const jobPath = `${AUDIOBOOK_JOB_ROOT}/old-job.json`;
    // 预览没带 includeJobs：任务文件不在候选里。
    const preview = await gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: false, now: NOW });
    expect(preview.candidates.some((candidate) => candidate.path === jobPath)).toBe(false);
    const previewed = preview.candidates.map((candidate) => candidate.path);

    // 确认时即使扫描带 includeJobs，也只删预览里出现过的路径：任务文件不在请求里。
    const confirmed = await gcAudiobookFiles(fixture.realm, runtime(fixture), {
      confirm: true,
      includeJobs: true,
      paths: previewed,
      now: NOW,
    });
    expect(confirmed.deleted.map((entry) => entry.path).sort()).toEqual([...previewed].sort());
    expect(fixture.read(`${AUDIOBOOK_JOB_ROOT}/old-job.json`)).toBeDefined();
  });

  it("符号链接候选被跳过，不穿越到工作区外", async () => {
    const fixture = gcFixture({ includeSymlink: true });

    const preview = await gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: false, now: NOW });
    expect(preview.candidates.some((candidate) => candidate.path.includes(SYMLINK_KEY))).toBe(false);
    expect(preview.candidates.some((candidate) => candidate.path.includes("escape"))).toBe(false);

    const result = await gcAudiobookFiles(fixture.realm, runtime(fixture), {
      confirm: true,
      paths: [EMPTY_AUDIO],
      now: NOW,
    });
    expect(result.deleted.map((entry) => entry.path)).toEqual([EMPTY_AUDIO]);
    expect(result.failed).toEqual([]);
    expect(fixture.read(USER_AUDIO)).toBe("user-audio");
    expect(fixture.read(SYMLINK_ESCAPE)).toBeUndefined();
    expect(fixture.base.files.has(ORPHAN_AUDIO)).toBe(true);
  });

  it("刚写入或拿不到 mtime 的无 meta 缓存目录不算候选", async () => {
    const fixture = gcFixture();
    fixture.mtimes.set(ORPHAN_DIR, NOW - 60 * 1_000);
    const fresh = await gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: false, now: NOW });
    expect(fresh.candidates.some((candidate) => candidate.path === ORPHAN_DIR)).toBe(false);

    const noMtime = gcFixture();
    noMtime.mtimes.delete(ORPHAN_DIR);
    const unknown = await gcAudiobookFiles(noMtime.realm, runtime(noMtime), { confirm: false, now: NOW });
    expect(unknown.candidates.some((candidate) => candidate.path === ORPHAN_DIR)).toBe(false);
  });

  it("预览后空音频被继续写入：重新扫描不再匹配候选，不删", async () => {
    const fixture = gcFixture();
    await gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: false, now: NOW });
    fixture.base.files.set(EMPTY_AUDIO, new Uint8Array([7]));

    const confirmed = await gcAudiobookFiles(fixture.realm, runtime(fixture), {
      confirm: true,
      paths: [EMPTY_AUDIO],
      now: NOW,
    });

    expect(confirmed.deleted).toEqual([]);
    expect(confirmed.skipped).toEqual([{ path: EMPTY_AUDIO, reason: "not-candidate" }]);
    expect(fixture.base.files.has(EMPTY_AUDIO)).toBe(true);
  });

  it("扫描后、删除前空音频被写入：复核发现非 0 字节，记 changed 不删", async () => {
    const fixture = gcFixture();
    let stats = 0;
    const racing: BinaryFileStore = {
      ...fixture.binary,
      stat: async (target) => {
        if (target.displayPath === EMPTY_AUDIO) {
          stats += 1;
          // 第一次是候选扫描（0 字节），第二次是删除前复核（已写入）。
          if (stats >= 2) return { size: 1 };
        }
        return await fixture.binary.stat(target);
      },
    };

    const confirmed = await gcAudiobookFiles(fixture.realm, { binary: racing, now: () => NOW }, {
      confirm: true,
      paths: [EMPTY_AUDIO],
      now: NOW,
    });

    expect(confirmed.deleted).toEqual([]);
    expect(confirmed.skipped).toEqual([{ path: EMPTY_AUDIO, reason: "changed" }]);
    expect(fixture.base.files.has(EMPTY_AUDIO)).toBe(true);
  });

  it("预览后暂存目录被刷新：重新扫描不再超龄，不删", async () => {
    const fixture = gcFixture();
    await gcAudiobookFiles(fixture.realm, runtime(fixture), { confirm: false, now: NOW });
    fixture.mtimes.set(OLD_TMP_DIR, NOW - 60 * 1_000);

    const confirmed = await gcAudiobookFiles(fixture.realm, runtime(fixture), {
      confirm: true,
      paths: [OLD_TMP_DIR],
      now: NOW,
    });

    expect(confirmed.deleted).toEqual([]);
    expect(confirmed.skipped).toEqual([{ path: OLD_TMP_DIR, reason: "not-candidate" }]);
    expect(fixture.base.files.has(OLD_TMP_FILE)).toBe(true);
  });

  it("扫描后、删除前暂存目录被刷新：复核发现未超龄，记 changed 不删", async () => {
    const fixture = gcFixture();
    let mtimes = 0;
    const racing: BinaryFileStore = {
      ...fixture.binary,
      mtimeMs: async (target) => {
        if (target.displayPath === OLD_TMP_DIR) {
          mtimes += 1;
          // 第一次是候选扫描（超龄），第二次是删除前复核（刚被刷新）。
          return mtimes >= 2 ? NOW - 60 * 1_000 : NOW - 48 * HOUR;
        }
        return await fixture.binary.mtimeMs?.(target);
      },
    };

    const confirmed = await gcAudiobookFiles(fixture.realm, { binary: racing, now: () => NOW }, {
      confirm: true,
      paths: [OLD_TMP_DIR],
      now: NOW,
    });

    expect(confirmed.deleted).toEqual([]);
    expect(confirmed.skipped).toEqual([{ path: OLD_TMP_DIR, reason: "changed" }]);
    expect(fixture.base.files.has(OLD_TMP_FILE)).toBe(true);
  });

  it("删除失败不透传含绝对路径的异常原文", async () => {
    const fixture = gcFixture();
    const failing: BinaryFileStore = {
      ...fixture.binary,
      remove: async () => {
        throw new Error("E:\\secret\\audiobook\\cache\\audio.mp3");
      },
    };

    const confirmed = await gcAudiobookFiles(fixture.realm, { binary: failing, now: () => NOW }, {
      confirm: true,
      paths: [EMPTY_AUDIO],
      now: NOW,
    });

    expect(confirmed.failed).toEqual([{ path: EMPTY_AUDIO, message: "删除失败。" }]);
    expect(JSON.stringify(confirmed)).not.toContain("E:\\secret");
  });
});
