import { createHash } from "node:crypto";
import type { FsTarget } from "@deepseek-ai/dsh-fs";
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
import { audiobookResumeIdle } from "../src/services/audiobook-lease.js";
import { durationQcWarning } from "../src/services/audiobook-duration.js";
import { loadAudiobookProject } from "../src/services/audiobook-project.js";
import { OpenAiCompatibleTtsClient, type TtsClient } from "../src/services/audiobook-tts.js";
import type { CommandResult, CommandRunner } from "../src/services/audiobook-export.js";
import { memoryBinaryFileStore } from "../src/services/audiobook-binary.js";
import { memoryRealm, type MemoryRealm } from "./audiobook-fixtures.js";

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

/** 改写正文（保留 CAS 语义），用于模拟“暂停后正文被改”。 */
async function replaceSource(realm: MemoryRealm["realm"], path: string, content: string): Promise<void> {
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  const info = await realm.fs.stat(target);
  if (info === undefined) throw new Error("测试源文件缺失。");
  await realm.fs.writeText(
    target,
    content,
    { kind: "replaceIfVersion", version: info.version },
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session }),
  );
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

  it("一章脚本损坏时预览跳过它，其余章节照常创建", async () => {
    const book = sampleBook(3);
    const broken = chapterAt(book, 1);
    const seed = { ...book.seed, [`有声剧/长夜行/脚本/${broken}.json`]: "{broken" };
    const { realm } = memoryRealm(seed);
    const record = await loadAudiobookProject(realm, PROJECT_PATH);
    const runtime = runtimeFor();

    const preview = await planChapterBatch(realm, record, book.chapters, runtime);
    expect(preview.estimates.map((item) => item.chapter)).toEqual([chapterAt(book, 0), chapterAt(book, 2)]);
    expect(preview.skipped).toEqual([{
      chapter: broken,
      reason: "script-invalid",
      message: "章节脚本无法读取，请重新生成脚本。",
    }]);

    const created = await createChapterJobs(realm, record, book.chapters, runtime);
    expect(created.jobs.map((job) => job.chapter)).toEqual([chapterAt(book, 0), chapterAt(book, 2)]);
    expect(created.jobs.every((job) => job.status === "queued")).toBe(true);
    expect(created.skipped).toEqual([{
      chapter: broken,
      reason: "script-invalid",
      message: "章节脚本无法读取，请重新生成脚本。",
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
      [`${AUDIOBOOK_JOB_ROOT}/stale.json`]: jobDocument(book, "stale", chapterAt(book, 2), {
        status: "running",
        updatedAt: NOW - 60_000,
      }),
      [`${AUDIOBOOK_JOB_ROOT}/auto-2.json`]: jobDocument(book, "auto-2", chapterAt(book, 1), { autoResume: true }),
      [`${AUDIOBOOK_JOB_ROOT}/auto-1.json`]: jobDocument(book, "auto-1", chapterAt(book, 0), { autoResume: true }),
    });

    const report = await recoverAudiobookJobs(realm, runtime);

    expect(report.scanned).toBe(3);
    expect(report.paused.map((item) => item.jobId)).toEqual(["stale"]);
    const stale = (await loadAudiobookJob(realm, "stale")).job;
    expect(stale.status).toBe("paused");
    expect(stale.recoveryReason).toContain("进程重启");
    // 恢复只登记后台续跑：请求返回时刚排队，批次跑完才算数。
    expect(report.queued.map((item) => item.jobId)).toEqual(["auto-1", "auto-2"]);
    await audiobookResumeIdle(realm);
    expect(bodies).toEqual([book.texts[chapterAt(book, 0)] ?? "", book.texts[chapterAt(book, 1)] ?? ""]);
    expect((await loadAudiobookJob(realm, "auto-1")).job.status).toBe("completed");
    expect((await loadAudiobookJob(realm, "auto-2")).job.status).toBe("completed");
    expect(await listAudiobookJobs(realm)).toHaveLength(3);

    const auditAfterFirst = await readAudiobookAudit(realm, 100);
    const second = await recoverAudiobookJobs(realm, runtime);

    expect(second.paused).toEqual([]);
    expect(second.queued).toEqual([]);
    await audiobookResumeIdle(realm);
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

    expect(report.queued).toEqual([]);
    expect(report.skipped).toEqual([{ jobId: "manual", chapter: chapterAt(book, 0), reason: "manual" }]);
    expect((await loadAudiobookJob(realm, "manual")).job.status).toBe("paused");
    await audiobookResumeIdle(realm);
  });

  it("30 秒内更新过的残留 running 只记 recent，不误暂停另一个进程的任务", async () => {
    const book = sampleBook(1);
    const { realm } = memoryRealm({
      ...book.seed,
      [`${AUDIOBOOK_JOB_ROOT}/fresh.json`]: jobDocument(book, "fresh", chapterAt(book, 0), {
        status: "running",
        updatedAt: NOW - 5_000,
      }),
    });

    const report = await recoverAudiobookJobs(realm, runtimeFor());

    expect(report.paused).toEqual([]);
    expect(report.skipped).toEqual([{ jobId: "fresh", chapter: chapterAt(book, 0), reason: "recent" }]);
    expect((await loadAudiobookJob(realm, "fresh")).job.status).toBe("running");
    await audiobookResumeIdle(realm);
  });

  it("暂停后正文被改：recover 不合成，skipped 标记 stale-source", async () => {
    const book = sampleBook(1);
    const { realm } = memoryRealm({
      ...book.seed,
      [`${AUDIOBOOK_JOB_ROOT}/stale-source.json`]: jobDocument(book, "stale-source", chapterAt(book, 0), {
        status: "paused",
        autoResume: true,
      }),
    });
    await replaceSource(realm, book.sources[0] ?? "", "正文已经被改写。");
    const fetchImpl = vi.fn(async (): Promise<Response> =>
      new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }));

    const report = await recoverAudiobookJobs(realm, runtimeFor(new OpenAiCompatibleTtsClient({ fetchImpl })));

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(report.queued).toEqual([]);
    expect(report.skipped).toEqual([{ jobId: "stale-source", chapter: chapterAt(book, 0), reason: "stale-source" }]);
    // 暂停任务被门禁挡住时保持 paused（可修复正文后重试），不会被改判 failed。
    expect((await loadAudiobookJob(realm, "stale-source")).job.status).toBe("paused");
    await audiobookResumeIdle(realm);
  });

  it("超过单章字符上限：recover 不合成，skipped 标记 over-limit", async () => {
    const book = sampleBook(1);
    const overLimit: AudiobookProject = { ...book.project, tts: { ...book.project.tts, maxCharsPerChapter: 1 } };
    const { realm } = memoryRealm({
      ...book.seed,
      [PROJECT_PATH]: JSON.stringify(overLimit),
      [`${AUDIOBOOK_JOB_ROOT}/over.json`]: jobDocument(book, "over", chapterAt(book, 0), {
        status: "paused",
        autoResume: true,
      }),
    });
    const fetchImpl = vi.fn(async (): Promise<Response> =>
      new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }));

    const report = await recoverAudiobookJobs(realm, runtimeFor(new OpenAiCompatibleTtsClient({ fetchImpl })));

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(report.skipped).toEqual([{ jobId: "over", chapter: chapterAt(book, 0), reason: "over-limit" }]);
    await audiobookResumeIdle(realm);
  });

  it("快照后任务版本变化：recover 标记 changed，不重复合成", async () => {
    const book = sampleBook(1);
    const state = memoryRealm({
      ...book.seed,
      [`${AUDIOBOOK_JOB_ROOT}/paused-1.json`]: jobDocument(book, "paused-1", chapterAt(book, 0), {
        status: "paused",
        autoResume: true,
      }),
    });
    const jobPath = `${AUDIOBOOK_JOB_ROOT}/paused-1.json`;
    const fs = state.realm.fs;
    const originalReadBytes = fs.readBytes.bind(fs);
    let jobReads = 0;
    fs.readBytes = async (target: FsTarget, signal: AbortSignal | undefined, maxBytes: number): Promise<Uint8Array> => {
      if (target.displayPath === jobPath) {
        jobReads += 1;
        // 第 3 次读是续跑前的复核：模拟另一个进程刚推进了任务版本。
        if (jobReads === 3) {
          const resolved = await fs.resolve(jobPath, { cwd: state.realm.cwd });
          const info = await fs.stat(resolved);
          if (info === undefined) throw new Error("测试任务文件缺失。");
          await fs.writeText(
            resolved,
            jobDocument(book, "paused-1", chapterAt(book, 0), {
              status: "paused",
              autoResume: true,
              updatedAt: NOW + 1,
            }),
            { kind: "replaceIfVersion", version: info.version },
            undefined,
            state.realm.sandboxPolicy.resolve({ session: state.realm.agent.session }),
          );
        }
      }
      return await originalReadBytes(target, signal, maxBytes);
    };
    const fetchImpl = vi.fn(async (): Promise<Response> =>
      new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }));

    const report = await recoverAudiobookJobs(state.realm, runtimeFor(new OpenAiCompatibleTtsClient({ fetchImpl })));

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(report.queued).toEqual([]);
    expect(report.skipped).toEqual([{ jobId: "paused-1", chapter: chapterAt(book, 0), reason: "changed" }]);
    await audiobookResumeIdle(state.realm);
  });

  it("path 作用域只扫描并续跑该项目；不存在的项目 404", async () => {
    const book = sampleBook(1);
    const otherPath = "有声剧/别书/project.json";
    const otherSource = "正文/第0009章_别书.md";
    const otherChapter = "第0009章_别书";
    const otherText = "别书正文。";
    const { realm } = memoryRealm({
      ...book.seed,
      [otherSource]: otherText,
      [otherPath]: JSON.stringify({
        ...book.project,
        source: { bookRoot: "正文", chapters: [otherSource] },
      }),
      [`有声剧/别书/脚本/${otherChapter}.json`]: JSON.stringify({
        schemaVersion: 1,
        chapter: otherChapter,
        sourcePath: otherSource,
        sourceSha256: createHash("sha256").update(otherText, "utf8").digest("hex"),
        segments: [{
          id: "s-1",
          kind: "narration",
          speakerId: "narrator",
          text: otherText,
          sourceStart: 0,
          sourceEnd: otherText.length,
        }],
      }),
      [`${AUDIOBOOK_JOB_ROOT}/main.json`]: jobDocument(book, "main", chapterAt(book, 0), {
        status: "paused",
        autoResume: true,
      }),
      [`${AUDIOBOOK_JOB_ROOT}/other.json`]: jobDocument(book, "other", otherChapter, {
        projectPath: otherPath,
        sourcePath: otherSource,
        status: "paused",
        autoResume: true,
      }),
    });
    const fetchImpl = vi.fn(async (): Promise<Response> =>
      new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }));
    const runtime = runtimeFor(new OpenAiCompatibleTtsClient({ fetchImpl }));

    const scoped = await recoverAudiobookJobs(realm, runtime, { path: PROJECT_PATH });
    expect(scoped.scanned).toBe(1);
    expect(scoped.queued.map((item) => item.jobId)).toEqual(["main"]);
    await audiobookResumeIdle(realm);
    expect((await loadAudiobookJob(realm, "other")).job.status).toBe("paused");
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await expect(recoverAudiobookJobs(realm, runtime, { path: "有声剧/不存在/project.json" }))
      .rejects.toMatchObject({ status: 404 });
  });

  it("autoResumeOnly 只续跑 paused 的自动任务，不碰 queued", async () => {
    const book = sampleBook(2);
    const { realm } = memoryRealm({
      ...book.seed,
      [`${AUDIOBOOK_JOB_ROOT}/queued-1.json`]: jobDocument(book, "queued-1", chapterAt(book, 0), {
        autoResume: true,
      }),
      [`${AUDIOBOOK_JOB_ROOT}/paused-2.json`]: jobDocument(book, "paused-2", chapterAt(book, 1), {
        status: "paused",
        autoResume: true,
      }),
    });

    const report = await recoverAudiobookJobs(realm, runtimeFor(new OpenAiCompatibleTtsClient({
      fetchImpl: async (): Promise<Response> =>
        new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "audio/mpeg" } }),
    })), { autoResumeOnly: true });

    expect(report.scanned).toBe(2);
    expect(report.queued.map((item) => item.jobId)).toEqual(["paused-2"]);
    expect(report.skipped).toEqual([{ jobId: "queued-1", chapter: chapterAt(book, 0), reason: "queued" }]);
    await audiobookResumeIdle(realm);
    expect((await loadAudiobookJob(realm, "queued-1")).job.status).toBe("queued");
    expect((await loadAudiobookJob(realm, "paused-2")).job.status).toBe("completed");
  });
});

describe("成本与请求审计", () => {
  it("创建 + 完成写入 created/completed，汇总按任务最新一条计一次，文件无正文无密钥", async () => {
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
    expect(view.summary.records).toBe(2);
    // 同一任务的 created/completed 是新旧快照：只在汇总里算一次，不能翻倍。
    expect(view.summary.chars).toBe(created.job.chars);
    expect(view.summary.actualRequests).toBe(1);
    expect(view.summary.requests).toBe(1);
    expect(view.summary.estimatedCost).toBeCloseTo(created.job.estimatedCost, 9);
    expect(view.summary.lastAt).toBe(NOW);
    const raw = read(AUDIOBOOK_AUDIT_FILE) ?? "";
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(book.texts[chapterAt(book, 0)] ?? "");
    expect(raw).toContain(created.job.id);
  });

  it("实际请求数按每次 HTTP 尝试累计（含重试）", async () => {
    const book = sampleBook(1);
    const { realm } = memoryRealm(book.seed);
    const runtime = runtimeFor({
      synthesize: async (request) => {
        // 模拟一次失败重试：两个 HTTP 尝试，一次成功返回。
        request.onAttempt?.();
        request.onAttempt?.();
        return new Uint8Array([1, 2]);
      },
    });
    const record = await loadAudiobookProject(realm, PROJECT_PATH);
    const created = await createChapterJob(realm, record, chapterAt(book, 0), runtime);
    const done = await runChapterJob(realm, created.job.id, runtime);

    expect(done.actualRequests).toBe(2);
    const view = await readAudiobookAudit(realm, 10);
    expect(view.summary.actualRequests).toBe(2);
  });

  it("顶层失败（脚本损坏）把任务落 failed 并写 failed 审计", async () => {
    const book = sampleBook(1);
    const chapter = chapterAt(book, 0);
    const { realm } = memoryRealm({
      ...book.seed,
      [`有声剧/长夜行/脚本/${chapter}.json`]: "{broken",
      [`${AUDIOBOOK_JOB_ROOT}/broken.json`]: jobDocument(book, "broken", chapter),
    });

    await expect(runChapterJob(realm, "broken", runtimeFor()))
      .rejects.toMatchObject({ status: 422 });
    expect((await loadAudiobookJob(realm, "broken")).job.status).toBe("failed");
    const view = await readAudiobookAudit(realm, 10);
    expect(view.records.filter((entry) => entry.event === "failed").map((entry) => entry.jobId)).toEqual(["broken"]);
  });

  it("段失败正常收尾时只写一条 failed 审计，不重复累计", async () => {
    const book = sampleBook(1);
    const { realm } = memoryRealm(book.seed);
    const runtime = runtimeFor({
      synthesize: () => Promise.reject(new Error("模拟 TTS 失败。")),
    });
    const record = await loadAudiobookProject(realm, PROJECT_PATH);
    const created = await createChapterJob(realm, record, chapterAt(book, 0), runtime);
    const done = await runChapterJob(realm, created.job.id, runtime);

    expect(done.status).toBe("failed");
    const view = await readAudiobookAudit(realm, 10);
    expect(view.summary.events.failed).toBe(1);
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
