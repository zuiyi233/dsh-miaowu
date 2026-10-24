import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AUDIOBOOK_AUDIT_FILE, AUDIOBOOK_JOB_ROOT, type AudiobookJob, type AudiobookProject } from "../src/services/audiobook-contract.js";
import { readAudiobookAudit } from "../src/services/audiobook-audit.js";
import {
  createChapterJob,
  createChapterJobs,
  listAudiobookJobs,
  loadAudiobookJob,
  planChapterBatch,
  recoverAudiobookJobs,
  runChapterJob,
  type AudiobookJobRuntime,
} from "../src/services/audiobook-jobs.js";
import { durationQcWarning } from "../src/services/audiobook-duration.js";
import { loadAudiobookProject } from "../src/services/audiobook-project.js";
import { OpenAiCompatibleTtsClient, type TtsClient } from "../src/services/audiobook-tts.js";
import type { CommandResult, CommandRunner } from "../src/services/audiobook-export.js";
import { memoryBinaryFileStore } from "../src/services/audiobook-binary.js";
import { memoryRealm } from "./audiobook-fixtures.js";

const PROJECT_PATH = "有声剧/长夜行/project.json";
const SECRET = "sk-n4d-secret";
const NOW = 1_760_000_000_000;

const TTS = {
  baseUrl: "https://api.example.com/v1",
  model: "tts-1",
  responseFormat: "mp3" as const,
  speed: 1,
  pricePerMillionChars: 15,
  maxCharsPerChapter: 20_000,
  concurrency: 2,
};

function chapterName(index: number): string {
  return `第${String(index).padStart(4, "0")}章_样本`;
}

function sourcePathFor(index: number): string {
  return `正文/${chapterName(index)}.md`;
}

interface SampleBook {
  readonly chapters: readonly string[];
  readonly sources: readonly string[];
  readonly texts: Readonly<Record<string, string>>;
  readonly seed: Record<string, string>;
  readonly project: AudiobookProject;
}

/** N 章样本：每章一章一源一脚本，源文件 sha256 与脚本一致，可直接过新鲜度门禁。 */
function sampleBook(count: number): SampleBook {
  const chapters = Array.from({ length: count }, (_, index) => chapterName(index + 1));
  const sources = chapters.map((_, index) => sourcePathFor(index + 1));
  const texts: Record<string, string> = {};
  const seed: Record<string, string> = {};
  chapters.forEach((chapter, index) => {
    const source = sources[index] ?? "";
    const text = `${String(index + 1)}号章节的旁白。`;
    texts[chapter] = text;
    seed[source] = text;
    seed[`有声剧/长夜行/脚本/${chapter}.json`] = JSON.stringify({
      schemaVersion: 1,
      chapter,
      sourcePath: source,
      sourceSha256: createHash("sha256").update(text, "utf8").digest("hex"),
      segments: [{
        id: "s-1",
        kind: "narration",
        speakerId: "narrator",
        text,
        sourceStart: 0,
        sourceEnd: text.length,
      }],
    });
  });
  const project: AudiobookProject = {
    schemaVersion: 1,
    source: { bookRoot: "正文", chapters: sources },
    tts: TTS,
    cast: [{ id: "narrator", name: "旁白", kind: "narrator", voice: "alloy" }],
    cues: [],
    export: { mp3BitrateKbps: 192, sampleRate: 44_100, channels: 2, loudnessLufs: -16, truePeakDbtp: -1.5, subtitles: [] },
    rights: { voiceCloning: false },
  };
  seed[PROJECT_PATH] = JSON.stringify(project);
  return { chapters, sources, texts, seed, project };
}

function chapterAt(book: SampleBook, index: number): string {
  return book.chapters[index] ?? "";
}

const unusedTts: TtsClient = {
  synthesize: () => Promise.reject(new Error("本用例不应调用 TTS。")),
};

function runtimeFor(
  tts: TtsClient = unusedTts,
  env: Readonly<Record<string, string | undefined>> = { OH_STORY_TTS_API_KEY: SECRET },
  runner?: CommandRunner,
): AudiobookJobRuntime {
  return {
    tts,
    binary: memoryBinaryFileStore(),
    now: () => NOW,
    env,
    ...(runner === undefined ? {} : { runner }),
  };
}

function jobDocument(book: SampleBook, id: string, chapter: string, overrides: Partial<AudiobookJob> = {}): string {
  const job: AudiobookJob = {
    schemaVersion: 1,
    id,
    projectPath: PROJECT_PATH,
    chapter,
    sourcePath: book.sources[book.chapters.indexOf(chapter)] ?? "",
    status: "queued",
    totalSegments: 1,
    completedSegments: 0,
    failedSegments: [],
    chars: 10,
    estimatedCost: 0.00015,
    actualRequests: 0,
    cacheHits: 0,
    autoResume: false,
    warnings: [],
    recoveryReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    outputPath: null,
    ...overrides,
  };
  return JSON.stringify(job);
}

describe("批量创建", () => {
  it("24 章一次创建 24 个任务，重复调用零新增且全部标记 skipped", async () => {
    const book = sampleBook(24);
    const { realm } = memoryRealm(book.seed);
    const runtime = runtimeFor();
    const record = await loadAudiobookProject(realm, PROJECT_PATH);

    const created = await createChapterJobs(realm, record, book.chapters, runtime, { autoResume: true });

    expect(created.jobs).toHaveLength(24);
    expect(created.skipped).toEqual([]);
    expect(new Set(created.jobs.map((job) => job.chapter))).toEqual(new Set(book.chapters));
    expect(created.jobs.every((job) => job.autoResume)).toBe(true);
    expect(await listAudiobookJobs(realm)).toHaveLength(24);
    const audit = await readAudiobookAudit(realm, 100);
    expect(audit.summary.events.created).toBe(24);

    const again = await createChapterJobs(realm, record, book.chapters, runtime);
    expect(again.jobs).toHaveLength(0);
    expect(again.skipped).toHaveLength(24);
    expect(again.skipped.every((item) => item.reason === "active")).toBe(true);
    expect(await listAudiobookJobs(realm)).toHaveLength(24);
    expect((await readAudiobookAudit(realm, 100)).summary.events.created).toBe(24);
  });

  it("批量预览零写入，超过 200 章直接 400", async () => {
    const book = sampleBook(3);
    const { realm, writes } = memoryRealm(book.seed);
    const record = await loadAudiobookProject(realm, PROJECT_PATH);
    const runtime = runtimeFor();

    const preview = await planChapterBatch(realm, record, book.chapters, runtime);
    expect(preview.estimates.map((item) => item.chapter)).toEqual(book.chapters);
    expect(preview.total.segments).toBe(3);
    expect(preview.skipped).toEqual([]);
    expect(writes).toEqual([]);

    const tooMany = Array.from({ length: 201 }, (_, index) => `第${String(index + 1)}章_不存在`);
    await expect(planChapterBatch(realm, record, tooMany, runtime)).rejects.toMatchObject({ status: 400 });
  });

  it("脚本缺失的章节进 skipped，单章仍按原有逻辑拒绝", async () => {
    const book = sampleBook(2);
    const seed = { ...book.seed };
    delete seed[`有声剧/长夜行/脚本/${chapterAt(book, 1)}.json`];
    const { realm } = memoryRealm(seed);
    const record = await loadAudiobookProject(realm, PROJECT_PATH);

    const created = await createChapterJobs(realm, record, book.chapters, runtimeFor());
    expect(created.jobs.map((job) => job.chapter)).toEqual([chapterAt(book, 0)]);
    expect(created.skipped).toEqual([{
      chapter: chapterAt(book, 1),
      reason: "missing-script",
      message: "章节脚本不存在，请先生成脚本。",
    }]);
  });
});

describe("重启后显式恢复", () => {
  it("残留 running 标成 paused 并写原因；autoResume 任务按章节顺序串行续跑，第二次调用幂等", async () => {
    const book = sampleBook(3);
    const bodies: string[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit): Promise<Response> => {
      const body = JSON.parse(String(init.body)) as { readonly input?: string };
      bodies.push(body.input ?? "");
      return new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } });
    });
    const runtime = runtimeFor(new OpenAiCompatibleTtsClient({ fetchImpl }));
    const { realm } = memoryRealm({
      ...book.seed,
      [`${AUDIOBOOK_JOB_ROOT}/stale.json`]: jobDocument(book, "stale", chapterAt(book, 2), { status: "running" }),
      [`${AUDIOBOOK_JOB_ROOT}/auto-2.json`]: jobDocument(book, "auto-2", chapterAt(book, 1), { autoResume: true }),
      [`${AUDIOBOOK_JOB_ROOT}/auto-1.json`]: jobDocument(book, "auto-1", chapterAt(book, 0), { autoResume: true }),
    });

    const report = await recoverAudiobookJobs(realm, runtime);

    expect(report.scanned).toBe(3);
    expect(report.paused.map((item) => item.jobId)).toEqual(["stale"]);
    const stale = (await loadAudiobookJob(realm, "stale")).job;
    expect(stale.status).toBe("paused");
    expect(stale.recoveryReason).toContain("进程重启");
    expect(report.resumed.map((item) => item.jobId)).toEqual(["auto-1", "auto-2"]);
    expect(report.resumed.every((item) => item.status === "completed")).toBe(true);
    expect(bodies).toEqual([book.texts[chapterAt(book, 0)] ?? "", book.texts[chapterAt(book, 1)] ?? ""]);
    expect((await loadAudiobookJob(realm, "auto-1")).job.status).toBe("completed");
    expect((await loadAudiobookJob(realm, "auto-2")).job.status).toBe("completed");
    expect(await listAudiobookJobs(realm)).toHaveLength(3);

    const auditAfterFirst = await readAudiobookAudit(realm, 100);
    const second = await recoverAudiobookJobs(realm, runtime);

    expect(second.paused).toEqual([]);
    expect(second.resumed).toEqual([]);
    expect(bodies).toHaveLength(2);
    expect(await listAudiobookJobs(realm)).toHaveLength(3);
    expect((await readAudiobookAudit(realm, 100)).summary.records).toBe(auditAfterFirst.summary.records);
  });

  it("autoResume=false 的暂停任务只报告 manual，不自动续跑", async () => {
    const book = sampleBook(1);
    const { realm } = memoryRealm({
      ...book.seed,
      [`${AUDIOBOOK_JOB_ROOT}/manual.json`]: jobDocument(book, "manual", chapterAt(book, 0), { status: "paused" }),
    });

    const report = await recoverAudiobookJobs(realm, runtimeFor());

    expect(report.resumed).toEqual([]);
    expect(report.skipped).toEqual([{ jobId: "manual", chapter: chapterAt(book, 0), reason: "manual" }]);
    expect((await loadAudiobookJob(realm, "manual")).job.status).toBe("paused");
  });
});

describe("成本与请求审计", () => {
  it("创建 + 完成写入 created/completed，汇总请求与费用，文件无正文无密钥", async () => {
    const book = sampleBook(1);
    const { realm, read } = memoryRealm(book.seed);
    const binary = memoryBinaryFileStore();
    const runtime: AudiobookJobRuntime = {
      tts: new OpenAiCompatibleTtsClient({
        fetchImpl: async (): Promise<Response> =>
          new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }),
      }),
      binary,
      now: () => NOW,
      env: { OH_STORY_TTS_API_KEY: SECRET },
    };
    const record = await loadAudiobookProject(realm, PROJECT_PATH);
    const created = await createChapterJob(realm, record, chapterAt(book, 0), runtime);
    const done = await runChapterJob(realm, created.job.id, runtime);
    expect(done.status).toBe("completed");
    expect(done.cacheHits).toBe(0);

    const view = await readAudiobookAudit(realm, 10);
    expect(view.records.map((recordEntry) => recordEntry.event)).toEqual(["completed", "created"]);
    expect(view.summary.events.created).toBe(1);
    expect(view.summary.events.completed).toBe(1);
    expect(view.summary.actualRequests).toBe(1);
    expect(view.summary.estimatedCost).toBeCloseTo(created.job.estimatedCost * 2, 9);
    expect(view.summary.lastAt).toBe(NOW);
    const raw = read(AUDIOBOOK_AUDIT_FILE) ?? "";
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(book.texts[chapterAt(book, 0)] ?? "");
    expect(raw).toContain(created.job.id);
  });
});

describe("TTS 时长质检", () => {
  it("0.5 与 1.8 边界通过，越界返回 warning，空文本不判定", () => {
    expect(durationQcWarning("s-1", 20, 2_500)).toBeUndefined();
    expect(durationQcWarning("s-1", 20, 9_000)).toBeUndefined();
    expect(durationQcWarning("s-1", 20, 2_499)).toMatchObject({ code: "duration-qc", segmentId: "s-1" });
    expect(durationQcWarning("s-1", 20, 9_001)).toMatchObject({ code: "duration-qc" });
    expect(durationQcWarning("s-1", 0, 1_000)).toBeUndefined();
  });

  it("ffprobe 可用时把实测时长写成 job warning，不改变 completed 状态", async () => {
    const book = sampleBook(1);
    const { realm } = memoryRealm({ ...book.seed });
    const record = await loadAudiobookProject(realm, PROJECT_PATH);
    const runner: CommandRunner = {
      run: async (command: string, args: readonly string[]): Promise<CommandResult> =>
        args.includes("-version")
          ? { code: 0, stdout: "", stderr: "" }
          // 文本 8 字 → 预期 2 秒；实测 0.9 秒 → 比值 0.45，低于 0.5。
          : { code: 0, stdout: "0.9\n", stderr: "" },
    };
    const binary = memoryBinaryFileStore();
    const runtime: AudiobookJobRuntime = {
      tts: new OpenAiCompatibleTtsClient({
        fetchImpl: async (): Promise<Response> =>
          new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }),
      }),
      binary,
      now: () => NOW,
      env: { OH_STORY_TTS_API_KEY: SECRET },
      runner,
    };
    const created = await createChapterJob(realm, record, chapterAt(book, 0), runtime);
    const done = await runChapterJob(realm, created.job.id, runtime);

    expect(done.status).toBe("completed");
    expect(done.warnings).toHaveLength(1);
    expect(done.warnings[0]).toMatchObject({ code: "duration-qc", segmentId: "s-1" });
    expect(done.warnings[0]?.ratio).toBeLessThan(0.5);
    expect((await loadAudiobookJob(realm, created.job.id)).job.warnings).toHaveLength(1);
  });

  it("ffprobe 不可用时标记 duration-unavailable，绝不冒充通过", async () => {
    const book = sampleBook(1);
    const { realm } = memoryRealm(book.seed);
    const runtime = runtimeFor(new OpenAiCompatibleTtsClient({
      fetchImpl: async (): Promise<Response> =>
        new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }),
    })); // 没有 runner → 无法探测
    const record = await loadAudiobookProject(realm, PROJECT_PATH);
    const created = await createChapterJob(realm, record, chapterAt(book, 0), runtime);
    const done = await runChapterJob(realm, created.job.id, runtime);

    expect(done.status).toBe("completed");
    expect(done.warnings).toEqual([expect.objectContaining({ code: "duration-unavailable", segmentId: "" })]);
  });
});
