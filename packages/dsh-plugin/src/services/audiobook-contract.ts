/**
 * 有声剧（N4-B）领域契约。
 *
 * 只包含类型与常量：项目/脚本/job 的结构、路由、缓存与 job 目录。所有持久化
 * 文档都带 schemaVersion 1；密钥永不落盘——TTS 端点与模型写在项目里，密钥由
 * 宿主环境或运行时注入，项目 JSON 里没有 key 字段。
 */

export const AUDIOBOOK_SCHEMA_VERSION = 1 as const;
export const AUDIOBOOK_ROOT = "有声剧";
export const AUDIOBOOK_CACHE_ROOT = ".oh-story/audiobook/cache";
export const AUDIOBOOK_JOB_ROOT = ".oh-story/audiobook/jobs";
/** 导出暂存目录：`<uuid>/` 下的中间文件只在本目录内，GC 按超龄清理。 */
export const AUDIOBOOK_TEMP_ROOT = ".oh-story/audiobook/tmp";
/** 波形缓存目录：按音频缓存键内容寻址。 */
export const AUDIOBOOK_WAVEFORM_ROOT = ".oh-story/audiobook/waveforms";
/** 请求审计（JSONL）：只记计数、模型/音色与成本，不记正文与密钥。 */
export const AUDIOBOOK_AUDIT_FILE = ".oh-story/audiobook/audit.jsonl";
/** 批量执行租约：CAS 防止两个进程同时对同一工作区做批量/恢复执行。 */
export const AUDIOBOOK_LEASE_FILE = ".oh-story/audiobook/lease.json";
export const AUDIOBOOK_ROUTES = {
  overview: "/oh-story/audiobook",
  project: "/oh-story/audiobook/project",
  script: "/oh-story/audiobook/script",
  jobs: "/oh-story/audiobook/jobs",
  export: "/oh-story/audiobook/export",
  segmentAudio: "/oh-story/audiobook/segment-audio",
  assets: "/oh-story/audiobook/assets",
  assetsGenerate: "/oh-story/audiobook/assets/generate",
  recover: "/oh-story/audiobook/recover",
  audit: "/oh-story/audiobook/audit",
  gc: "/oh-story/audiobook/gc",
} as const;

export type AudiobookProjectKind = "novel";
export type AudiobookJobStatus = "queued" | "running" | "paused" | "failed" | "completed";

/** 仍占用章节的状态：新建与恢复都据此拦截重复计费。 */
export const AUDIOBOOK_ACTIVE_JOB_STATUSES: readonly AudiobookJobStatus[] = ["queued", "running", "paused"];

export interface AudiobookTtsConfig {
  readonly baseUrl: string;
  readonly model: string;
  readonly responseFormat: "mp3" | "wav";
  readonly speed: number;
  readonly pricePerMillionChars: number;
  readonly maxCharsPerChapter: number;
  readonly concurrency: number;
}

export interface AudiobookCastMember {
  readonly id: string;
  readonly name: string;
  readonly kind: "narrator" | "character";
  readonly voice: string;
}

export interface AudiobookCue {
  readonly id: string;
  readonly chapter: string;
  readonly asset: string;
  readonly startSegment: string;
  readonly offsetMs: number;
  readonly fadeInMs: number;
  readonly fadeOutMs: number;
  readonly gainDb: number;
  readonly duckDb: number;
}

export interface AudiobookProject {
  readonly schemaVersion: 1;
  readonly source: { readonly bookRoot: string; readonly chapters: readonly string[] };
  readonly tts: AudiobookTtsConfig;
  readonly cast: readonly AudiobookCastMember[];
  readonly cues: readonly AudiobookCue[];
  readonly export: {
    readonly mp3BitrateKbps: number;
    readonly sampleRate: number;
    readonly channels: number;
    readonly loudnessLufs: number;
    readonly truePeakDbtp: number;
    readonly subtitles: readonly ("srt" | "lrc")[];
  };
  readonly rights: { readonly voiceCloning: false };
}

export interface AudiobookSegment {
  readonly id: string;
  readonly kind: "narration" | "dialogue";
  readonly speakerId: string;
  readonly text: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

export interface AudiobookScript {
  readonly schemaVersion: 1;
  readonly chapter: string;
  readonly sourcePath: string;
  readonly sourceSha256: string;
  readonly segments: readonly AudiobookSegment[];
}

export interface AudiobookScriptRecord {
  readonly script: AudiobookScript;
  readonly path: string;
  readonly version: string;
}

/** 说话人指派的单条补丁：`unknown` 表示清空指派。 */
export interface AudiobookAssignment {
  readonly segmentId: string;
  readonly speakerId: string;
}

/** 重新解析时手工指派的去向：文本与源偏移未变的片段保留，其余重置。 */
export interface AudiobookAssignmentSummary {
  readonly preserved: number;
  readonly dropped: number;
}

/** `POST /oh-story/audiobook/script` 的成功响应；面板与路由共用同一形状。 */
export interface AudiobookScriptParseResponse {
  readonly script: AudiobookScriptRecord;
  readonly assignmentSummary: AudiobookAssignmentSummary;
}

/** `GET/PUT /oh-story/audiobook/script` 的成功响应。 */
export interface AudiobookScriptViewResponse {
  readonly script: AudiobookScriptRecord;
}

/** 任务级质检告警：`duration-qc` 是实测时长超出预期区间，`duration-unavailable` 是 ffprobe 不可用。 */
export type AudiobookJobWarningCode = "duration-qc" | "duration-unavailable";

export interface AudiobookJobWarning {
  /** 片段 ID；任务级不可用告警用空串。 */
  readonly segmentId: string;
  readonly code: AudiobookJobWarningCode;
  readonly message: string;
  readonly expectedSeconds: number | null;
  readonly actualSeconds: number | null;
  readonly ratio: number | null;
}

export interface AudiobookJob {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly projectPath: string;
  readonly chapter: string;
  readonly sourcePath: string;
  readonly status: AudiobookJobStatus;
  readonly totalSegments: number;
  readonly completedSegments: number;
  readonly failedSegments: readonly { readonly segmentId: string; readonly error: string }[];
  readonly chars: number;
  readonly estimatedCost: number;
  readonly actualRequests: number;
  /** 本次任务累计命中的缓存片段数（首次创建时为预估命中数）。 */
  readonly cacheHits: number;
  /** 重启后是否由显式恢复入口自动续跑。 */
  readonly autoResume: boolean;
  /** 时长质检告警；不改变任务状态。 */
  readonly warnings: readonly AudiobookJobWarning[];
  /** 显式恢复把残留 running 改 paused 时写明的原因。 */
  readonly recoveryReason: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly outputPath: string | null;
}

export interface AudiobookJobRecord {
  readonly job: AudiobookJob;
  readonly version: string;
}

export interface AudiobookCostEstimate {
  readonly segments: number;
  readonly chars: number;
  readonly cacheHits: number;
  readonly requests: number;
  readonly estimatedCost: number;
}

/** 批量创建时被跳过的章节及原因；`reason` 是稳定代码，`message` 面向用户。 */
export interface AudiobookBatchSkip {
  readonly chapter: string;
  readonly reason: "active" | "missing-script" | "script-invalid" | "stale-source" | "unassigned" | "empty-script" | "over-limit" | "conflict";
  readonly message: string;
}

/** 批量创建的零写入预览：逐章预估 + 跳过清单 + 合计。 */
export interface AudiobookBatchPreview {
  readonly estimates: readonly { readonly chapter: string; readonly estimate: AudiobookCostEstimate }[];
  readonly skipped: readonly AudiobookBatchSkip[];
  readonly total: AudiobookCostEstimate;
}

export interface AudiobookBatchCreateResult {
  readonly jobs: readonly AudiobookJob[];
  readonly skipped: readonly AudiobookBatchSkip[];
}

/**
 * 显式恢复（`POST /oh-story/audiobook/recover`）：只处理已落盘的任务文件，
 * 不创建新任务，不跑后台定时器。`paused` 是重启后残留 running 被改判的条目，
 * `resumed` 是自动续跑结束的任务，`skipped` 记录需要人工处理或不满足续跑条件者
 * （稳定原因：`in-flight`、`recent`、`conflict`、`manual`、`queued`、
 * `missing-tts-key`、`changed`、`stale-source`、`over-limit`、`missing-script`、
 * `script-invalid`、`unassigned`）。`scanned` 只统计作用域内的任务。
 */
export interface AudiobookRecoveryReport {
  readonly scanned: number;
  readonly paused: readonly { readonly jobId: string; readonly chapter: string }[];
  /** 已登记后台续跑的任务：请求返回时刚排队，执行结果从任务列表与审计观察。 */
  readonly queued: readonly { readonly jobId: string; readonly chapter: string }[];
  readonly skipped: readonly { readonly jobId: string; readonly chapter: string; readonly reason: string }[];
  readonly errors: readonly { readonly jobId: string; readonly chapter: string; readonly message: string }[];
}

/**
 * 批量执行租约文档：`holder` 非 null 表示被持有（`expiresAt` 为过期时间戳），
 * null 表示已释放标记——DSH fs 没有删除 API，释放只写空标记、下次获取覆盖。
 */
export interface AudiobookLease {
  readonly schemaVersion: typeof AUDIOBOOK_SCHEMA_VERSION;
  readonly holder: string | null;
  readonly acquiredAt: number | null;
  readonly expiresAt: number | null;
}

export type AudiobookAuditEvent = "created" | "completed" | "failed" | "paused" | "recovered";

/** 审计记录：不含正文、不含密钥；`voice` 在多音色章节为 `multiple`。 */
export interface AudiobookAuditRecord {
  readonly jobId: string;
  readonly chapter: string;
  readonly event: AudiobookAuditEvent;
  readonly model: string;
  readonly voice: string;
  readonly chars: number;
  readonly cacheHits: number;
  readonly requests: number;
  readonly estimatedCost: number;
  readonly actualRequests: number;
  readonly at: number;
}

export interface AudiobookAuditSummary {
  readonly records: number;
  readonly chars: number;
  readonly cacheHits: number;
  readonly requests: number;
  readonly actualRequests: number;
  readonly estimatedCost: number;
  readonly lastAt: number | null;
  readonly events: Readonly<Record<AudiobookAuditEvent, number>>;
  /** 进程内累计的审计追加失败次数：宿主重启清零，跨进程不共享。 */
  readonly appendFailures: number;
}

export interface AudiobookAuditView {
  readonly records: readonly AudiobookAuditRecord[];
  readonly summary: AudiobookAuditSummary;
}

export type AudiobookGcKind =
  | "cache-without-meta"
  | "empty-audio"
  | "stale-tmp"
  | "stale-job"
  | "orphan-waveform"
  | "orphan-duration";

/** 孤儿治理候选：`path` 是工作区相对路径，绝不含绝对路径。 */
export interface AudiobookGcCandidate {
  readonly path: string;
  readonly kind: AudiobookGcKind;
  readonly bytes: number;
  readonly reason: string;
}

/** 确认删除时被跳过的请求路径：`not-candidate` 不在本次扫描结果里，`changed` 条件已变。 */
export type AudiobookGcSkipReason = "not-candidate" | "changed";

export interface AudiobookGcSkipped {
  readonly path: string;
  readonly reason: AudiobookGcSkipReason;
}

export interface AudiobookGcFailure {
  readonly path: string;
  readonly message: string;
}

export interface AudiobookGcResult {
  readonly mode: "preview" | "confirmed";
  readonly includeJobs: boolean;
  readonly candidates: readonly AudiobookGcCandidate[];
  readonly totals: { readonly files: number; readonly bytes: number };
  readonly deleted: readonly { readonly path: string; readonly bytes: number }[];
  readonly failed: readonly AudiobookGcFailure[];
  /** 只出现在确认模式：请求路径不在当前候选里，或删除前复核发现条件已变化。 */
  readonly skipped: readonly AudiobookGcSkipped[];
}

/** 片段波形：`peaks` 是 0–1 的 N 个桶峰值，供客户端画紧凑波形。 */
export interface AudiobookWaveform {
  readonly cacheKey: string;
  readonly segmentId: string;
  readonly buckets: number;
  readonly peaks: readonly number[];
  readonly sampleRate: number;
  readonly durationMs: number | null;
  readonly generatedAt: number;
}

export interface AudiobookChapterSummary {
  readonly sourcePath: string;
  readonly chapter: string;
  readonly scriptPath: string;
  readonly hasScript: boolean;
  readonly segmentCount: number;
  /** 对白中说话人缺失或已从 cast 删除的段数；大于 0 时整章不能生成/导出。 */
  readonly unassignedSegments: number;
  /** 脚本存在但读取/校验失败时的错误摘要；此时 hasScript 仍为 true、segmentCount 为 0。 */
  readonly scriptError?: string;
  readonly audioPath: string | null;
  readonly jobId: string | null;
  readonly jobStatus: AudiobookJobStatus | null;
  /** 最新任务是否在创建时勾选了「重启后自动续跑」；面板只在 paused 且为 true 时自动恢复。 */
  readonly jobAutoResume: boolean;
  /** 最新章节任务的时长质检告警；没有任务时为空数组，只用于展示，不改变章节状态。 */
  readonly jobWarnings: readonly AudiobookJobWarning[];
}

export interface AudiobookProjectView {
  readonly record: AudiobookProjectRecord;
  readonly chapters: readonly AudiobookChapterSummary[];
  readonly preflight: AudiobookPreflight;
}

export interface AudiobookProjectRecord {
  readonly project: AudiobookProject;
  readonly path: string;
  readonly version: string;
}

export interface AudiobookProjectSummary {
  readonly path: string;
  readonly name: string;
  readonly bookRoot: string;
  readonly chapters: number;
}

export interface AudiobookSource {
  readonly bookRoot: string;
  readonly name: string;
  readonly chapters: readonly string[];
}

export interface AudiobookPreflight {
  readonly ttsKey: "present" | "missing";
  readonly ttsHost: string | null;
  readonly ffmpeg: boolean;
  readonly ffprobe: boolean;
}

export interface AudiobookOverview {
  readonly projects: readonly AudiobookProjectSummary[];
  readonly sources: readonly AudiobookSource[];
  readonly errors: readonly { readonly path: string; readonly message: string }[];
  readonly preflight: AudiobookPreflight;
}

/**
 * 素材与授权（N4-C）：音乐/音效目录、`素材/授权.json` 与素材视图。
 *
 * 所有 `path` 都是**工作区相对路径**（`有声剧/<book>/素材/...`），与 N4-B 的
 * `AudiobookCue.asset` 同一形态。`authorized` 已汇总“有条目 + license 有效
 * （非空且非 `unverified`）+ allowedUse 含 audiobook”，视图不另暴露 allowedUse。
 */
export type AudiobookAssetKind = "music" | "effect";
export type AudiobookAssetUse = "audiobook" | "commercial";

export interface AudiobookAssetProviderReceipt {
  readonly id: string;
  readonly model: string;
  readonly promptSha256: string;
  readonly receiptId: string | null;
  readonly generatedAt: number;
}

export interface AudiobookAssetAuthorization {
  readonly path: string;
  readonly source: string;
  readonly license: string;
  readonly allowedUse: readonly AudiobookAssetUse[];
  readonly attribution: string;
  readonly provider?: AudiobookAssetProviderReceipt;
}

export interface AudiobookAssetAuthorizationDocument {
  readonly schemaVersion: 1;
  readonly assets: readonly AudiobookAssetAuthorization[];
}

export interface AudiobookAuthorizationRecord {
  readonly document: AudiobookAssetAuthorizationDocument;
  readonly path: string;
  readonly version: string;
}

export interface AudiobookAsset {
  readonly path: string;
  readonly kind: AudiobookAssetKind;
  readonly bytes: number;
  readonly authorized: boolean;
  readonly license: string | null;
}

/** 素材生成 provider 的能力摘要；`configured` 为假时只能预览、不能生成（503）。 */
export interface AudiobookAssetProviderSummary {
  readonly id: string;
  readonly label: string;
  readonly configured: boolean;
}

export interface AudiobookAssetView {
  readonly assets: readonly AudiobookAsset[];
  readonly authorizationVersion: string | null;
  readonly providers: readonly AudiobookAssetProviderSummary[];
}

/** `POST /oh-story/audiobook/assets/generate` 的预览响应：零写入、不调用 provider。 */
export interface AudiobookAssetGenerationPreview {
  readonly estimate: number;
  readonly provider: { readonly id: string; readonly label: string };
}

/** 生成回执：与 `AudiobookAssetProviderReceipt` 同源，但对外用 `provider` 标识来源。 */
export interface AudiobookAssetGenerationReceipt {
  readonly provider: string;
  readonly model: string;
  readonly promptSha256: string;
  readonly receiptId: string | null;
  readonly generatedAt: number;
}

/** `POST /oh-story/audiobook/assets/generate` 的成功响应；`files` 都是工作区相对路径。 */
export interface AudiobookAssetGenerationResponse {
  readonly files: readonly { readonly path: string; readonly bytes: number }[];
  readonly receipt: AudiobookAssetGenerationReceipt;
}

/**
 * 完整导出（N4-C）：请求的格式开关、预检问题与导出结果。
 *
 * `AudiobookExportPreflight` 只读懂工作区（脚本、素材授权、封面、缓存音频与
 * ffmpeg 能力），不写任何文件；`ready` 为假时 `issues` 至少一条，真正的导出会
 * 以第一条 issue 的状态码拒绝。`AudiobookExportFullResult.files` 全部是工作区
 * 相对路径，含发布目录里的副本。
 */
export interface AudiobookExportFormats {
  readonly mp3: boolean;
  readonly m4b: boolean;
  readonly subtitles: readonly ("srt" | "lrc")[];
  readonly package: boolean;
}

export interface AudiobookExportIssue {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}

export interface AudiobookExportPreflight {
  readonly ready: boolean;
  readonly issues: readonly AudiobookExportIssue[];
  readonly chapters: number;
  readonly cost: { readonly chars: number; readonly requests: number; readonly estimatedCost: number };
}

export interface AudiobookExportFullResult {
  readonly files: readonly { readonly path: string; readonly bytes: number }[];
  readonly manifestPath?: string;
}

/**
 * 发布清单（N4-C）：`有声剧/<book>/发布/发布清单.json` 的结构。
 *
 * `files[].path` 是**包内相对路径**（`发布/...`），不是工作区相对路径；清单本身
 * 落在 `发布/发布清单.json`，所以包内路径与工作区路径只差 `有声剧/<book>/` 前缀。
 * `checksum` 是按路径排序后对 `path\0sha256` 逐行拼接再取 sha256 的结果，可本地
 * 复算；`cast` 只保留 id/name/voice，`providerReceipts` 不含密钥与完整 URL。
 */
export interface AudiobookManifestFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly durationMs: number | null;
}

export interface AudiobookManifestChapter {
  readonly index: number;
  readonly title: string;
  readonly audio: string | null;
  readonly subtitles: readonly string[];
}

export interface AudiobookManifestCastMember {
  readonly id: string;
  readonly name: string;
  readonly voice: string;
}

export interface AudiobookManifestLicense {
  readonly path: string;
  readonly license: string;
  readonly attribution: string;
}

/**
 * 清单里的 TTS 回执：按音色汇总字符数与脚本片段数，不含密钥与端点。
 * `segments` 是脚本片段数，不是真实 HTTP 请求数（重试与缓存命中都会让两者不同）；
 * 真实请求数看清单的 `cost.requests`（来自任务文件的 `actualRequests`）。
 */
export interface AudiobookManifestTtsReceipt {
  readonly model: string;
  readonly voice: string;
  readonly chars: number;
  readonly segments: number;
}

export interface AudiobookManifest {
  readonly schemaVersion: 1;
  readonly generatedAt: number;
  readonly book: string;
  readonly projectVersion: string;
  readonly files: readonly AudiobookManifestFile[];
  readonly chapters: readonly AudiobookManifestChapter[];
  readonly cast: readonly AudiobookManifestCastMember[];
  readonly licenses: readonly AudiobookManifestLicense[];
  readonly providerReceipts: readonly AudiobookAssetProviderReceipt[];
  readonly ttsReceipts: readonly AudiobookManifestTtsReceipt[];
  readonly cost: { readonly chars: number; readonly requests: number; readonly estimatedCost: number };
  readonly checksum: string;
}
