import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AudiobookView, generateConfirmText, parsedSegmentCount } from "../src/client/features/audiobook-feature.js";
import type {
  AudiobookAssetView,
  AudiobookAuditView,
  AudiobookGcResult,
  AudiobookOverview,
  AudiobookProjectView,
  AudiobookRecoveryReport,
  AudiobookScriptRecord,
} from "../src/services/audiobook-contract.js";
import { CREATIVE_DIRECTORIES, mediaMimeTypeForPath } from "../src/workspace-route.js";

const PROJECT = {
  schemaVersion: 1 as const,
  source: { bookRoot: "正文", chapters: ["正文/第0001章_开篇.md"] },
  tts: { baseUrl: "https://api.example.com/v1", model: "tts-1", responseFormat: "mp3" as const, speed: 1, pricePerMillionChars: 15, maxCharsPerChapter: 20000, concurrency: 2 },
  cast: [{ id: "narrator", name: "旁白", kind: "narrator" as const, voice: "alloy" }],
  cues: [],
  export: { mp3BitrateKbps: 192, sampleRate: 44100, channels: 2, loudnessLufs: -16, truePeakDbtp: -1.5, subtitles: [] },
  rights: { voiceCloning: false as const },
};

const overviewWithProject = (): AudiobookOverview => ({
  projects: [{ path: "有声剧/长夜行/project.json", name: "长夜行", bookRoot: "正文", chapters: 1 }],
  sources: [{ bookRoot: "正文", name: "正文", chapters: ["正文/第0001章_开篇.md"] }],
  errors: [],
  preflight: { ttsKey: "present", ttsHost: "api.example.com", ffmpeg: true, ffprobe: true },
});

const projectView = (): AudiobookProjectView => ({
  record: { project: PROJECT, path: "有声剧/长夜行/project.json", version: "v1" },
  chapters: [{
    sourcePath: "正文/第0001章_开篇.md",
    chapter: "第0001章_开篇",
    scriptPath: "有声剧/长夜行/脚本/第0001章_开篇.json",
    hasScript: true,
    segmentCount: 2,
    unassignedSegments: 0,
    audioPath: "有声剧/长夜行/音频/第0001章_开篇.mp3",
    jobId: null,
    jobStatus: null,
    jobAutoResume: false,
    jobWarnings: [],
  }],
  preflight: { ttsKey: "present", ttsHost: "api.example.com", ffmpeg: true, ffprobe: true },
});

const noop = (): void => undefined;

const baseProps = {
  overview: overviewWithProject(),
  view: projectView(),
  busy: false,
  onRefresh: noop,
  onCreate: noop,
  onParse: noop,
  onDryRun: noop,
  onGenerate: noop,
  onExport: noop,
};

const unauthorizedAssets: AudiobookAssetView = {
  assets: [{ path: "有声剧/长夜行/素材/音乐/theme.mp3", kind: "music", bytes: 3, authorized: false, license: null }],
  authorizationVersion: null,
  providers: [],
};

describe("AudiobookView", () => {
  it("空项目展示来源与创建入口，缺密钥/缺 ffmpeg 明确提示", () => {
    const html = renderToStaticMarkup(<AudiobookView
      overview={{ projects: [], sources: [{ bookRoot: "正文", name: "正文", chapters: ["正文/第1章.md"] }], errors: [], preflight: { ttsKey: "missing", ttsHost: null, ffmpeg: false, ffprobe: false } }}
      busy={false}
      onRefresh={() => undefined}
      onCreate={() => undefined}
      onParse={() => undefined}
      onDryRun={() => undefined}
      onGenerate={() => undefined}
      onExport={() => undefined}
    />);
    expect(html).toContain("有声剧");
    expect(html).toContain("缺少 OH_STORY_TTS_API_KEY");
    expect(html).toContain("ffmpeg 未就绪");
    expect(html).toContain("ffprobe 未就绪");
    expect(html).toContain("创建项目");
    expect(html).toContain("正文");
    expect(html).not.toContain("<audio");
  });

  it("项目视图展示章节、成本与导出入口", () => {
    const html = renderToStaticMarkup(<AudiobookView
      overview={overviewWithProject()}
      view={projectView()}
      estimate={{ segments: 2, chars: 6, cacheHits: 0, requests: 2, estimatedCost: 0.00009 }}
      busy={false}
      onRefresh={() => undefined}
      onCreate={() => undefined}
      onParse={() => undefined}
      onDryRun={() => undefined}
      onGenerate={() => undefined}
      onExport={() => undefined}
    />);
    expect(html).toContain("第0001章_开篇");
    expect(html).toContain("估算成本");
    expect(html).toContain("解析");
    expect(html).toContain("生成");
    expect(html).toContain("导出 MP3");
  });

  it("只有提供 audioUrl 且章节有音频时才渲染播放器", () => {
    const props = {
      overview: overviewWithProject(),
      view: projectView(),
      busy: false,
      onRefresh: noop,
      onCreate: noop,
      onParse: noop,
      onDryRun: noop,
      onGenerate: noop,
      onExport: noop,
    };
    const withoutUrl = renderToStaticMarkup(<AudiobookView {...props} />);
    expect(withoutUrl).not.toContain("<audio");
    const withUrl = renderToStaticMarkup(<AudiobookView
      {...props}
      audioUrl={(path) => `/media/${path}`}
    />);
    expect(withUrl).toContain("<audio");
    expect(withUrl).toContain("/media/有声剧/长夜行/音频/第0001章_开篇.mp3");
  });

  it("有声剧进入创作目录白名单并支持 MP3 媒体预览", () => {
    expect(CREATIVE_DIRECTORIES).toContain("有声剧");
    expect(mediaMimeTypeForPath("有声剧/x.mp3")).toBe("audio/mpeg");
  });

  it("有声剧排在叙事目录之后,避免共享文件上限先被脚本/音频耗尽", () => {
    const audiobook = CREATIVE_DIRECTORIES.indexOf("有声剧");
    expect(audiobook).toBeGreaterThan(-1);
    for (const prose of ["正文", "大纲", "设定"] as const) {
      expect(CREATIVE_DIRECTORIES.indexOf(prose)).toBeGreaterThan(-1);
      expect(CREATIVE_DIRECTORIES.indexOf(prose)).toBeLessThan(audiobook);
    }
  });

  it("解析脚本响应按路由的真实嵌套形状取段数", () => {
    const payload = {
      script: {
        path: "有声剧/长夜行/脚本/第0001章_开篇.json",
        version: "v5",
        script: {
          schemaVersion: 1 as const,
          chapter: "第0001章_开篇",
          sourcePath: "正文/第0001章_开篇.md",
          sourceSha256: "a".repeat(64),
          segments: [
            { id: "s-1", kind: "narration" as const, speakerId: "narrator", text: "你好。", sourceStart: 0, sourceEnd: 3 },
            { id: "s-2", kind: "dialogue" as const, speakerId: "unknown", text: "走吧。", sourceStart: 3, sourceEnd: 6 },
          ],
        },
      },
      assignmentSummary: { preserved: 0, dropped: 0 },
    };

    expect(parsedSegmentCount(payload)).toBe(2);
  });

  it("未指派对白显示计数并禁用估算/生成/导出，分段入口仍可用", () => {
    const base = projectView();
    const blocked: AudiobookProjectView = {
      ...base,
      chapters: [{ ...base.chapters[0]!, unassignedSegments: 2 }],
    };
    const html = renderToStaticMarkup(<AudiobookView
      overview={overviewWithProject()}
      view={blocked}
      busy={false}
      onRefresh={noop}
      onCreate={noop}
      onParse={noop}
      onDryRun={noop}
      onGenerate={noop}
      onExport={noop}
      onLoadSegments={noop}
    />);

    expect(html).toContain("未指派 2");
    expect(html).toContain("有 2 段对白未指派说话人");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>估算<\/button>/u);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>生成<\/button>/u);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>导出 MP3<\/button>/u);
    expect(html).toMatch(/<button[^>]*>分段<\/button>/u);
  });

  it("角色编辑器展示音色映射，可增删角色", () => {
    const base = projectView();
    const multi: AudiobookProjectView = {
      ...base,
      record: {
        ...base.record,
        project: {
          ...base.record.project,
          cast: [
            ...base.record.project.cast,
            { id: "role-linfan", name: "林帆", kind: "character", voice: "verse" },
            { id: "role-shen", name: "沈秋", kind: "character", voice: "echo" },
          ],
        },
      },
    };
    const html = renderToStaticMarkup(<AudiobookView
      overview={overviewWithProject()}
      view={multi}
      busy={false}
      onRefresh={noop}
      onCreate={noop}
      onParse={noop}
      onDryRun={noop}
      onGenerate={noop}
      onExport={noop}
      onSaveCast={noop}
    />);

    expect(html).toContain("角色与音色");
    expect(html).toContain("林帆");
    expect(html).toContain("沈秋");
    expect(html).toContain("role-linfan");
    expect(html).toContain("添加角色");
    expect(html).toContain("保存角色");
  });

  it("分段编辑器列出旁白与对白，未指派对白高亮并给出原因", () => {
    const record: AudiobookScriptRecord = {
      path: "有声剧/长夜行/脚本/第0001章_开篇.json",
      version: "v9",
      script: {
        schemaVersion: 1,
        chapter: "第0001章_开篇",
        sourcePath: "正文/第0001章_开篇.md",
        sourceSha256: "a".repeat(64),
        segments: [
          { id: "s-1", kind: "narration", speakerId: "narrator", text: "旁白。", sourceStart: 0, sourceEnd: 3 },
          { id: "s-2", kind: "dialogue", speakerId: "unknown", text: "走吧。", sourceStart: 3, sourceEnd: 6 },
        ],
      },
    };
    const base = projectView();
    const multi: AudiobookProjectView = {
      ...base,
      record: {
        ...base.record,
        project: {
          ...base.record.project,
          cast: [...base.record.project.cast, { id: "role-linfan", name: "林帆", kind: "character", voice: "verse" }],
        },
      },
    };
    const html = renderToStaticMarkup(<AudiobookView
      overview={overviewWithProject()}
      view={multi}
      busy={false}
      onRefresh={noop}
      onCreate={noop}
      onParse={noop}
      onDryRun={noop}
      onGenerate={noop}
      onExport={noop}
      segments={{ chapter: "第0001章_开篇", record }}
      onSaveAssignments={noop}
      onCloseSegments={noop}
    />);

    expect(html).toContain("分段指派 · 第0001章_开篇");
    expect(html).toContain("旁白。");
    expect(html).toContain("走吧。");
    expect(html).toContain("林帆");
    expect(html).toContain("还有 1 段对白未指派说话人");
    expect(html).toContain("data-unassigned");
    expect(html).toContain("保存指派");
  });

  it("生成确认文案包含费用、请求数、缓存命中与段数", () => {
    const text = generateConfirmText("第0001章_开篇", {
      segments: 12,
      chars: 2_400,
      cacheHits: 3,
      requests: 9,
      estimatedCost: 0.00123,
    });

    expect(text).toContain("第0001章_开篇");
    expect(text).toContain("12 段");
    expect(text).toContain("9 次请求");
    expect(text).toContain("缓存命中 3 段");
    expect(text).toContain("¥0.001230");
    expect(text).toContain("确认开始生成");
  });

  it("素材面板展示授权状态，未授权素材不能加入 cue", () => {
    const html = renderToStaticMarkup(<AudiobookView
      {...baseProps}
      assets={unauthorizedAssets}
      cues={[]}
      onSaveCues={noop}
    />);
    expect(html).toContain("音乐与音效");
    expect(html).toContain("theme.mp3");
    expect(html).toContain("未授权");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>加入 cue<\/button>/u);
  });

  it("导出面板显示预检问题并禁用未就绪的导出", () => {
    const html = renderToStaticMarkup(<AudiobookView
      {...baseProps}
      exportPreflight={{
        ready: false,
        issues: [{ code: "cover-missing", message: "缺少封面" }],
        chapters: 1,
        cost: { chars: 6, requests: 0, estimatedCost: 0 },
      }}
    />);
    expect(html).toContain("缺少封面");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>完整导出<\/button>/u);
  });

  it("批量入口只统计未生成且有脚本的章节，并带自动续跑选项", () => {
    const base = projectView();
    const chapter = base.chapters[0]!;
    const view: AudiobookProjectView = {
      ...base,
      chapters: [
        { ...chapter, chapter: "未生成", audioPath: null, jobStatus: null },
        { ...chapter, chapter: "已生成", jobStatus: "completed" },
        { ...chapter, chapter: "未指派", audioPath: null, jobStatus: null, unassignedSegments: 1 },
      ],
    };
    const html = renderToStaticMarkup(<AudiobookView {...baseProps} view={view} onBatchGenerate={noop} />);

    expect(html).toContain("未生成且有脚本的章节：1 个");
    expect(html).toContain("批量生成（1）");
    expect(html).toContain("重启后自动续跑");
  });

  it("暂停任务在面板上提供手动恢复入口", () => {
    const base = projectView();
    const view: AudiobookProjectView = {
      ...base,
      chapters: [{ ...base.chapters[0]!, jobId: "job-1", jobStatus: "paused" }],
    };
    const html = renderToStaticMarkup(<AudiobookView {...baseProps} view={view} onResumeChapter={noop} />);

    expect(html).toContain(">恢复</button>");
  });

  it("审计面板展示汇总与最近记录，不显示密钥", () => {
    const audit: AudiobookAuditView = {
      records: [{
        jobId: "job-1",
        chapter: "第0001章_开篇",
        event: "created",
        model: "tts-1",
        voice: "alloy",
        chars: 6,
        cacheHits: 0,
        requests: 1,
        estimatedCost: 0.0001,
        actualRequests: 0,
        at: 1_700_000_000_000,
      }],
      summary: {
        records: 1,
        chars: 6,
        cacheHits: 0,
        requests: 1,
        actualRequests: 0,
        estimatedCost: 0.0001,
        lastAt: 1_700_000_000_000,
        events: { created: 1, completed: 0, failed: 0, paused: 0, recovered: 0 },
        appendFailures: 0,
      },
    };
    const html = renderToStaticMarkup(<AudiobookView {...baseProps} audit={audit} onLoadAudit={noop} />);

    expect(html).toContain("成本与请求审计");
    expect(html).toContain("记录 1");
    expect(html).toContain("实际请求 0");
    expect(html).toContain("第0001章_开篇");
    expect(html).toContain("2023-11-14");
    expect(html).not.toContain("OH_STORY_TTS_API_KEY");
  });

  it("恢复面板展示暂停、续跑与错误计数", () => {
    const recovery: AudiobookRecoveryReport = {
      scanned: 2,
      paused: [{ jobId: "job-a", chapter: "第0001章_开篇" }],
      queued: [{ jobId: "job-b", chapter: "第0002章_转折" }],
      skipped: [],
      errors: [],
    };
    const html = renderToStaticMarkup(<AudiobookView {...baseProps} recovery={recovery} onRecover={noop} />);

    expect(html).toContain("任务恢复");
    expect(html).toContain("扫描 2");
    expect(html).toContain("暂停 1");
    expect(html).toContain("续跑 1");
  });

  it("缓存治理面板默认预览，只有候选时才出现确认删除", () => {
    const gc: AudiobookGcResult = {
      mode: "preview",
      includeJobs: false,
      candidates: [{
        path: ".oh-story/audiobook/cache/orphan",
        kind: "cache-without-meta",
        bytes: 10,
        reason: "缓存目录缺少 meta.json",
      }],
      totals: { files: 1, bytes: 10 },
      deleted: [],
      failed: [],
      skipped: [],
    };
    const html = renderToStaticMarkup(<AudiobookView {...baseProps} gc={gc} onGcPreview={noop} onGcConfirm={noop} />);

    expect(html).toContain("缓存治理");
    expect(html).toContain("预览（未删除）");
    expect(html).toContain(".oh-story/audiobook/cache/orphan");
    expect(html).toContain("确认删除（1）");
  });

  it("提供波形加载器时才渲染分段波形入口", () => {
    const record: AudiobookScriptRecord = {
      path: "有声剧/长夜行/脚本/第0001章_开篇.json",
      version: "v9",
      script: {
        schemaVersion: 1,
        chapter: "第0001章_开篇",
        sourcePath: "正文/第0001章_开篇.md",
        sourceSha256: "a".repeat(64),
        segments: [
          { id: "s-1", kind: "narration", speakerId: "narrator", text: "旁白。", sourceStart: 0, sourceEnd: 3 },
        ],
      },
    };
    const view = projectView();
    const withJob: AudiobookProjectView = {
      ...view,
      chapters: [{ ...view.chapters[0]!, jobId: "job-1", jobStatus: "completed" }],
    };
    const without = renderToStaticMarkup(<AudiobookView
      {...baseProps}
      view={view}
      segments={{ chapter: "第0001章_开篇", record }}
    />);
    const withLoader = renderToStaticMarkup(<AudiobookView
      {...baseProps}
      view={withJob}
      segments={{ chapter: "第0001章_开篇", record }}
      onWaveform={async () => ({
        cacheKey: "a".repeat(64),
        segmentId: "s-1",
        buckets: 1,
        peaks: [0.5],
        sampleRate: 8_000,
        durationMs: 1_000,
        generatedAt: 1,
      })}
      waveformEnabled
    />);

    expect(without).not.toContain(">波形</button>");
    expect(withLoader).toContain(">波形</button>");
  });
});
