import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, readdir, realpath as nodeRealpath, stat as nodeStat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { FsError, type FileSystem, type FsInfo, type FsTarget, type FsVersion } from "@deepseek-ai/dsh-fs";
import type {} from "@deepseek-ai/dsh-host-webserver";
import type { SandboxPolicyService } from "@deepseek-ai/dsh-sandbox-policy";
import { SessionId } from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-typert-registry";
import {
  CREATIVE_DIRECTORIES,
  creativeRootDirectory,
  editableCreativePath,
  GAME_DIRECTORY,
  isCreativeRootPath,
  isPublishRootFile,
  isMultiBookStoryPath,
  isStoryDirectory,
  MAX_BOOK_PREFIX_DEPTH,
  pathExtension,
  ROOT_FILES,
  safeRelativePath,
  SHORT_STORY_FILES,
  SKIPPED_SCAN_DIRECTORIES,
  STORY_DIRECTORIES,
  VIDEO_DIRECTORY
} from "./creative-paths.js";

// 旧调用点从 workspace-route 取这两个常量;它们已迁到 creative-paths,这里保持再导出。
export { CREATIVE_DIRECTORIES, SHORT_STORY_FILES };
import { type GameVerificationBinding, parseVerificationObservationFile, serializeVerificationObservationFile, WorkspaceVerificationTracker, type VerificationObservationRecord } from "./game-verification.js";
import type { GameQaCheckId, GameQaCheckSummary, GameQaRunEvidence, GameQaSummary } from "./client/game-qa.js";
import { validateGameArtInventory, type GameArtDiagnostic } from "./game-art-validation.js";
import { comfyuiWorkflowStatus, probeComfyui, parseWorkspaceComfyuiConfig, comfyuiConfigResponse, validateWorkspaceComfyuiConfigBody, writeWorkspaceComfyuiConfigFile, COMFYUI_CONFIG_RELATIVE_PATH, type ComfyuiPreflightSummary, type WorkspaceComfyuiConfig } from "./comfyui-status.js";
import { workspaceExtensions, notifyWorkspaceWrite } from "./services/registry.js";
import { dramaAdapterStatuses, ensureDramaAdapterConfig, type DramaAdapterStatus } from "./drama-adapters.js";
import { commandOutput, DRAMA_PYTHON, hostPython, VIDEO_PYTHON, type PythonProbe } from "./host-python.js";
import { defaultDramaSkillRoot } from "./skill-provider.js";
import { skipVideoDirectory, summarizeVideoProject, videoProjectRoot, visibleVideoPath, type VideoProjectSummary } from "./video-project.js";
import {
  isBoundPreviewAssetRequest,
  isTrustedPreviewAssetRequest,
  isTrustedWorkspaceRequest,
  normalizePreviewAuthority
} from "./workspace-request-trust.js";

const MEDIA_TYPES: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"], [".gif", "image/gif"],
  [".mp4", "video/mp4"], [".webm", "video/webm"], [".mov", "video/quicktime"], [".mkv", "video/x-matroska"],
  [".mp3", "audio/mpeg"], [".wav", "audio/wav"], [".m4a", "audio/mp4"], [".m4b", "audio/mp4"], [".aac", "audio/aac"], [".flac", "audio/flac"],
  [".ogg", "audio/ogg"], [".opus", "audio/opus"]
]);
const MEDIA_MAX_BYTES = 256 * 1_024 * 1_024;
const FILE_LIMIT = 1_000;
const MAX_WALK_DEPTH = 20;
const PREVIEW_FILE_LIMIT = 32 * 1024 * 1024;
const PREVIEW_TOKEN_TTL_SECONDS = 24 * 3_600;
const PREVIEW_TOKEN_BUCKET_SECONDS = 12 * 3_600;

/**
 * 书名目录标记:强 marker 为一级子目录直接包含 正文/ 或 追踪/ 子目录
 * (对齐上游 oh-story 定义)。弱启发式见 isBookDirectory:无强 marker 时,
 * STORY_DIRECTORIES 中 ≥BOOK_DIRECTORY_MIN_STORY_DIRS 个直接子目录者亦视为
 * 工程根(兼容 novel-writer 等不建 正文//追踪/ 的预设)。只做一层 stat 探测,不深递归。
 */
const BOOK_MARKER_DIRECTORIES = ["正文", "追踪"] as const;
/** 弱启发式阈值:一级候选目录下至少 2 个 STORY_DIRECTORIES 直接子目录即视为工程根(单个不触发,防误报)。 */
const BOOK_DIRECTORY_MIN_STORY_DIRS = 2;
const BOOK_NAME_MAX_LENGTH = 128;
const workspaceVerificationTracker = new WorkspaceVerificationTracker();

/** Canonical DSH `connection.fetch.register` path for the combined workbench CSS asset. */
export const WORKBENCH_CSS_API_PATH = "/api/oh-story/workbench.css";

export interface WorkbenchStylesheetAsset {
  readonly css: string;
  readonly bytes: Buffer;
  readonly version: string;
  readonly etag: string;
}

let cachedWorkbenchStylesheet: WorkbenchStylesheetAsset | undefined;
let workbenchStylesheetInFlight: Promise<WorkbenchStylesheetAsset> | undefined;

let videoPreflightCache: { readonly expires: number; readonly value: VideoPreflightStatus } | undefined;
let videoPreflightInFlight: Promise<VideoPreflightStatus> | undefined;
let dramaPreflightCache: { readonly expires: number; readonly value: DramaPreflightSummary } | undefined;
let dramaPreflightInFlight: Promise<DramaPreflightSummary> | undefined;

export interface WorkspaceRouteOptions {
  readonly maxBytes: number;
  readonly trustedHosts?: readonly string[];
  readonly welcomeGuide?: () => boolean;
  /** Optional override for signed game-preview tokens (defaults to a per-mount random 32-byte key). */
  readonly previewTokenSecret?: Uint8Array;
}

/** Structural contract for DSH `@deepseek-ai/dsh-client-connection` exact Fetch routes. */
interface ConnectionFetchRouteSpec {
  readonly path: string;
  readonly methods: readonly ("GET" | "HEAD" | "POST")[];
  readonly requestBody: "buffered" | "streaming";
  readonly fetch: (request: Request) => Promise<Response>;
}

/** Structural contract for DSH's `@deepseek-ai/dsh-client-connection` service. */
interface ConnectionFetchService {
  readonly fetch?: {
    register(route: ConnectionFetchRouteSpec): () => Promise<void> | void;
  } | undefined;
  /** DSH `connection` 的 Host/Origin + 浏览器凭据检查,用于自管前缀路由(0.2.2+ 可选)。 */
  readonly requestRejection?: (request: { readonly headers: IncomingMessage["headers"] }) => 401 | 403 | undefined;
}

/** 扩展缝的路由段:扩展 name 与它处理的 `/oh-story/<段>` 一致,另有两段由同模块顺带处理。 */
const EXTRA_WORKSPACE_ROUTE_PREFIXES: readonly string[] = ["annotations", "state"];

function workspaceExtensionPrefixes(): string[] {
  const names = workspaceExtensions().map((extension) => extension.name);
  return [...new Set([...names, ...EXTRA_WORKSPACE_ROUTE_PREFIXES])].filter((prefix) => /^[a-z][a-z0-9-]*$/u.test(prefix));
}

/**
 * 扩展缝的信任检查:自管的 `/api/oh-story/<feature>` 前缀会遮住 connection 的 `/api`,
 * 所以先用 connection.requestRejection(可用时)复用 DSH 的 Host/Origin 与凭据判断,
 * 再走 fork 原有的 workspace 信任名单。
 */
function extensionRejection(connection: ConnectionFetchService | undefined, request: IncomingMessage, options: WorkspaceRouteOptions): 401 | 403 | undefined {
  const viaConnection = connection?.requestRejection?.({ headers: request.headers });
  if (viaConnection !== undefined) return viaConnection;
  return isTrustedWorkspaceRequest(request, options.trustedHosts ?? []) ? undefined : 403;
}

/** 扩展缝:核心路由不认识的一切都由 services/* 注册的 extension 处理。 */
async function handleExtensionRequest(
  context: Context,
  connection: ConnectionFetchService | undefined,
  request: IncomingMessage,
  response: ServerResponse,
  options: WorkspaceRouteOptions,
  apiPrefix?: string
): Promise<void> {
  const rejection = extensionRejection(connection, request, options);
  if (rejection !== undefined) {
    send(response, rejection, { error: rejection === 401 ? "未登录或凭据失效。" : "请求来源不受信任。" });
    return;
  }
  if (apiPrefix !== undefined) {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    // 扩展处理器只认 `/oh-story/<feature>...`;把 `/api/oh-story/<feature>` 原样映射回去。
    request.url = `${url.pathname.replace(/^\/api\/oh-story/u, "/oh-story")}${url.search}`;
  }
  try {
    for (const extension of workspaceExtensions()) {
      if (await extension.handle(context, request, response, options)) return;
    }
    send(response, 404, { error: "Oh Story route not found." });
  } catch (error) {
    if (response.writableEnded || response.destroyed) return;
    const mapped = error instanceof WorkspaceHttpError ? error : mapFsError(error);
    if (mapped === undefined) context.logger("oh-story").error("workspace extension failed", error);
    send(response, mapped?.status ?? 500, { error: mapped?.message ?? "Oh Story workspace operation failed." });
  }
}

/** Host-process capability probe for Video Recap 0.8.0 (local-first; zero MiMo dependencies). */
export interface VideoPreflightStatus {
  readonly python: PythonProbe;
  readonly ffmpeg: { readonly ok: boolean; readonly subtitles: boolean };
  readonly ffprobe: { readonly ok: boolean };
  readonly tts: {
    readonly local: { readonly ok: boolean; readonly engine?: "say" | "espeak-ng" | "espeak" | undefined };
    readonly fish: boolean;
    /** Matches upstream `tts.py --engine auto`: true when both `OPENAI_API_KEY` and `TTS_API_URL` are set. */
    readonly openai: boolean;
    /** True when `OPENAI_API_KEY` is set (usable via explicit `--engine openai`). */
    readonly openaiApiKey?: boolean | undefined;
    /** Matches upstream `tts.py`: true when `INDEX_TTS_ENDPOINT` is a valid `http(s)` URL without `@`. */
    readonly indexTts: boolean;
    /** True when `INDEX_TTS_VOICE` is also configured in host env (optional when passed via `--voice`). */
    readonly indexTtsVoice?: boolean | undefined;
  };
  readonly asr: {
    readonly localWhisper: { readonly ok: boolean; readonly cli?: "whisper" | "faster-whisper" | "mlx_whisper" | "whisper-cli" | undefined };
    readonly remote: boolean;
  };
}

/**
 * Host-process view of short-drama production: which bundled media adapters
 * have their environment set, and where the adapter config the Agent passes to
 * `production_tool.py run` lives. Values never leave the process.
 */
export interface DramaPreflightSummary {
  readonly python: PythonProbe;
  readonly adapterConfig: { readonly path: string; readonly generated: boolean; readonly ok: boolean };
  readonly adapters: readonly DramaAdapterStatus[];
  /**
   * runnerReady mirrors the already-probed python.ok: false means the host has
   * no usable interpreter, so the ComfyUI runner cannot execute even when the
   * service is online. The client uses it to warn instead of showing "已配置".
   */
  readonly comfyui: ComfyuiPreflightSummary & { readonly runnerReady: boolean };
}

export interface WorkspaceFile {
  readonly path: string;
  readonly bytes: number;
  readonly version: string;
  readonly kind: "text" | "media";
  readonly mimeType?: string | undefined;
}

export interface GameProjectSummary {
  readonly id: string;
  readonly root: string;
  readonly title: string;
  readonly previewReady: boolean;
  readonly previewUrl?: string | undefined;
  readonly previewVersion: string;
  readonly verification: GameVerificationSummary;
  readonly qa: GameQaSummary;
  /** ART-* 三方校验诊断(登记/art/ 落盘/build 接入);未走美术流时为空数组。 */
  readonly gameArtDiagnostics?: readonly GameArtDiagnostic[];
}

interface GameVerificationSummary {
  readonly status: "NOT_RUN" | "FAIL" | "PASS";
  readonly checks: Readonly<Record<string, "NOT_RUN" | "FAIL" | "PASS">>;
  readonly runId?: string | undefined;
  readonly limitations: readonly { readonly scope: string; readonly reason: string }[];
  readonly binding: GameVerificationBinding;
  readonly verifiedPreviewVersion?: string | undefined;
}

export interface WorkspacePayload {
  readonly cwd: string;
  readonly files: readonly WorkspaceFile[];
  readonly truncated: boolean;
  readonly games: readonly GameProjectSummary[];
  readonly videos: readonly VideoProjectSummary[];
  readonly metadataErrors: readonly string[];
  readonly welcomeGuide: boolean;
  /** 前端无法 stat 磁盘:书名目录名单随 payload 下发,供 creativeRelativePath 做两段判定。 */
  readonly bookDirectories: readonly string[];
  readonly shortDrama: Record<string, unknown> | null;
  readonly mode: "dsh-session";
}

export interface PreviewTokenPayload {
  readonly sessionId: string;
  readonly root: string;
  /** Normalized minting Host authority (`host[:port]`) bound into the HMAC payload. */
  readonly host?: string | undefined;
  /** Expiry unix timestamp in seconds. */
  readonly exp: number;
}

/** Shape posted by the injected game preview HTML bridge via `window.parent.postMessage`. */
export interface GamePreviewErrorMessage {
  readonly type: "oh-story:game-preview-error";
  readonly message: string;
  readonly filename?: string | undefined;
  readonly lineno?: number | undefined;
  readonly colno?: number | undefined;
}

export interface WorkspaceRealm {
  /** HTTP 会话解析出的 DSH sessionId;直接由 Agent 构建 realm 的工具(task-tool)没有这一层。 */
  readonly sessionId?: string | undefined;
  readonly agent: Agent;
  readonly fs: FileSystem;
  readonly sandboxPolicy: SandboxPolicyService;
  readonly cwd: string;
  readonly root: FsTarget;
}

interface ReadFileResult {
  readonly content: string;
  readonly bytes: number;
  readonly version: FsVersion;
}

export class WorkspaceHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function configured(env: NodeJS.ProcessEnv, ...names: readonly string[]): boolean {
  return names.some((name) => (env[name] ?? "").trim() !== "");
}

function resetPreflightCaches(): void {
  videoPreflightCache = undefined;
  videoPreflightInFlight = undefined;
  dramaPreflightCache = undefined;
  dramaPreflightInFlight = undefined;
}

export function createPreviewTokenSecret(): Buffer {
  return randomBytes(32);
}

/** Reset the cached workbench stylesheet (for recovery and unit tests). */
export function resetWorkbenchStylesheetCache(): void {
  cachedWorkbenchStylesheet = undefined;
  workbenchStylesheetInFlight = undefined;
}

/**
 * Load and cache the combined workbench stylesheet (`lib/workbench.css` in built packages,
 * falling back to concatenating `src/client/*.css` during direct source/test runs).
 * Empty reads are never cached so transient startup/rebuild failures recover automatically.
 */
/**
 * 工作区级 ComfyUI 配置读写:工作区根 `.comfyui/config.json`(插件领域数据,非宿主状态)。
 * 读:realm.fs.resolve + contains 守界 + readBytes 上限,不存在/超限/坏 JSON 一律回 {}。
 * 写:严格校验(非法 URL/未知键 400)后,经 processPath 落本地做 tmp+rename 原子发布。
 * 短剧 drama 链路的 runner 由上游 production_tool spawn,走不到这里——该链路只能用环境变量。
 */
async function readRealmComfyuiConfig(realm: WorkspaceRealm, maxBytes: number): Promise<WorkspaceComfyuiConfig> {
  const target = await realm.fs.resolve(COMFYUI_CONFIG_RELATIVE_PATH, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) return {};
  const info = await realm.fs.stat(target).catch(() => undefined);
  if (info?.type !== "file") return {};
  let bytes: Uint8Array;
  try {
    bytes = await realm.fs.readBytes(target, undefined, maxBytes);
  } catch {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return {};
  }
  return parseWorkspaceComfyuiConfig(parsed);
}

/**
 * 工作区配置原子写:dsh-fs 的 writeText 本身是原子发布(atomic create-or-replace),
 * 无 mkdir 语义——但 `.comfyui/config.json` 的父目录恒为工作区内固定名,resolve 后
 * writeText 会连同缺失父目录一起创建(与现有 PUT /oh-story/file 同语义)。
 * 先 stat:父目录缺失时直接走本地 processPath + mkdir + tmp/rename,与 node 侧写盘保持一致。
 */
async function writeRealmComfyuiConfig(
  realm: WorkspaceRealm,
  config: WorkspaceComfyuiConfig,
  maxBytes: number
): Promise<WorkspaceComfyuiConfig> {
  const directory = await realm.fs.resolve(".comfyui", { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, directory)) throw new WorkspaceHttpError(403, "文件路径离开了 DSH 工作目录。");
  // dsh-fs 无 mkdir:父目录缺失时回退本地 processPath 建目录(与 drama-adapters 私有目录同模式)。
  const dirInfo = await realm.fs.stat(directory).catch(() => undefined);
  if (dirInfo === undefined) {
    const localRoot = realm.fs.processPath(realm.root);
    return writeWorkspaceComfyuiConfigFile(localRoot, config);
  }
  if (dirInfo.type !== "directory") throw new WorkspaceHttpError(409, ".comfyui 不是目录，无法写入配置。");
  const target = await realm.fs.resolve(COMFYUI_CONFIG_RELATIVE_PATH, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new WorkspaceHttpError(403, "文件路径离开了 DSH 工作目录。");
  const body = `${JSON.stringify(config)}\n`;
  if (Buffer.byteLength(body, "utf8") > maxBytes) throw new WorkspaceHttpError(413, "文件超过工作台大小限制。");
  await realm.fs.writeText(
    target,
    body,
    undefined,
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session })
  );
  return config;
}

export async function loadWorkbenchStylesheet(
  readText: (file: string) => Promise<string> = (file) => readFile(file, "utf8")
): Promise<WorkbenchStylesheetAsset> {
  if (cachedWorkbenchStylesheet !== undefined) return cachedWorkbenchStylesheet;
  workbenchStylesheetInFlight ??= (async () => {
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      const candidates = [
        resolve(here, "workbench.css"),
        resolve(here, "../lib/workbench.css")
      ];
      let css: string | undefined;
      for (const candidate of candidates) {
        css = await readText(candidate).catch(() => undefined);
        if (css !== undefined && css.trim() !== "") break;
      }
      if (css === undefined || css.trim() === "") {
        const sourceFiles = [
          resolve(here, "client/plugin.css"),
          resolve(here, "client/game-canvas.css"),
          resolve(here, "client/video-studio.css"),
          resolve(here, "client/tool-card.css")
        ];
        const parts = await Promise.all(sourceFiles.map((file) => readText(file).catch(() => "")));
        css = parts.filter((part) => part.trim() !== "").join("\n");
      }
      const bytes = Buffer.from(css, "utf8");
      const version = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
      const asset: WorkbenchStylesheetAsset = { css, bytes, version, etag: `"sha256-${version}"` };
      if (css.trim() !== "") {
        cachedWorkbenchStylesheet = asset;
      }
      return asset;
    } finally {
      workbenchStylesheetInFlight = undefined;
    }
  })();
  return workbenchStylesheetInFlight;
}

/**
 * Mint an HMAC-SHA256 signed capability token bound to `{ sessionId, root, host?, exp }`.
 * By default `exp` is quantized to 12-hour buckets (yielding 12–24 hour validity) so periodic
 * workspace polls keep a stable `previewUrl` and active game iframes never rotate or 401 mid-play.
 */
export function mintPreviewToken(
  secret: Uint8Array,
  input: {
    readonly sessionId: string;
    readonly root: string;
    readonly host?: string | undefined;
    readonly exp?: number | undefined;
  },
  nowMs = Date.now()
): string {
  if (input.sessionId === "" || !gameRoot(input.root)) {
    throw new WorkspaceHttpError(400, "游戏预览标识无效。");
  }
  const nowSec = Math.floor(nowMs / 1_000);
  const exp = input.exp ?? (Math.floor(nowSec / PREVIEW_TOKEN_BUCKET_SECONDS) + 2) * PREVIEW_TOKEN_BUCKET_SECONDS;
  const boundHost = normalizePreviewAuthority(input.host);
  const claims: Record<string, unknown> = {
    s: input.sessionId,
    r: input.root,
    ...(boundHost === undefined ? {} : { h: boundHost }),
    exp
  };
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest().toString("base64url");
  return `${payload}.${signature}`;
}

/** Verify a signed preview capability token with constant-time HMAC comparison and expiry check. */
export function verifyPreviewToken(tokenValue: string, secret: Uint8Array, nowMs = Date.now()): PreviewTokenPayload {
  const parts = tokenValue.split(".");
  if (parts.length !== 2) throw new WorkspaceHttpError(403, "游戏预览令牌无效。");
  const [payloadB64, sigB64] = parts;
  if (
    payloadB64 === undefined || sigB64 === undefined
    || !/^[A-Za-z0-9_-]+$/u.test(payloadB64)
    || !/^[A-Za-z0-9_-]+$/u.test(sigB64)
  ) {
    throw new WorkspaceHttpError(403, "游戏预览令牌无效。");
  }
  const expected = createHmac("sha256", secret).update(payloadB64).digest();
  const actual = Buffer.from(sigB64, "base64url");
  if (actual.byteLength !== expected.byteLength || !timingSafeEqual(actual, expected)) {
    throw new WorkspaceHttpError(403, "游戏预览令牌签名无效。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new WorkspaceHttpError(403, "游戏预览令牌格式无效。");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new WorkspaceHttpError(403, "游戏预览令牌格式无效。");
  }
  const record = parsed as Record<string, unknown>;
  const sessionId = record.s;
  const root = record.r;
  const host = record.h;
  const exp = record.exp;
  if (
    typeof sessionId !== "string" || sessionId === ""
    || typeof root !== "string" || !gameRoot(root)
    || (host !== undefined && (typeof host !== "string" || normalizePreviewAuthority(host) === undefined))
    || typeof exp !== "number" || !Number.isSafeInteger(exp)
  ) {
    throw new WorkspaceHttpError(403, "游戏预览令牌内容无效。");
  }
  if (exp * 1_000 <= nowMs) {
    throw new WorkspaceHttpError(401, "游戏预览令牌已过期，请刷新工作区。");
  }
  if (exp - Math.floor(nowMs / 1_000) > PREVIEW_TOKEN_TTL_SECONDS * 2) {
    throw new WorkspaceHttpError(403, "游戏预览令牌有效期异常。");
  }
  return { sessionId, root, ...(host === undefined ? {} : { host }), exp };
}

/**
 * 短剧预检:无工作区文件时走 30s host-wide 缓存(env-only);带工作区文件时按
 * env > workspace-file > default 合并后实时探测,不进共享缓存(多工作区内容
 * 不同,共用缓存会串味)。响应形状不变。
 */
export async function dramaPreflight(file: WorkspaceComfyuiConfig = {}): Promise<DramaPreflightSummary> {
  const hasWorkspaceFile = file.baseUrl !== undefined || file.workflow !== undefined || file.workflowDir !== undefined;
  if (!hasWorkspaceFile) {
    if (dramaPreflightCache !== undefined && dramaPreflightCache.expires > Date.now()) return dramaPreflightCache.value;
    // One probe per cache miss: concurrent requests share the write instead of
    // racing it, and the write itself is atomic (temp file + rename).
    dramaPreflightInFlight ??= (async () => {
      try {
        const value = await buildDramaPreflight();
        dramaPreflightCache = { expires: Date.now() + 30_000, value };
        return value;
      } finally { dramaPreflightInFlight = undefined; }
    })();
    return dramaPreflightInFlight;
  }
  return buildDramaPreflight(file);
}

async function buildDramaPreflight(file: WorkspaceComfyuiConfig = {}): Promise<DramaPreflightSummary> {
  const python = await hostPython(DRAMA_PYTHON);
  const adapterConfig = await ensureDramaAdapterConfig(defaultDramaSkillRoot(), { python: python.command });
  // 探测失败只写 online:false,不影响路由其余部分:这是探测语义本身,不算吞错。
  const probe = await probeComfyui(process.env, undefined, file).catch((error: unknown) => ({
    online: false as const,
    baseUrl: "unknown",
    error: `探测异常:${error instanceof Error ? error.message : String(error)}`
  }));
  return {
    python: python.probe,
    adapterConfig,
    adapters: dramaAdapterStatuses(),
    comfyui: { ...probe, workflow: comfyuiWorkflowStatus(process.env, file), runnerReady: python.probe.ok }
  };
}

async function commandExistsOnPath(
  name: string,
  probeCommand: (command: string, args: readonly string[]) => Promise<string | undefined>,
  platform: NodeJS.Platform
): Promise<boolean> {
  const locator = platform === "win32" ? "where" : "which";
  const output = await probeCommand(locator, [name]);
  return output !== undefined && output.trim() !== "";
}

/** Mirror vendored `tts.py:213-214`: IndexTTS endpoint must be an `http(s)` URL with a hostname and no `@` in netloc. */
function isValidIndexTtsEndpoint(raw: string | undefined): boolean {
  const value = (raw ?? "").trim();
  if (value === "") return false;
  const schemeEnd = value.indexOf("://");
  if (schemeEnd < 0) return false;
  const rest = value.slice(schemeEnd + 3);
  const authorityEnd = rest.search(/[/?#]/u);
  const netloc = authorityEnd < 0 ? rest : rest.slice(0, authorityEnd);
  if (netloc.includes("@")) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "";
  } catch {
    return false;
  }
}

async function isRegularFile(path: string): Promise<boolean> {
  return nodeStat(path).then((info) => info.isFile(), () => false);
}

/**
 * Pure, testable Video Recap 0.8.0 host capability probe.
 * Probes local必需 tools (Python 3.10+, ffmpeg+libass, ffprobe) plus optional
 * offline/cloud TTS and local Whisper / remote ASR backends.
 */
export async function probeVideoPreflight(options: {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly probeCommand?: (command: string, args: readonly string[]) => Promise<string | undefined>;
  readonly isFile?: (path: string) => Promise<boolean>;
} = {}): Promise<VideoPreflightStatus> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const probeCommand = options.probeCommand ?? commandOutput;
  const checkFile = options.isFile ?? isRegularFile;
  const has = (name: string): Promise<boolean> => commandExistsOnPath(name, probeCommand, platform);
  const whisperModelPath = (env.WHISPER_MODEL_PATH ?? "").trim();

  const [
    pythonResult,
    ffmpegOutput,
    ffmpegFilters,
    ffprobeOutput,
    hasSay,
    hasEspeakNg,
    hasEspeak,
    hasWhisper,
    hasFasterWhisper,
    hasMlxWhisper,
    hasWhisperCli,
    whisperModelExists
  ] = await Promise.all([
    hostPython(VIDEO_PYTHON, probeCommand, platform),
    probeCommand("ffmpeg", ["-version"]),
    probeCommand("ffmpeg", ["-hide_banner", "-filters"]),
    probeCommand("ffprobe", ["-version"]),
    platform === "darwin" ? has("say") : Promise.resolve(false),
    has("espeak-ng"),
    has("espeak"),
    has("whisper"),
    has("faster-whisper"),
    has("mlx_whisper"),
    has("whisper-cli"),
    whisperModelPath !== "" ? checkFile(whisperModelPath) : Promise.resolve(false)
  ]);

  const localTtsEngine: "say" | "espeak-ng" | "espeak" | undefined = hasSay ? "say"
    : hasEspeakNg ? "espeak-ng"
      : hasEspeak ? "espeak"
        : undefined;
  const whisperCliReady = hasWhisperCli && whisperModelExists;
  const localWhisperCli: "whisper" | "faster-whisper" | "mlx_whisper" | "whisper-cli" | undefined = hasWhisper ? "whisper"
    : hasFasterWhisper ? "faster-whisper"
      : hasMlxWhisper ? "mlx_whisper"
        : whisperCliReady ? "whisper-cli"
          : undefined;
  const openaiApiKey = configured(env, "OPENAI_API_KEY");
  const openaiAuto = openaiApiKey && configured(env, "TTS_API_URL");

  return {
    python: pythonResult.probe,
    ffmpeg: { ok: ffmpegOutput !== undefined, subtitles: /\bsubtitles\b/u.test(ffmpegFilters ?? "") },
    ffprobe: { ok: ffprobeOutput !== undefined },
    tts: {
      local: { ok: localTtsEngine !== undefined, engine: localTtsEngine },
      fish: configured(env, "FISH_API_KEY", "FISH_AUDIO_API_KEY"),
      openai: openaiAuto,
      openaiApiKey,
      indexTts: isValidIndexTtsEndpoint(env.INDEX_TTS_ENDPOINT),
      indexTtsVoice: configured(env, "INDEX_TTS_VOICE")
    },
    asr: {
      localWhisper: { ok: localWhisperCli !== undefined, cli: localWhisperCli },
      remote: configured(env, "ASR_API_URL") && configured(env, "ASR_API_KEY")
    }
  };
}

async function videoPreflight(): Promise<VideoPreflightStatus> {
  if (videoPreflightCache !== undefined && videoPreflightCache.expires > Date.now()) return videoPreflightCache.value;
  videoPreflightInFlight ??= (async () => {
    try {
      const value = await probeVideoPreflight();
      videoPreflightCache = { expires: Date.now() + 30_000, value };
      return value;
    } finally { videoPreflightInFlight = undefined; }
  })();
  return videoPreflightInFlight;
}

export function send(response: ServerResponse, status: number, value: unknown): void {
  const body = `${JSON.stringify(value)}\n`;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(body);
}

export interface ByteRange { readonly start: number; readonly end: number }

/**
 * RFC 9110 14.2: a Range this server cannot parse or does not support is ignored (`undefined`, full
 * 200 response); only a well-formed but unsatisfiable range earns a 416 (`null`).
 */
export function parseByteRange(value: string | undefined, size: number): ByteRange | undefined | null {
  const match = value === undefined ? null : /^bytes=(\d*)-(\d*)$/u.exec(value.trim());
  if (match === null) return undefined;
  const left = match[1] ?? "";
  const right = match[2] ?? "";
  if (left === "") {
    const suffix = Number(right);
    if (right === "" || !Number.isSafeInteger(suffix)) return undefined;
    return suffix === 0 || size <= 0 ? null : { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(left);
  const requestedEnd = right === "" ? Number.MAX_SAFE_INTEGER : Number(right);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || requestedEnd < start) return undefined;
  return start >= size ? null : { start, end: Math.min(requestedEnd, size - 1) };
}

function mediaHeaders(
  mimeType: string,
  size: number,
  range: ByteRange | undefined,
  extraHeaders: Readonly<Record<string, string | number>> = {}
): Record<string, string | number> {
  const start = range?.start ?? 0;
  const end = range?.end ?? size - 1;
  return {
    "content-type": mimeType,
    "content-length": Math.max(0, end - start + 1),
    "cache-control": "private, max-age=60",
    "accept-ranges": "bytes",
    ...(range === undefined ? {} : { "content-range": `bytes ${String(start)}-${String(end)}/${String(size)}` }),
    "x-content-type-options": "nosniff",
    ...extraHeaders
  };
}

function stringifyHeaders(headers: Readonly<Record<string, string | number>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) out[key] = String(value);
  return out;
}

function jsonResponse(status: number, value: unknown): Response {
  const body = `${JSON.stringify(value)}\n`;
  return new Response(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(Buffer.byteLength(body)),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

function mediaBytesResponse(
  method: string,
  rangeHeader: string | undefined,
  bytes: Uint8Array,
  mimeType: string,
  extraHeaders: Readonly<Record<string, string | number>> = {}
): Response {
  const range = parseByteRange(rangeHeader, bytes.byteLength);
  if (range === null) {
    return new Response(null, {
      status: 416,
      headers: stringifyHeaders({ "content-range": `bytes */${String(bytes.byteLength)}`, "cache-control": "no-store", ...extraHeaders })
    });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? bytes.byteLength - 1;
  const body = bytes.subarray(start, end + 1);
  return new Response(method === "HEAD" ? null : new Uint8Array(body), {
    status: range === undefined ? 200 : 206,
    headers: stringifyHeaders(mediaHeaders(mimeType, bytes.byteLength, range, extraHeaders))
  });
}

/**
 * Resolve the target to a path this web host may open directly, or `undefined` when it may not.
 * `processPath` is canonical in the backend's execution world, which is not necessarily this
 * process's, so containment is re-checked against the host-visible workspace root: a remote path
 * that happens to exist locally never becomes a stream.
 */
async function hostWorkspaceFile(realm: WorkspaceRealm, target: FsTarget, expectedSize: number): Promise<string | undefined> {
  const [root, path] = await Promise.all([
    nodeRealpath(realm.fs.processPath(realm.root)),
    nodeRealpath(realm.fs.processPath(target))
  ]);
  const inside = relative(root, path);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return undefined;
  const local = await nodeStat(path);
  return local.isFile() && local.size === expectedSize ? path : undefined;
}

async function workspaceMediaResponse(
  method: string,
  rangeHeader: string | undefined,
  realm: WorkspaceRealm,
  target: FsTarget,
  info: FsInfo,
  mimeType: string,
  signal: AbortSignal,
  extraHeaders: Readonly<Record<string, string | number>> = {},
  maxBytes = MEDIA_MAX_BYTES
): Promise<Response> {
  const expectedSize = info.size;
  if (expectedSize !== undefined) {
    const range = parseByteRange(rangeHeader, expectedSize);
    if (range === null) {
      return new Response(null, {
        status: 416,
        headers: stringifyHeaders({ "content-range": `bytes */${String(expectedSize)}`, "cache-control": "no-store", ...extraHeaders })
      });
    }
    // A remote filesystem may expose a process path this web host cannot read; stream locally when
    // host-visible, otherwise fall back to DSH's bounded byte-range / binary API.
    const processPath = await hostWorkspaceFile(realm, target, expectedSize).catch(() => undefined);
    if (processPath !== undefined) {
      const headers = stringifyHeaders(mediaHeaders(mimeType, expectedSize, range, extraHeaders));
      if (method === "HEAD") {
        return new Response(null, { status: range === undefined ? 200 : 206, headers });
      }
      const stream = createReadStream(processPath, range === undefined ? undefined : { start: range.start, end: range.end });
      const onAbort = (): void => { stream.destroy(); };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      stream.once("close", () => { signal.removeEventListener("abort", onAbort); });
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
        status: range === undefined ? 200 : 206,
        headers
      });
    }
    if (method === "HEAD") {
      return new Response(null, {
        status: range === undefined ? 200 : 206,
        headers: stringifyHeaders(mediaHeaders(mimeType, expectedSize, range, extraHeaders))
      });
    }
    if (range !== undefined && typeof realm.fs.readByteRange === "function") {
      const length = range.end - range.start + 1;
      if (length > maxBytes) throw new WorkspaceHttpError(413, "远程媒体分段超过工作台预览大小限制。");
      const rawChunk = await realm.fs.readByteRange(target, { offset: range.start, length }, signal);
      const chunk = rawChunk.byteLength > length ? rawChunk.subarray(0, length) : rawChunk;
      if (chunk.byteLength === 0) {
        return new Response(null, {
          status: 416,
          headers: stringifyHeaders({ "content-range": "bytes */*", "cache-control": "no-store", ...extraHeaders })
        });
      }
      const actualRange: ByteRange = { start: range.start, end: range.start + chunk.byteLength - 1 };
      const totalSize = chunk.byteLength < length ? actualRange.end + 1 : expectedSize;
      return new Response(new Uint8Array(chunk), {
        status: 206,
        headers: stringifyHeaders(mediaHeaders(mimeType, totalSize, actualRange, extraHeaders))
      });
    }
    if (expectedSize > maxBytes) throw new WorkspaceHttpError(413, "远程媒体超过工作台回退预览大小限制。");
  }
  return mediaBytesResponse(method, rangeHeader, await realm.fs.readBytes(target, signal, maxBytes), mimeType, extraHeaders);
}

async function fetchJsonBody(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new WorkspaceHttpError(413, "请求内容过大。");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  if (request.body !== null) {
    const reader = request.body.getReader();
    try {
      for (let item = await reader.read(); !item.done; item = await reader.read()) {
        const value = Buffer.from(item.value);
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new WorkspaceHttpError(413, "请求内容过大。");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new WorkspaceHttpError(400, "请求必须是 JSON 对象。");
  }
}

/** Node 侧扩展缝(services/*)的 JSON body 读取;fetch 路由用下面的 fetchJsonBody。 */
export async function jsonBody(request: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Uint8Array>) {
    const value = Buffer.from(chunk);
    size += value.byteLength;
    if (size > maxBytes) throw new WorkspaceHttpError(413, "请求内容过大。");
    chunks.push(value);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new WorkspaceHttpError(400, "请求必须是 JSON 对象。");
  }
}

async function writeFetchResponseToNode(
  request: IncomingMessage,
  response: ServerResponse,
  fetchResponse: Response,
  signal: AbortSignal
): Promise<void> {
  const headers: Record<string, string> = {};
  fetchResponse.headers.forEach((value, key) => { headers[key] = value; });
  response.writeHead(fetchResponse.status, headers);
  if (request.method === "HEAD" || fetchResponse.body === null) {
    await fetchResponse.body?.cancel().catch(() => undefined);
    response.end();
    return;
  }
  const reader = fetchResponse.body.getReader();
  const cancel = (): void => { void reader.cancel().catch(() => undefined); };
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  let cancelled = false;
  try {
    for (let item = await reader.read(); !item.done; item = await reader.read()) {
      if (signal.aborted || response.destroyed) {
        cancelled = true;
        break;
      }
      if (!response.write(Buffer.from(item.value)) && !response.destroyed && !signal.aborted) {
        await new Promise<void>((accept) => {
          const done = (): void => {
            response.off("drain", done);
            response.off("close", done);
            accept();
          };
          response.once("drain", done);
          response.once("close", done);
        });
        if (signal.aborted || response.destroyed) {
          cancelled = true;
          break;
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (cancelled || response.destroyed || signal.aborted) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
  if (!response.writableEnded && !response.destroyed) response.end();
}

export function assertCreativePath(path: string, kind: "text" | "media"): void {
  if (kind === "text" ? !editableCreativePath(path) : !MEDIA_TYPES.has(pathExtension(path))) {
    throw new WorkspaceHttpError(415, kind === "text" ? "工作台不支持编辑该文件类型。" : "目标不是受支持的短剧媒体文件。");
  }
  if (!safeRelativePath(path) || !isCreativeRootPath(path)) {
    throw new WorkspaceHttpError(403, "文件路径不在创作工作台中。");
  }
}

export function mediaMimeTypeForPath(path: string): string | undefined {
  return MEDIA_TYPES.get(pathExtension(path));
}

/** 书名目录候选:单段非隐藏名,不与根白名单目录重名,长度设上限防异常输入。 */
function isBookName(value: string | undefined): boolean {
  return value !== undefined
    && value !== ""
    && value !== "."
    && value !== ".."
    && !value.startsWith(".")
    && value.length <= BOOK_NAME_MAX_LENGTH
    && !CREATIVE_DIRECTORIES.some((directory) => directory === value);
}

/**
 * 两段书名路径的结构判定:`<书名目录>/<STORY_DIRECTORIES>/...`。
 * 只做形状检查,书名目录的真实存在性由 creativeTarget / discoverBookDirectories 再校验。
 */
export function isBookNestedStoryPath(path: string): boolean {
  const parts = path.split("/");
  return parts.length >= 2 && isBookName(parts[0]) && STORY_DIRECTORIES.some((directory) => directory === parts[1]);
}

/**
 * 书名目录存在性:强 marker(直接包含 正文/ 或 追踪/ 子目录)或弱启发式
 * (STORY_DIRECTORIES 中 ≥BOOK_DIRECTORY_MIN_STORY_DIRS 个直接子目录)任一成立
 * 即视为工程根,二者为 OR 关系。单本三件套(正文.md/设定.md/小节大纲.md)与
 * 设定/题材定位.md 单书布局也认(与 listFiles 的 isNovelBookDirectory 同口径)。
 * 各一次 stat,不深递归。
 */
async function isBookDirectory(realm: WorkspaceRealm, name: string): Promise<boolean> {
  const isDirectory = async (relative: string): Promise<boolean> => {
    const target = await realm.fs.resolve(relative, { cwd: realm.cwd }).catch(() => undefined);
    if (target === undefined || !realm.fs.contains(realm.root, target)) return false;
    return (await realm.fs.stat(target).catch(() => undefined))?.type === "directory";
  };
  for (const marker of BOOK_MARKER_DIRECTORIES) {
    if (await isDirectory(`${name}/${marker}`)) return true;
  }
  // 单书三件套(正文.md/设定.md/小节大纲.md)与 设定/题材定位.md 也是上游识别的工程根。
  const bookTarget = await realm.fs.resolve(name, { cwd: realm.cwd }).catch(() => undefined);
  if (bookTarget === undefined || !realm.fs.contains(realm.root, bookTarget)) return false;
  const entries = await realm.fs.listDir(bookTarget).catch(() => []);
  const files = new Set(entries.filter((entry) => entry.type === "file").map((entry) => entry.name));
  if (files.has("正文.md")) return true;
  if (files.has("设定.md") && files.has("小节大纲.md")) return true;
  if (entries.some((entry) => entry.type === "directory" && entry.name === "设定")
    && await isDirectory(`${name}/设定/题材定位.md`)) return true;
  // 弱启发式:兼容 novel-writer 等不建 正文//追踪/ 的预设(如只有 大纲/+设定/)。
  let storyDirCount = 0;
  for (const directory of STORY_DIRECTORIES) {
    if (BOOK_MARKER_DIRECTORIES.some((marker) => marker === directory)) continue;
    if (!await isDirectory(`${name}/${directory}`)) continue;
    storyDirCount += 1;
    if (storyDirCount >= BOOK_DIRECTORY_MIN_STORY_DIRS) return true;
  }
  return false;
}

/**
 * 书名目录发现:只枚举 cwd 一级子目录,根白名单目录与点文件除外;
 * 判定口径见 isBookDirectory(强 marker、单书三件套或弱启发式);
 * 单个候选探测失败只跳过该候选,不中断整轮发现。
 */
export async function discoverBookDirectories(realm: WorkspaceRealm): Promise<string[]> {
  const books: string[] = [];
  for (const entry of await realm.fs.listDir(realm.root)) {
    if (entry.type !== "directory" || !isBookName(entry.name)) continue;
    if (!realm.fs.contains(realm.root, entry.target)) continue;
    if (await isBookDirectory(realm, entry.name).catch(() => false)) books.push(entry.name);
  }
  return books.sort((left, right) => left.localeCompare(right, "zh-Hans-CN"));
}

export async function workspaceRealmForSession(context: Context, rawId: string, signal?: AbortSignal): Promise<WorkspaceRealm> {
  if (rawId === "") throw new WorkspaceHttpError(400, "缺少 DSH sessionId。");
  const lookup = context.typert.lookups.get("agent");
  if (lookup === undefined) throw new WorkspaceHttpError(503, "DSH Agent lookup 当前不可用。");
  let agent: Agent | undefined;
  try {
    agent = await lookup.resolve(SessionId(rawId)) as Agent | undefined;
  } catch {
    throw new WorkspaceHttpError(404, "DSH 会话不可用。");
  }
  if (agent === undefined) throw new WorkspaceHttpError(404, "DSH 会话不可用。");
  if (agent.session.header.parentSession !== undefined || agent.session.header.origin === "subagent") {
    throw new WorkspaceHttpError(403, "子 Agent 会话不开放创作编辑器。");
  }
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new WorkspaceHttpError(409, "当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new WorkspaceHttpError(503, "DSH 文件系统当前不可用。");
  return { sessionId: rawId, agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd, signal === undefined ? undefined : { signal }) };
}

export async function workspaceRealm(context: Context, url: URL, signal?: AbortSignal): Promise<WorkspaceRealm> {
  const rawId = url.searchParams.get("sessionId");
  if (rawId === null) throw new WorkspaceHttpError(400, "缺少 DSH sessionId。");
  return workspaceRealmForSession(context, rawId, signal);
}

/** Reject any symlink component along `relativePath` before resolving it. */
async function assertNoSymlinkSegments(realm: WorkspaceRealm, relativePath: string, signal?: AbortSignal): Promise<void> {
  if (typeof realm.fs.lstat !== "function") return;
  const parts = relativePath.split("/");
  const prefixes: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    prefixes.push(parts.slice(0, index + 1).join("/"));
  }
  const results = await Promise.all(prefixes.map((prefix) => realm.fs.lstat(prefix, { cwd: realm.cwd }, signal)));
  if (results.some((info) => info?.type === "symlink")) {
    throw new WorkspaceHttpError(403, "工作台不允许访问符号链接路径。");
  }
}

export async function creativeTarget(realm: WorkspaceRealm, path: string, kind: "text" | "media" = "text", signal?: AbortSignal): Promise<FsTarget> {
  assertCreativePath(path, kind);
  await assertNoSymlinkSegments(realm, path, signal);
  const creativeRootPath = creativeRootDirectory(path);
  if (creativeRootPath === undefined) throw new WorkspaceHttpError(403, "文件路径不在创作工作台中。");
  // 书名嵌套路径的结构已由 creativeRootDirectory 放行,这里再校验书名目录真实存在
  // (根白名单目录不参与;判定见 isBookDirectory)。
  if (isMultiBookStoryPath(path)) {
    // 多书路径的 root 是 `{书名}/{正文|大纲|...}`;书名前缀取掉末段故事目录,
    // 单书三件套(`{书名}/正文.md`)则整段就是书名前缀。
    const last = creativeRootPath.split("/").at(-1) ?? "";
    const bookPrefix = isStoryDirectory(last) ? creativeRootPath.slice(0, creativeRootPath.lastIndexOf("/")) : creativeRootPath;
    if (!await isBookDirectory(realm, bookPrefix).catch(() => false)) {
      throw new WorkspaceHttpError(403, "文件路径不在创作工作台中。");
    }
  }
  const resolveOpts = signal === undefined ? { cwd: realm.cwd } : { cwd: realm.cwd, signal };
  const [creativeRoot, target] = await Promise.all([
    creativeRootPath === "" ? Promise.resolve(realm.root) : realm.fs.resolve(creativeRootPath, resolveOpts),
    realm.fs.resolve(path, resolveOpts)
  ]);
  if (!realm.fs.contains(realm.root, creativeRoot) || !realm.fs.contains(creativeRoot, target)) {
    throw new WorkspaceHttpError(403, "文件路径离开了 DSH 工作目录。");
  }
  return target;
}

function requireRegularFile(info: FsInfo | undefined): FsInfo {
  if (info === undefined) throw new WorkspaceHttpError(404, "文件不存在。");
  if (info.type !== "file") throw new WorkspaceHttpError(415, "目标不是可编辑的普通文件。");
  return info;
}

/** Read bytes and a matching opaque version, retrying if a writer wins the read window. */
/** 导出供负向契约测试直接断言版本链读取语义。 */
export async function readVersionedFile(fs: FileSystem, target: FsTarget, maxBytes: number, signal?: AbortSignal): Promise<ReadFileResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = requireRegularFile(await fs.stat(target, signal));
    if (before.size !== undefined && before.size > maxBytes) throw new WorkspaceHttpError(413, "文件超过工作台大小限制。");
    const bytes = await fs.readBytes(target, signal, maxBytes);
    const after = requireRegularFile(await fs.stat(target, signal));
    if (before.version !== after.version) continue;
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new WorkspaceHttpError(415, "文件不是有效的 UTF-8 文本。");
    }
    return { content, bytes: bytes.byteLength, version: after.version };
  }
  throw new WorkspaceHttpError(409, "文件正在被修改，请重试。");
}

async function isNovelBookDirectory(realm: WorkspaceRealm, bookTarget: FsTarget, signal?: AbortSignal): Promise<boolean> {
  const entries = await realm.fs.listDir(bookTarget, signal).catch(() => []);
  const dirs = new Set(entries.filter((entry) => entry.type === "directory").map((entry) => entry.name));
  const files = new Set(entries.filter((entry) => entry.type === "file").map((entry) => entry.name));
  if (dirs.has("正文") || dirs.has("追踪") || dirs.has("大纲") || files.has("正文.md")) return true;
  if (files.has("设定.md") && files.has("小节大纲.md")) return true;
  if (dirs.has("设定")) {
    const settingTarget = entries.find((entry) => entry.type === "directory" && entry.name === "设定")?.target;
    if (settingTarget !== undefined) {
      const settingEntries = await realm.fs.listDir(settingTarget, signal).catch(() => []);
      if (settingEntries.some((entry) => entry.type === "file" && entry.name === "题材定位.md")) return true;
    }
  }
  return false;
}

/** 旧签名:只要文件清单(测试与既有调用点)。 */
export async function listFiles(realm: WorkspaceRealm): Promise<WorkspaceFile[]>;
/** 路由用完整结果。 */
export async function listFiles(realm: WorkspaceRealm, signal?: AbortSignal): Promise<{ readonly files: WorkspaceFile[]; readonly truncated: boolean }>;
export async function listFiles(realm: WorkspaceRealm, signal?: AbortSignal): Promise<WorkspaceFile[] | { readonly files: WorkspaceFile[]; readonly truncated: boolean }> {
  if (arguments.length < 2) return (await listWorkspaceFiles(realm, signal)).files;
  return listWorkspaceFiles(realm, signal);
}

async function listWorkspaceFiles(realm: WorkspaceRealm, signal?: AbortSignal): Promise<{ readonly files: WorkspaceFile[]; readonly truncated: boolean }> {
  const files: WorkspaceFile[] = [];
  const seenFiles = new Set<string>();
  const visitedDirs = new Set<string>([realm.root.targetKey]);
  let truncated = false;

  const pushFile = (entry: WorkspaceFile): boolean => {
    if (seenFiles.has(entry.path)) return true;
    if (files.length >= FILE_LIMIT) {
      truncated = true;
      return false;
    }
    seenFiles.add(entry.path);
    files.push(entry);
    return true;
  };

  const walk = async (path: string, directory: FsTarget, depth: number): Promise<void> => {
    if (truncated || depth > MAX_WALK_DEPTH || visitedDirs.has(directory.targetKey)) return;
    visitedDirs.add(directory.targetKey);
    const entries = await realm.fs.listDir(directory, signal);
    for (const entry of entries) {
      if (truncated) return;
      if (entry.name.startsWith(".") || SKIPPED_SCAN_DIRECTORIES.has(entry.name) || !realm.fs.contains(realm.root, entry.target)) continue;
      const childPath = `${path}/${entry.name}`;
      if (entry.type === "directory") {
        if (!skipVideoDirectory(childPath)) await walk(childPath, entry.target, depth + 1);
      } else if (entry.type === "file" && (editableCreativePath(childPath) || MEDIA_TYPES.has(pathExtension(entry.name)))) {
        const info = entry.version === undefined || entry.size === undefined ? await realm.fs.stat(entry.target, signal) : undefined;
        const version = entry.version ?? info?.version;
        const mimeType = MEDIA_TYPES.get(pathExtension(entry.name));
        if (version !== undefined && (!childPath.startsWith(`${VIDEO_DIRECTORY}/`) || visibleVideoPath(childPath))) {
          if (!pushFile({ path: childPath, bytes: entry.size ?? info?.size ?? 0, version, kind: mimeType === undefined ? "text" : "media", mimeType })) {
            return;
          }
        }
      }
    }
  };

  const resolveOpts = signal === undefined ? { cwd: realm.cwd } : { cwd: realm.cwd, signal };
  for (const directory of CREATIVE_DIRECTORIES) {
    if (truncated) break;
    const target = await realm.fs.resolve(directory, resolveOpts);
    if (!realm.fs.contains(realm.root, target)) continue;
    const info = await realm.fs.stat(target, signal);
    if (info?.type === "directory") await walk(directory, target, 1);
  }

  // Discover multi-book novel subdirectories (2nd-level `{书名}/正文/` etc., plus `.active-book` up to depth 4).
  const bookRoots = new Set<string>();
  const creativeDirSet = new Set<string>(CREATIVE_DIRECTORIES);
  const activeBookRaw = await workspaceText(realm, ".active-book", 4_096, signal).catch(() => undefined);
  const activeBookLine = activeBookRaw?.split(/\r?\n/u).map((line) => line.trim()).find((line) => line !== "");
  const activeBook = activeBookLine?.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
  if (activeBook !== undefined && activeBook !== "" && safeRelativePath(activeBook)) {
    const parts = activeBook.split("/");
    if (
      parts.length <= MAX_BOOK_PREFIX_DEPTH
      && !parts.some((segment) => SKIPPED_SCAN_DIRECTORIES.has(segment) || creativeDirSet.has(segment))
    ) {
      bookRoots.add(activeBook);
    }
  }
  const rootEntries = await realm.fs.listDir(realm.root, signal).catch(() => []);
  for (const entry of rootEntries) {
    if (truncated) break;
    if (entry.name.startsWith(".") || SKIPPED_SCAN_DIRECTORIES.has(entry.name) || !realm.fs.contains(realm.root, entry.target)) continue;
    if (entry.type === "file" && isPublishRootFile(entry.name)) {
      const info = entry.version === undefined || entry.size === undefined ? await realm.fs.stat(entry.target, signal) : undefined;
      const version = entry.version ?? info?.version;
      if (version !== undefined) pushFile({ path: entry.name, bytes: entry.size ?? info?.size ?? 0, version, kind: "text" });
    } else if (entry.type === "directory" && !creativeDirSet.has(entry.name)) {
      if (bookRoots.has(entry.name) || await isNovelBookDirectory(realm, entry.target, signal)) {
        bookRoots.add(entry.name);
      }
    }
  }

  for (const book of [...bookRoots].sort((left, right) => left.localeCompare(right, "zh-Hans-CN"))) {
    if (truncated) break;
    const bookTarget = await realm.fs.resolve(book, resolveOpts).catch(() => undefined);
    if (bookTarget === undefined || !realm.fs.contains(realm.root, bookTarget)) continue;
    const bookEntries = await realm.fs.listDir(bookTarget, signal).catch(() => []);
    const storyDirSet = new Set<string>(STORY_DIRECTORIES);
    const shortFileSet = new Set<string>(SHORT_STORY_FILES);
    for (const entry of bookEntries) {
      if (truncated) break;
      if (entry.name.startsWith(".") || SKIPPED_SCAN_DIRECTORIES.has(entry.name) || !realm.fs.contains(bookTarget, entry.target)) continue;
      const childPath = `${book}/${entry.name}`;
      if (entry.type === "directory" && storyDirSet.has(entry.name)) {
        await walk(childPath, entry.target, 2);
      } else if (entry.type === "file" && (shortFileSet.has(entry.name) || isPublishRootFile(entry.name))) {
        const info = entry.version === undefined || entry.size === undefined ? await realm.fs.stat(entry.target, signal) : undefined;
        const version = entry.version ?? info?.version;
        if (version !== undefined) pushFile({ path: childPath, bytes: entry.size ?? info?.size ?? 0, version, kind: "text" });
      }
    }
  }

  for (const path of ROOT_FILES) {
    if (truncated) break;
    const target = await creativeTarget(realm, path, "text", signal).catch(() => undefined);
    if (target === undefined) continue;
    const info = await realm.fs.stat(target, signal);
    if (info?.type === "file") pushFile({ path, bytes: info.size ?? 0, version: info.version, kind: "text" });
  }
  return {
    files: files.sort((left, right) => left.path.localeCompare(right.path, "zh-Hans-CN")),
    truncated
  };
}

async function metadataError(realm: WorkspaceRealm, files: readonly WorkspaceFile[], path: string, maxBytes: number, signal?: AbortSignal): Promise<string | undefined> {
  if (!files.some((file) => file.path === path)) return undefined;
  try {
    const target = await creativeTarget(realm, path, "text", signal);
    JSON.parse((await readVersionedFile(realm.fs, target, maxBytes, signal)).content);
    return undefined;
  } catch (error) {
    return error instanceof SyntaxError ? `${path} 不是有效的 JSON。` : `${path} 暂时无法读取。`;
  }
}

export function gameRoot(path: string): boolean {
  // Reject only what is actually unsafe; fs.resolve + fs.contains remain the real boundary.
  // A stricter slug allowlist silently hid legitimate project names (spaces, ·, leading _, NFD).
  const parts = path.split("/");
  const name = parts[1];
  return parts.length === 2 && parts[0] === GAME_DIRECTORY && name !== undefined
    && name !== "" && name !== "." && name !== ".." && name.length <= 128
    && !name.startsWith(".") && !name.includes("\\");
}

const GAME_QA_CHECK_IDS: readonly GameQaCheckId[] = ["launch", "render", "input", "coreLoop", "outcome", "restart"];

const GAME_QA_CHECK_LABELS: Readonly<Record<GameQaCheckId, string>> = {
  launch: "启动",
  render: "渲染",
  input: "输入",
  coreLoop: "核心循环",
  outcome: "设计结果",
  restart: "重开"
};

export function summarizeGameQa(value: unknown, binding?: GameVerificationBinding, runEvidence?: GameQaRunEvidence): GameQaSummary {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { present: false };
  const record = value as Record<string, unknown>;
  const status = record.status === "PASS" || record.status === "FAIL" ? record.status : undefined;
  if (status === undefined) return { present: false };
  const rawChecks = typeof record.checks === "object" && record.checks !== null && !Array.isArray(record.checks)
    ? record.checks as Record<string, unknown>
    : {};
  const completeRun = typeof record.completeRun === "object" && record.completeRun !== null && !Array.isArray(record.completeRun)
    ? record.completeRun as Record<string, unknown>
    : {};
  const evidencePath = typeof completeRun.evidence === "string" && completeRun.evidence !== "" ? completeRun.evidence : undefined;
  // 服务端 stat 过的三态结果优先;未传(内置示例,无法 stat 包内路径)时按契约只标注路径本身。
  const evidenceNote = runEvidence !== undefined && !runEvidence.exists
    ? `（运行证据缺失：${runEvidence.path} 不存在，结论缺运行记录支撑）`
    : runEvidence !== undefined
      ? `（见运行证据 ${runEvidence.path}）`
      : evidencePath === undefined
        ? "（本次运行未记录 evidence 路径）"
        : `（见运行证据 ${evidencePath}）`;
  // qa 契约(schemas/game-qa/references/qa-contract.md):checks 只是六键状态字符串,
  // 逐项证据不在 checks 里,而是 completeRun.evidence 指向的同次运行观察清单。
  // 摘要沿用该映射:每项证据文本标注状态来源,run 级证据统一指向 evidence 路径,不伪造逐项证据。
  const checks: GameQaCheckSummary[] = GAME_QA_CHECK_IDS.map((id) => {
    const check = rawChecks[id];
    const checkStatus = check === "PASS" || check === "FAIL" ? check : "NOT_RUN";
    return {
      id,
      status: checkStatus,
      evidence: checkStatus === "NOT_RUN"
        ? `${GAME_QA_CHECK_LABELS[id]}尚未验证`
        : `${GAME_QA_CHECK_LABELS[id]}${checkStatus === "PASS" ? "通过" : "未通过"}${evidenceNote}`
    };
  });
  const summary: GameQaSummary = runEvidence === undefined
    ? { present: true, verdict: status, checks }
    : { present: true, verdict: status, checks, runEvidence };
  return binding === undefined ? summary : { ...summary, binding };
}
function normalizedVerification(
  value: unknown,
  binding: GameVerificationBinding,
  verifiedPreviewVersion?: string
): GameVerificationSummary {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { status: "NOT_RUN", checks: {}, limitations: [], binding };
  }
  const record = value as Record<string, unknown>;
  const status = record.status === "PASS" || record.status === "FAIL" ? record.status : "NOT_RUN";
  const rawChecks = typeof record.checks === "object" && record.checks !== null && !Array.isArray(record.checks)
    ? record.checks as Record<string, unknown>
    : {};
  const checks: Record<string, "NOT_RUN" | "FAIL" | "PASS"> = {};
  for (const name of ["launch", "render", "input", "coreLoop", "outcome", "restart"]) {
    const check = rawChecks[name];
    checks[name] = check === "PASS" || check === "FAIL" ? check : "NOT_RUN";
  }
  const completeRun = typeof record.completeRun === "object" && record.completeRun !== null && !Array.isArray(record.completeRun)
    ? record.completeRun as Record<string, unknown>
    : {};
  const limitations = Array.isArray(record.limitations) ? record.limitations.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const item = entry as Record<string, unknown>;
    return typeof item.scope === "string" && typeof item.reason === "string"
      ? [{ scope: item.scope, reason: item.reason }]
      : [];
  }) : [];
  return { status, checks, runId: typeof completeRun.id === "string" ? completeRun.id : undefined, limitations, binding, verifiedPreviewVersion };
}

const GAME_ART_SOURCE_EXTENSIONS = new Set([".js", ".html", ".css", ".json"]);
const GAME_ART_SOURCE_FILE_LIMIT = 256 * 1_024;
const GAME_ART_SOURCE_TOTAL_LIMIT = 2 * 1_024 * 1_024;

/** 观察 key 形如 sessionId+"\0"+root;按项目持久化时用 root 段过滤。 */
function observationRootOf(key: string): string | undefined {
  const separator = key.indexOf("\0");
  return separator < 0 ? undefined : key.slice(separator + 1);
}

/** stat completeRun.evidence 指向的路径得三态;无 evidence 字段时不检查(undefined,文案按契约标注)。 */
async function gameQaRunEvidence(realm: WorkspaceRealm, root: string, verification: unknown): Promise<GameQaRunEvidence | undefined> {
  if (typeof verification !== "object" || verification === null) return undefined;
  const completeRun = (verification as Record<string, unknown>).completeRun;
  const evidence = typeof completeRun === "object" && completeRun !== null && !Array.isArray(completeRun)
    ? (completeRun as Record<string, unknown>).evidence
    : undefined;
  if (typeof evidence !== "string" || evidence === "") return undefined;
  const target = await realm.fs.resolve(`${root}/${evidence}`, { cwd: realm.cwd }).catch(() => undefined);
  if (target === undefined || !realm.fs.contains(realm.root, target)) return { path: evidence, exists: false, kind: "missing" };
  const info = await realm.fs.stat(target).catch(() => undefined);
  if (info?.type === "file") return { path: evidence, exists: true, kind: "file" };
  if (info?.type === "directory") return { path: evidence, exists: true, kind: "directory" };
  return { path: evidence, exists: false, kind: "missing" };
}

/** 采集 ART-* 三方对账输入:登记文本、art/ 与 build/app 文件列表、限量的 build 文本内容。 */
async function collectGameArtDiagnostics(
  realm: WorkspaceRealm,
  root: string,
  files: readonly WorkspaceFile[],
  maxBytes: number
): Promise<readonly GameArtDiagnostic[]> {
  const artDirectionText = await workspaceText(realm, `${root}/design/ART_DIRECTION.md`, maxBytes).catch(() => undefined);
  const artFiles: string[] = [];
  const buildAppFiles: string[] = [];
  const buildAppSources: { path: string; content: string }[] = [];
  let sourceBytes = 0;
  for (const file of files) {
    if (file.path.startsWith(`${root}/art/`)) artFiles.push(file.path.slice(root.length + 1));
    if (!file.path.startsWith(`${root}/build/app/`)) continue;
    buildAppFiles.push(file.path.slice(root.length + 1));
    if (!GAME_ART_SOURCE_EXTENSIONS.has(extname(file.path).toLowerCase()) || file.bytes > GAME_ART_SOURCE_FILE_LIMIT) continue;
    if (sourceBytes + file.bytes > GAME_ART_SOURCE_TOTAL_LIMIT) continue;
    const content = await workspaceText(realm, file.path, GAME_ART_SOURCE_FILE_LIMIT).catch(() => undefined);
    if (content === undefined) continue;
    buildAppSources.push({ path: file.path, content });
    sourceBytes += file.bytes;
  }
  return validateGameArtInventory({ artDirectionText, artFiles, buildAppFiles, buildAppSources });
}

/**
 * QA 新鲜度观察侧车(`<project>/qa/.verification-observations.json`,插件领域数据):
 * 读:不存在 → 空记录;损坏/越界 → corrupt 标记由调用方暴露后按空处理。
 * 写:dsh-fs writeText 原子发布(与 PUT /oh-story/file 同语义),失败向上抛。
 */
async function writeVerificationObservationEntries(
  realm: WorkspaceRealm,
  root: string,
  entries: readonly VerificationObservationRecord[],
  maxBytes: number
): Promise<void> {
  const target = await realm.fs.resolve(`${root}/qa/.verification-observations.json`, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error("观察侧车路径离开了 DSH 工作目录。");
  const body = serializeVerificationObservationFile(entries);
  if (Buffer.byteLength(body, "utf8") > maxBytes) throw new Error("观察侧车内容超过工作台大小限制。");
  await realm.fs.writeText(target, body, undefined, undefined, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
}

const GAME_EXPORT_DIRECTORY = "交付";

function gameExportStamp(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** node 侧递归复制(dsh-fs 无 copy/递归 mkdir;导出目标是冻结快照,绕过版本链直接落盘)。 */
async function copyDirectoryNative(source: string, target: string): Promise<number> {
  await mkdir(target, { recursive: true });
  let count = 0;
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = resolve(source, entry.name);
    const to = resolve(target, entry.name);
    if (entry.isDirectory()) count += await copyDirectoryNative(from, to);
    else if (entry.isFile()) {
      await copyFile(from, to);
      count += 1;
    }
  }
  return count;
}

/** 项目名守卫:拒绝空名、点路径、路径分隔符与控制字符(不用控制字符正则,lint 禁 no-control-regex)。 */
function isIllegalGameExportProject(project: string): boolean {
  return project === "" || project === "." || project === ".."
    || project.includes("/") || project.includes("\\")
    || [...project].some((ch) => ch.charCodeAt(0) < 0x20);
}

/** 游戏构建导出:把可玩 build/app 冻结到 game-adaptations/<project>/交付/<stamp>/,不覆盖已有快照。 */
async function exportGameBuild(realm: WorkspaceRealm, project: string): Promise<{ readonly exportPath: string; readonly fileCount: number }> {
  if (isIllegalGameExportProject(project)) throw new WorkspaceHttpError(400, "项目名非法。");
  const root = `${GAME_DIRECTORY}/${project}`;
  const appTarget = await realm.fs.resolve(`${root}/build/app`, { cwd: realm.cwd }).catch(() => undefined);
  if (appTarget === undefined || !realm.fs.contains(realm.root, appTarget)) throw new WorkspaceHttpError(404, `项目 ${project} 没有可导出的 build/app 构建目录。`);
  const appInfo = await realm.fs.stat(appTarget).catch(() => undefined);
  if (appInfo?.type !== "directory") throw new WorkspaceHttpError(404, `项目 ${project} 没有可导出的 build/app 构建目录。`);
  const indexTarget = await realm.fs.resolve(`${root}/build/app/index.html`, { cwd: realm.cwd }).catch(() => undefined);
  const indexInfo = indexTarget !== undefined ? await realm.fs.stat(indexTarget).catch(() => undefined) : undefined;
  if (indexInfo?.type !== "file") throw new WorkspaceHttpError(409, "build/app 缺少 index.html，不是可玩构建，拒绝导出。");
  const preview = await previewDigest(realm, root);
  if (!preview.ready) throw new WorkspaceHttpError(409, "构建扫描不到 index.html，拒绝导出。");
  const exportRoot = `${root}/${GAME_EXPORT_DIRECTORY}/${gameExportStamp(new Date())}-${preview.version.slice(0, 6)}`;
  const exportTarget = await realm.fs.resolve(exportRoot, { cwd: realm.cwd }).catch(() => undefined);
  if (exportTarget === undefined || !realm.fs.contains(realm.root, exportTarget)) throw new WorkspaceHttpError(403, "导出路径离开了 DSH 工作目录。");
  if (await realm.fs.stat(exportTarget).catch(() => undefined) !== undefined) throw new WorkspaceHttpError(409, `导出目标 ${exportRoot} 已存在，不覆盖；请稍后重试或手动清理。`);
  let localApp: string;
  let localExport: string;
  try {
    localApp = realm.fs.processPath(appTarget);
    localExport = realm.fs.processPath(exportTarget);
  } catch (error) {
    throw new WorkspaceHttpError(500, `当前文件系统不支持本地落盘，无法导出构建:${error instanceof Error ? error.message : String(error)}`);
  }
  const fileCount = await copyDirectoryNative(localApp, localExport);
  return { exportPath: exportRoot, fileCount };
}


async function workspaceText(realm: WorkspaceRealm, path: string, maxBytes: number, signal?: AbortSignal): Promise<string | undefined> {
  const target = await realm.fs.resolve(path, signal === undefined ? { cwd: realm.cwd } : { cwd: realm.cwd, signal });
  if (!realm.fs.contains(realm.root, target) || (await realm.fs.stat(target, signal))?.type !== "file") return undefined;
  return (await readVersionedFile(realm.fs, target, maxBytes, signal)).content;
}

async function previewDigest(realm: WorkspaceRealm, projectRoot: string, signal?: AbortSignal): Promise<{ readonly ready: boolean; readonly version: string }> {
  const appPath = `${projectRoot}/build/app`;
  const app = await realm.fs.resolve(appPath, signal === undefined ? { cwd: realm.cwd } : { cwd: realm.cwd, signal });
  if (!realm.fs.contains(realm.root, app) || (await realm.fs.stat(app, signal))?.type !== "directory") return { ready: false, version: "missing" };
  const entries: string[] = [];
  const visited = new Set<string>();
  let ready = false;
  const visit = async (directory: FsTarget, path: string, depth: number): Promise<void> => {
    if (depth > MAX_WALK_DEPTH || visited.has(directory.targetKey)) return;
    visited.add(directory.targetKey);
    for (const entry of await realm.fs.listDir(directory, signal)) {
      if (entry.name.startsWith(".") || SKIPPED_SCAN_DIRECTORIES.has(entry.name) || !realm.fs.contains(app, entry.target)) continue;
      const childPath = path === "" ? entry.name : `${path}/${entry.name}`;
      if (entry.type === "directory") await visit(entry.target, childPath, depth + 1);
      else if (entry.type === "file") {
        const info = entry.version === undefined ? await realm.fs.stat(entry.target, signal) : undefined;
        const version = entry.version ?? info?.version;
        if (version !== undefined) entries.push(`${childPath}\0${version}`);
        if (childPath === "index.html") ready = true;
      }
      if (entries.length >= 5_000) return;
    }
  };
  await visit(app, "", 0);
  return { ready, version: createHash("sha256").update(entries.sort().join("\n")).digest("hex").slice(0, 16) };
}

/**
 * The game's name from its brief's first heading, e.g. `# PRODUCT_BRIEF — 《雪夜渡》` → `雪夜渡`.
 * The Studio adds its own 书名号 and separators, so neither the file label nor the work's
 * 书名号 belong in the name.
 */
export function gameProjectTitle(content: string | undefined, fallback: string): string {
  const heading = content?.split(/\r?\n/u).find((line) => /^#\s+/u.test(line));
  const title = heading?.replace(/^#\s+/u, "")
    .replace(/^(?:PRODUCT[_ ]BRIEF|产品简报)/iu, "")
    .replace(/^[\s·・:：|—–-]+/u, "")
    .trim()
    .replace(/^《([^《》]+)》$/u, "$1")
    .trim();
  return title || fallback;
}

export async function workspaceGameProjects(
  realm: WorkspaceRealm,
  files: readonly WorkspaceFile[],
  sessionId: string,
  maxBytes: number,
  onPersistenceWarning?: (message: string) => void,
  previewSecret?: Uint8Array,
  requestHost?: string,
  signal?: AbortSignal
): Promise<GameProjectSummary[]> {
  const roots = [...new Set(files.flatMap((file) => {
    const parts = file.path.split("/");
    return parts[0] === GAME_DIRECTORY && parts[1] !== undefined ? [`${GAME_DIRECTORY}/${parts[1]}`] : [];
  }))].filter(gameRoot).sort();
  return Promise.all(roots.map(async (root) => {
    const id = root.slice(`${GAME_DIRECTORY}/`.length);
    const qaPath = `${root}/qa/verification.json`;
    const qaFile = files.find((file) => file.path === qaPath);
    // 侧车观察灌入让 binding 连续性跨进程存活;损坏文件按空记录处理并暴露日志,不阻断列表。
    const observationFile = `${root}/qa/.verification-observations.json`;
    const persisted = parseVerificationObservationFile(
      await workspaceText(realm, observationFile, maxBytes, signal).catch(() => undefined)
    );
    if (persisted.corrupt) onPersistenceWarning?.(`QA 新鲜度观察文件损坏，已按空记录处理：${observationFile}`);
    workspaceVerificationTracker.hydrate(persisted.entries.filter((entry) => observationRootOf(entry.key) === root));
    // Isolate per-project metadata failures: an unreadable brief, a non-UTF-8 or oversized
    // verification file, or a build/app subtree removed mid-rebuild must degrade this one card,
    // never abort the shared workspace listing (which also carries the story and drama trees).
    const [brief, qa, preview] = await Promise.all([
      workspaceText(realm, `${root}/PRODUCT_BRIEF.md`, maxBytes, signal).catch(() => undefined),
      workspaceText(realm, qaPath, maxBytes, signal).catch(() => undefined),
      previewDigest(realm, root, signal).catch(() => ({ ready: false, version: "unavailable" }))
    ]);
    let verification: unknown;
    try { verification = qa === undefined ? undefined : JSON.parse(qa) as unknown; }
    catch { verification = undefined; }
    const [runEvidence, gameArtDiagnostics] = await Promise.all([
      gameQaRunEvidence(realm, root, verification),
      collectGameArtDiagnostics(realm, root, files, maxBytes)
    ]);
    const freshness = workspaceVerificationTracker.observe(`${sessionId}${String.fromCharCode(0)}${root}`, qaFile?.version, preview.version);
    const resolvedVerification = normalizedVerification(verification, freshness.binding, freshness.verifiedPreviewVersion);
    // observe 后按项目写回侧车;失败只警告——新鲜度退化为进程内语义,不挡工作区列表。
    try {
      const entries = workspaceVerificationTracker.snapshot().filter((entry) => observationRootOf(entry.key) === root);
      await writeVerificationObservationEntries(realm, root, entries, maxBytes);
    } catch (error) {
      onPersistenceWarning?.(`QA 新鲜度观察写回失败（binding 退化为进程内）:${error instanceof Error ? error.message : String(error)}`);
    }
    return {
      id,
      root,
      title: gameProjectTitle(brief, id),
      // 客户端 GameProject 契约要求 source(工作台「我的项目」分组靠它过滤)。
      source: "workspace" as const,
      previewReady: preview.ready,
      previewUrl: preview.ready && previewSecret !== undefined
        ? `/oh-story/game-preview/${mintPreviewToken(previewSecret, { sessionId, root, host: requestHost })}/index.html`
        : undefined,
      previewVersion: preview.version,
      verification: resolvedVerification,
      qa: summarizeGameQa(verification, resolvedVerification.binding, runEvidence),
      gameArtDiagnostics
    };
  }));
}

async function workspaceVideoProjects(realm: WorkspaceRealm, files: readonly WorkspaceFile[], maxBytes: number, signal?: AbortSignal): Promise<VideoProjectSummary[]> {
  const roots = [...new Set(files.flatMap((file) => {
    const root = videoProjectRoot(file.path);
    return root === undefined ? [] : [root];
  }))].sort((left, right) => left.localeCompare(right, "zh-Hans-CN"));
  return Promise.all(roots.map(async (root) => {
    const findPath = (name: string): string | undefined => {
      const matches = files.filter((file) => file.path.startsWith(`${root}/`) && file.path.split("/").at(-1) === name);
      return matches.length === 1 ? matches[0]?.path : undefined;
    };
    const readTextFile = async (name: string): Promise<string | undefined> => {
      const path = findPath(name);
      if (path === undefined) return undefined;
      return workspaceText(realm, path, maxBytes, signal).catch(() => undefined);
    };
    const readJson = async (name: string): Promise<unknown> => {
      const content = await readTextFile(name);
      if (content === undefined) return undefined;
      try { return JSON.parse(content) as unknown; }
      catch { return undefined; }
    };
    const [
      project,
      runManifest,
      assembly,
      narration,
      validatedClips,
      visualAudioBoard,
      storyPlan,
      timeline,
      qualityCheck,
      storyboard,
      script,
      brief,
      editPlan
    ] = await Promise.all([
      readJson("project.json"),
      readJson("recap_run_manifest.json"),
      readJson("assembly_manifest.json"),
      readJson("narration.json"),
      readJson("clip_plan_validated.json"),
      readJson("visual_audio_board.json"),
      readJson("recap_story_plan.json"),
      readJson("timeline.json"),
      readJson("check.json"),
      readTextFile("STORYBOARD.md"),
      readTextFile("SCRIPT.md"),
      readTextFile("BRIEF.md"),
      readTextFile("EDIT_PLAN.md")
    ]);
    return summarizeVideoProject(root, files, {
      project,
      runManifest,
      assembly,
      narration,
      validatedClips,
      visualAudioBoard,
      storyPlan,
      timeline,
      qualityCheck,
      storyboard,
      script,
      brief,
      editPlan
    });
  }));
}

export function previewContentType(path: string): string {
  switch (extname(path).toLocaleLowerCase()) {
    case ".html":
    case ".htm": return "text/html; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".js":
    case ".mjs": return "text/javascript; charset=utf-8";
    case ".json": return "application/json; charset=utf-8";
    case ".webmanifest": return "application/manifest+json; charset=utf-8";
    case ".txt": return "text/plain; charset=utf-8";
    case ".xml": return "application/xml; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".webp": return "image/webp";
    case ".gif": return "image/gif";
    case ".ico": return "image/x-icon";
    case ".avif": return "image/avif";
    case ".woff": return "font/woff";
    case ".woff2": return "font/woff2";
    case ".ttf": return "font/ttf";
    case ".otf": return "font/otf";
    case ".wasm": return "application/wasm";
    case ".mp3": return "audio/mpeg";
    case ".ogg": return "audio/ogg";
    case ".wav": return "audio/wav";
    case ".m4a": return "audio/mp4";
    case ".aac": return "audio/aac";
    case ".flac": return "audio/flac";
    case ".mp4": return "video/mp4";
    case ".webm": return "video/webm";
    case ".mov": return "video/quicktime";
    case ".mkv": return "video/x-matroska";
    case ".glb": return "model/gltf-binary";
    case ".gltf": return "model/gltf+json";
    default: return "application/octet-stream";
  }
}

const GAME_PREVIEW_ERROR_BRIDGE = `<script>(function(){if(window.__ohStoryErrorBridge)return;window.__ohStoryErrorBridge=true;var post=function(m,f,l,c){try{if(window.parent&&window.parent!==window){window.parent.postMessage({type:"oh-story:game-preview-error",message:String(m||"Unknown error").slice(0,500),filename:typeof f==="string"?f.slice(0,300):undefined,lineno:typeof l==="number"&&isFinite(l)?l:undefined,colno:typeof c==="number"&&isFinite(c)?c:undefined},"*");}}catch(_){}};window.addEventListener("error",function(e){if(!e)return;var t=e.target;if(t&&t!==window&&(t.src||t.href)){post("Resource failed to load: "+(t.src||t.href),t.src||t.href);return;}post(e.message||(e.error&&e.error.message)||"Script error",e.filename,e.lineno,e.colno);},true);window.addEventListener("unhandledrejection",function(e){var r=e&&e.reason;post(r&&typeof r==="object"&&"message"in r?r.message:String(r||"Unhandled promise rejection"));});})();</script>`;

/**
 * Inject a tiny read-only runtime error bridge immediately after the opening `<head>`
 * tag (falling back to after `<!doctype ...>` or start of HTML) so even synchronous
 * `<head>` module script and stylesheet failures are captured by the parent Game Studio.
 */
export function injectGamePreviewErrorBridge(html: string): string {
  if (html.includes("__ohStoryErrorBridge")) return html;
  const openHead = /<head(?:\s[^>]*)?>/iu.exec(html);
  if (openHead !== null) {
    const at = openHead.index + openHead[0].length;
    return `${html.slice(0, at)}${GAME_PREVIEW_ERROR_BRIDGE}${html.slice(at)}`;
  }
  const doctype = /^<!doctype[^>]*>\s*/iu.exec(html);
  if (doctype !== null) {
    return `${doctype[0]}${GAME_PREVIEW_ERROR_BRIDGE}${html.slice(doctype[0].length)}`;
  }
  return `${GAME_PREVIEW_ERROR_BRIDGE}${html}`;
}

function previewAssetSources(request: IncomingMessage, protocol: "http:" | "https:" = "http:"): string {
  const authority = normalizePreviewAuthority(request.headers.host, protocol);
  if (authority === undefined) return "'none'";
  const prefix = `${authority}/oh-story/game-preview/`;
  return `http://${prefix} https://${prefix}`;
}

/**
 * Emitted for EVERY preview response, not just HTML. previewContentType serves .svg as
 * image/svg+xml — an active document type — so a game that self-navigates its frame to a scripted
 * SVG would otherwise land in a document with no policy at all, while the iframe sandbox flags
 * (which do persist across that navigation) still grant it script execution. The `sandbox`
 * directive makes each response self-confining regardless of the iframe attribute.
 */
export function previewContentSecurityPolicy(assets: string): string {
  return [
    "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-same-origin",
    "default-src 'none'",
    `script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: ${assets}`,
    `style-src 'unsafe-inline' ${assets}`,
    `img-src data: blob: ${assets}`,
    `media-src data: blob: ${assets}`,
    `font-src data: ${assets}`,
    `connect-src ${assets}`,
    `worker-src blob: ${assets}`,
    `manifest-src ${assets}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    // CSP host-sources cannot name an IPv6 literal: Chrome rejects `[::1]` with a console error
    // and ignores it, so listing it never admitted an IPv6 parent anyway.
    "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* https://127.0.0.1:* https://localhost:*"
  ].join("; ");
}

function previewSecurityHeaders(request: IncomingMessage, protocol: "http:" | "https:" = "http:"): Record<string, string> {
  const assets = previewAssetSources(request, protocol);
  return {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "cross-origin",
    "access-control-allow-origin": "*",
    "content-security-policy": previewContentSecurityPolicy(assets)
  };
}

interface ResolvedPreviewAsset {
  readonly realm: WorkspaceRealm;
  readonly target: FsTarget;
  readonly info: FsInfo;
  readonly path: string;
  readonly mimeType: string;
}

interface ParsedPreviewTarget {
  readonly verified: PreviewTokenPayload;
  readonly path: string;
}

function parsePreviewTarget(pathname: string, previewSecret: Uint8Array): ParsedPreviewTarget {
  let segments: string[];
  try {
    segments = pathname.split("/").slice(3).map((segment) => decodeURIComponent(segment));
  } catch {
    throw new WorkspaceHttpError(400, "游戏预览地址无效。");
  }
  const signedToken = segments.shift();
  const path = segments.join("/") || "index.html";
  if (signedToken === undefined || signedToken === "" || !safeRelativePath(path)) {
    throw new WorkspaceHttpError(400, "游戏预览地址无效。");
  }
  const verified = verifyPreviewToken(signedToken, previewSecret);
  return { verified, path };
}

async function resolvePreviewAsset(
  context: Context,
  parsed: ParsedPreviewTarget,
  signal: AbortSignal
): Promise<ResolvedPreviewAsset> {
  const { verified, path } = parsed;
  const realm = await workspaceRealmForSession(context, verified.sessionId, signal);
  const root = verified.root;
  const fullRelative = `${root}/build/app/${path}`;
  await assertNoSymlinkSegments(realm, fullRelative, signal);
  const resolveOpts = { cwd: realm.cwd, signal };
  const [appRoot, target] = await Promise.all([
    realm.fs.resolve(`${root}/build/app`, resolveOpts),
    realm.fs.resolve(fullRelative, resolveOpts)
  ]);
  if (!realm.fs.contains(realm.root, appRoot) || !realm.fs.contains(appRoot, target)) {
    throw new WorkspaceHttpError(403, "预览资源离开了游戏目录。");
  }
  const info = requireRegularFile(await realm.fs.stat(target, signal));
  const mimeType = previewContentType(path);
  return { realm, target, info, path, mimeType };
}

async function sendPreviewAsset(
  request: IncomingMessage,
  response: ServerResponse,
  asset: ResolvedPreviewAsset,
  signal: AbortSignal,
  protocol: "http:" | "https:" = "http:"
): Promise<void> {
  const security = previewSecurityHeaders(request, protocol);
  if (asset.mimeType.startsWith("audio/") || asset.mimeType.startsWith("video/")) {
    const fetchResponse = await workspaceMediaResponse(
      request.method ?? "GET",
      typeof request.headers.range === "string" ? request.headers.range : undefined,
      asset.realm,
      asset.target,
      asset.info,
      asset.mimeType,
      signal,
      security,
      PREVIEW_FILE_LIMIT
    );
    await writeFetchResponseToNode(request, response, fetchResponse, signal);
    return;
  }
  if (asset.info.size !== undefined && asset.info.size > PREVIEW_FILE_LIMIT) {
    throw new WorkspaceHttpError(413, "预览资源过大。");
  }
  if (request.method === "HEAD" && !asset.mimeType.startsWith("text/html") && asset.info.size !== undefined) {
    response.writeHead(200, {
      "content-type": asset.mimeType,
      "content-length": asset.info.size,
      ...security
    });
    response.end();
    return;
  }
  const rawBytes = await asset.realm.fs.readBytes(asset.target, signal, PREVIEW_FILE_LIMIT);
  let body: Uint8Array = rawBytes;
  if (asset.mimeType.startsWith("text/html")) {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
      body = Buffer.from(injectGamePreviewErrorBridge(decoded), "utf8");
    } catch {
      body = rawBytes;
    }
  }
  response.writeHead(200, {
    "content-type": asset.mimeType,
    "content-length": body.byteLength,
    ...security
  });
  response.end(request.method === "HEAD" ? undefined : body);
}

export function mapFsError(error: unknown): WorkspaceHttpError | undefined {
  if (!(error instanceof FsError)) return undefined;
  switch (error.code) {
    case "FS_NOT_FOUND": return new WorkspaceHttpError(404, "文件不存在。");
    case "FS_TOO_LARGE": return new WorkspaceHttpError(413, "文件超过工作台大小限制。");
    case "FS_NOT_TEXT":
    case "FS_NOT_REGULAR_FILE": return new WorkspaceHttpError(415, "目标不是可编辑的文本文件。");
    case "FS_PERMISSION_DENIED":
    case "FS_SANDBOX_DENIED": return new WorkspaceHttpError(403, "当前 DSH 权限不允许修改该文件。");
    case "FS_STALE_VERSION":
    case "FS_NOT_OBSERVED": return new WorkspaceHttpError(412, "文件已在磁盘上更新。请处理冲突后再保存。");
    case "FS_ABORTED": return new WorkspaceHttpError(409, "文件操作已取消。");
    default: return new WorkspaceHttpError(500, "DSH 文件系统操作失败。");
  }
}

function errorToFetchResponse(context: Context, error: unknown): Response {
  const mapped = error instanceof WorkspaceHttpError ? error : mapFsError(error);
  if (mapped === undefined) context.logger("oh-story").error("workspace route failed", error);
  return jsonResponse(mapped?.status ?? 500, { error: mapped?.message ?? "Oh Story workspace operation failed." });
}

async function handleStylesheetFetch(request: Request): Promise<Response> {
  const asset = await loadWorkbenchStylesheet();
  if (asset.bytes.byteLength === 0) {
    return new Response("/* workbench stylesheet unavailable */\n", {
      status: 503,
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      }
    });
  }
  const url = new URL(request.url);
  const versionMatched = url.searchParams.get("v") === asset.version;
  const cacheControl = versionMatched ? "private, max-age=31536000, immutable" : "no-cache";
  const baseHeaders: Record<string, string> = {
    "content-type": "text/css; charset=utf-8",
    "cache-control": cacheControl,
    etag: asset.etag,
    "x-content-type-options": "nosniff"
  };
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch !== null && ifNoneMatch.split(",").map((item) => item.trim()).includes(asset.etag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }
  return new Response(request.method === "HEAD" ? null : new Uint8Array(asset.bytes), {
    status: 200,
    headers: {
      ...baseHeaders,
      "content-length": String(asset.bytes.byteLength)
    }
  });
}

async function handleApiFetch(
  context: Context,
  routeName: string,
  request: Request,
  options: WorkspaceRouteOptions,
  previewSecret: Uint8Array
): Promise<Response> {
  const signal = request.signal;
  const url = new URL(request.url);
  try {
    if (routeName === "workbench.css" && (request.method === "GET" || request.method === "HEAD")) {
      return await handleStylesheetFetch(request);
    }
    if (routeName === "config" && request.method === "GET") {
      return jsonResponse(200, { welcomeGuide: options.welcomeGuide?.() ?? true });
    }
    if (routeName === "workspace" && request.method === "GET") {
      const realm = await workspaceRealm(context, url, signal);
      const { files, truncated } = await listFiles(realm, signal);
      const trackingPaths = files
        .map((file) => file.path)
        .filter((path) => path === "追踪/_tracking-state.json" || path.endsWith("/追踪/_tracking-state.json"));
      const requestHost = request.headers.get("host") ?? undefined;
      // 前端无法 stat 磁盘:书名目录名单随 payload 下发,供 creativeRelativePath 做两段判定。
      const bookDirectories = await discoverBookDirectories(realm).catch(() => [] as string[]);
      const [trackingErrors, dramaError, games, videos, shortDramaText] = await Promise.all([
        Promise.all(trackingPaths.map((path) => metadataError(realm, files, path, options.maxBytes, signal))),
        metadataError(realm, files, "short-drama.json", options.maxBytes, signal),
        workspaceGameProjects(realm, files, realm.sessionId ?? "", options.maxBytes,
          (message) => context.logger("oh-story").warn(message), previewSecret, requestHost, signal),
        workspaceVideoProjects(realm, files, options.maxBytes, signal),
        workspaceText(realm, "short-drama.json", options.maxBytes, signal).catch(() => undefined)
      ]);
      const metadataErrors = [...trackingErrors, dramaError].filter((value): value is string => value !== undefined);
      let shortDrama: Record<string, unknown> | null = null;
      if (shortDramaText !== undefined && shortDramaText.trim() !== "") {
        try {
          const parsed = JSON.parse(shortDramaText) as unknown;
          if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) shortDrama = parsed as Record<string, unknown>;
        } catch { shortDrama = null; }
      }
      const payload: WorkspacePayload = {
        cwd: realm.cwd,
        files,
        truncated,
        games,
        videos,
        metadataErrors,
        welcomeGuide: options.welcomeGuide?.() ?? true,
        bookDirectories,
        shortDrama,
        mode: "dsh-session"
      };
      return jsonResponse(200, payload);
    }
    if (routeName === "video-preflight" && request.method === "GET") {
      return jsonResponse(200, await videoPreflight());
    }
    // 可选 sessionId:能解析出工作区 realm 时读该工作区根 `.comfyui/config.json`,
    // comfyui 块走 env > workspace-file > default 合并链;无 sessionId、
    // 会话不可用或读文件失败时回退 env-only(向后兼容,响应形状不变)。
    if (routeName === "drama-preflight" && request.method === "GET") {
      const rawSessionId = url.searchParams.get("sessionId");
      let file: WorkspaceComfyuiConfig = {};
      if (rawSessionId !== null && rawSessionId !== "") {
        try {
          const realm = await workspaceRealmForSession(context, rawSessionId, signal);
          file = await readRealmComfyuiConfig(realm, options.maxBytes);
        } catch {
          file = {};
        }
      }
      return jsonResponse(200, await dramaPreflight(file));
    }
    // 工作区级 ComfyUI 配置:GET 返回生效值 + 每键来源(凭据类永不进入响应);
    // POST 严格校验后原子写工作区根 `.comfyui/config.json`,成功返回 GET 同构响应。
    if (routeName === "comfyui-config" && request.method === "GET") {
      const realm = await workspaceRealm(context, url, signal);
      const file = await readRealmComfyuiConfig(realm, options.maxBytes);
      return jsonResponse(200, comfyuiConfigResponse(process.env, file));
    }
    if (routeName === "comfyui-config" && request.method === "POST") {
      const realm = await workspaceRealm(context, url, signal);
      const body = await fetchJsonBody(request, options.maxBytes);
      let validated: WorkspaceComfyuiConfig;
      try {
        validated = validateWorkspaceComfyuiConfigBody(body);
      } catch (error) {
        throw new WorkspaceHttpError(400, error instanceof Error ? error.message : "ComfyUI 配置非法。");
      }
      const saved = await writeRealmComfyuiConfig(realm, validated, options.maxBytes);
      const savedBody = `${JSON.stringify(saved)}
`;
      // `.comfyui/config.json` 不在 listFiles 白名单内,写事件只做审计通知:version 固定标记,
      // 不参与编辑器 readVersionedFile 的版本链(该文件走专属 GET/POST,不走 /oh-story/file)。
      notifyWorkspaceWrite({
        realm,
        path: COMFYUI_CONFIG_RELATIVE_PATH,
        content: savedBody,
        bytes: Buffer.byteLength(savedBody),
        version: "comfyui-config"
      });
      return jsonResponse(200, comfyuiConfigResponse(process.env, saved));
    }
    // 游戏构建导出:把可玩 build/app 冻结为项目内交付快照(对齐短剧"交付/"惯例),
    // 不覆盖已有快照;成功返回导出目录与文件数,供工作台"导出"按钮展示。
    if (routeName === "game-export" && request.method === "POST") {
      const realm = await workspaceRealm(context, url, signal);
      const body = await fetchJsonBody(request, options.maxBytes);
      const result = await exportGameBuild(realm, typeof body.project === "string" ? body.project : "");
      return jsonResponse(200, result);
    }
    if (routeName === "file" && request.method === "GET") {
      const realm = await workspaceRealm(context, url, signal);
      const path = url.searchParams.get("path");
      if (path === null) throw new WorkspaceHttpError(400, "缺少文件路径。");
      const file = await readVersionedFile(realm.fs, await creativeTarget(realm, path, "text", signal), options.maxBytes, signal);
      return jsonResponse(200, { path, ...file });
    }
    if (routeName === "media" && (request.method === "GET" || request.method === "HEAD")) {
      const realm = await workspaceRealm(context, url, signal);
      const path = url.searchParams.get("path");
      if (path === null) throw new WorkspaceHttpError(400, "缺少媒体文件路径。");
      const target = await creativeTarget(realm, path, "media", signal);
      const info = requireRegularFile(await realm.fs.stat(target, signal));
      return await workspaceMediaResponse(
        request.method,
        request.headers.get("range") ?? undefined,
        realm,
        target,
        info,
        mediaMimeTypeForPath(path)!,
        signal
      );
    }
    if (routeName === "file" && (request.method === "PUT" || request.method === "POST")) {
      const realm = await workspaceRealm(context, url, signal);
      const path = url.searchParams.get("path");
      if (path === null) throw new WorkspaceHttpError(400, "缺少文件路径。");
      const input = await fetchJsonBody(request, options.maxBytes * 6 + 1_024);
      if (typeof input.content !== "string") throw new WorkspaceHttpError(400, "content 必须是字符串。");
      if (typeof input.baseVersion !== "string" || input.baseVersion === "") throw new WorkspaceHttpError(400, "baseVersion 必须是有效版本。");
      if (Buffer.byteLength(input.content) > options.maxBytes) throw new WorkspaceHttpError(413, "文件超过工作台大小限制。");
      const outcome = await realm.fs.writeText(
        await creativeTarget(realm, path, "text", signal),
        input.content,
        { kind: "replaceIfVersion", version: input.baseVersion as FsVersion },
        signal,
        realm.sandboxPolicy.resolve({ session: realm.agent.session })
      );
      return jsonResponse(200, { path, content: outcome.after, bytes: Buffer.byteLength(outcome.after), version: outcome.version });
    }
    return jsonResponse(404, { error: "Oh Story route not found." });
  } catch (error) {
    return errorToFetchResponse(context, error);
  }
}

async function handleGamePreview(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse,
  options: WorkspaceRouteOptions,
  previewSecret: Uint8Array
): Promise<void> {
  const abortController = new AbortController();
  response.once("close", () => { if (!response.writableEnded) abortController.abort(); });
  const { signal } = abortController;
  try {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (!url.pathname.startsWith("/oh-story/game-preview/")) {
      send(response, 404, { error: "Oh Story route not found." });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      send(response, 405, { error: "Method not allowed." });
      return;
    }
    const parsed = parsePreviewTarget(url.pathname, previewSecret);
    const webServer = context.get("webServer") as { readonly host?: string; readonly protocol?: "http:" | "https:" } | undefined;
    const protocol = webServer?.protocol ?? "http:";
    const trusted = parsed.verified.host !== undefined
      ? isBoundPreviewAssetRequest(request, parsed.verified.host, protocol)
      : isTrustedPreviewAssetRequest(request, options.trustedHosts ?? [], webServer?.host, protocol);
    if (!trusted) {
      throw new WorkspaceHttpError(403, "请求来源不受信任。");
    }
    const asset = await resolvePreviewAsset(context, parsed, signal);
    await sendPreviewAsset(request, response, asset, signal, protocol);
  } catch (error) {
    if (response.writableEnded || response.destroyed) return;
    const mapped = error instanceof WorkspaceHttpError ? error : mapFsError(error);
    if (mapped === undefined) context.logger("oh-story").error("game preview route failed", error);
    send(response, mapped?.status ?? 500, { error: mapped?.message ?? "Oh Story workspace operation failed." });
  }
}

function buildConnectionFetchRoutes(
  context: Context,
  options: WorkspaceRouteOptions,
  previewSecret: Uint8Array
): readonly ConnectionFetchRouteSpec[] {
  return [
    {
      path: "/api/oh-story/config",
      methods: ["GET"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "config", request, options, previewSecret)
    },
    {
      path: "/api/oh-story/workspace",
      methods: ["GET"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "workspace", request, options, previewSecret)
    },
    {
      path: "/api/oh-story/file",
      // DSH 的 ConnectionFetchMethod 只声明 GET|HEAD|POST,但桥接按 methods 集合原样分派;
      // 编辑器 CAS 保存用 PUT(客户端 workbench-file-sync),这里显式扩到 PUT 并在报告里标注。
      methods: ["GET", "POST", "PUT"] as unknown as readonly ("GET" | "HEAD" | "POST")[],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "file", request, options, previewSecret)
    },
    {
      path: "/api/oh-story/media",
      methods: ["GET", "HEAD"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "media", request, options, previewSecret)
    },
    {
      path: "/api/oh-story/drama-preflight",
      methods: ["GET"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "drama-preflight", request, options, previewSecret)
    },
    {
      path: "/api/oh-story/comfyui-config",
      methods: ["GET", "POST"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "comfyui-config", request, options, previewSecret)
    },
    {
      path: "/api/oh-story/game-export",
      methods: ["POST"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "game-export", request, options, previewSecret)
    },
    {
      path: "/api/oh-story/video-preflight",
      methods: ["GET"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "video-preflight", request, options, previewSecret)
    },
    {
      path: WORKBENCH_CSS_API_PATH,
      methods: ["GET", "HEAD"],
      requestBody: "buffered",
      fetch: (request) => handleApiFetch(context, "workbench.css", request, options, previewSecret)
    }
  ];
}

/**
 * Mount the Oh Story editor API:
 * - All non-game JSON/media/CSS endpoints register on DSH `connection.fetch.register`
 *   under `/api/oh-story/*` (inheriting DSH's connection auth, remote login, reverse proxies,
 *   Electron IPC, and `client-connection.trustedHosts` natively).
 * - `/oh-story/game-preview/<token>/<path>` stays on `webServer.register` because
 *   opaque-origin sandboxed game iframes cannot send auth cookies and instead carry a
 *   short-lived Host-bound HMAC token.
 */
export function registerWorkspaceRoute(context: Context, options: WorkspaceRouteOptions): void {
  const previewSecret = options.previewTokenSecret ?? createPreviewTokenSecret();
  const fetchRoutes = buildConnectionFetchRoutes(context, options, previewSecret);

  // Pre-warm the static CSS hash so `webserver/index-inject` emits a versioned `<link>` immediately.
  void loadWorkbenchStylesheet().catch(() => undefined);

  const registerFetchRoutesOn = (conn: ConnectionFetchService): (() => Promise<void>) | undefined => {
    const fetchService = conn.fetch;
    if (fetchService === undefined || typeof fetchService.register !== "function") return undefined;
    const disposers = fetchRoutes.map((route) => fetchService.register(route));
    return async () => {
      await Promise.all(disposers.map((dispose) => Promise.resolve(dispose()).catch(() => undefined)));
    };
  };

  if (typeof (context as { inject?: unknown }).inject === "function") {
    void context.inject(["connection"] as never, (connCtx: Context) => {
      const conn = connCtx.get("connection") as ConnectionFetchService | undefined;
      if (conn?.fetch?.register === undefined) return;
      connCtx.effect(() => registerFetchRoutesOn(conn) ?? (() => {}), "oh-story: DSH connection.fetch API");
    });
  }

  if (typeof (context as { on?: unknown }).on === "function") {
    context.on("webserver/index-inject", (table) => {
      const baseHref = "api/oh-story/workbench.css";
      const href = cachedWorkbenchStylesheet !== undefined
        ? `${baseHref}?v=${cachedWorkbenchStylesheet.version}`
        : baseHref;
      table.push({
        kind: "html",
        placement: "head",
        html: `<link id="oh-story-workbench-css" rel="stylesheet" href="${href}">`
      });
    });
    // DSH 0.2.3+ rejects `Sec-Fetch-Site: cross-site` in `webserver/authorize` before named
    // routes run, even when `auth: "anonymous"`. Sandboxed game previews intentionally load on
    // the loopback alias origin (127.0.0.1 ↔ localhost) to isolate `localStorage` from DSH and
    // enforce their own Host-bound HMAC capability token + Origin fence in `handleGamePreview`.
    (context.on as (
      event: string,
      listener: (request: IncomingMessage, response: ServerResponse, next: () => Promise<void>) => Promise<void>
    ) => void)("webserver/request", async (request, response, next) => {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      if (!pathname.startsWith("/oh-story/game-preview/")) {
        await next();
        return;
      }
      await handleGamePreview(context, request, response, options, previewSecret);
    });
  }

  context.effect(() => {
    const disposeWeb = context.webServer.register({
      kind: "prefix",
      path: "/oh-story/game-preview",
      auth: "anonymous",
      handler: (request, response) => handleGamePreview(context, request, response, options, previewSecret)
    } as Parameters<typeof context.webServer.register>[0]);
    // 扩展缝前缀:/api/oh-story/<feature> 是客户端 endpoint() 的最终 URL,
    // /oh-story/<feature> 保留给旧链接;二者都重写回 `/oh-story/...` 再交给 extension。
    // connection 不在插件 inject 列表里:直接 get 可能抛(未激活),取不到就走 fallback 信任名单。
    const directConn = (() => {
      try { return context.get("connection") as ConnectionFetchService | undefined; }
      catch { return undefined; }
    })();
    const disposeExtensions = [
      context.webServer.register({
        kind: "prefix",
        path: "/oh-story",
        handler: (request, response) => handleExtensionRequest(context, directConn, request, response, options)
      }),
      ...workspaceExtensionPrefixes().map((prefix) => context.webServer.register({
        kind: "prefix",
        path: `/api/oh-story/${prefix}`,
        handler: (request, response) => handleExtensionRequest(context, directConn, request, response, options, prefix)
      }))
    ];
    const disposeConn = directConn !== undefined ? registerFetchRoutesOn(directConn) : undefined;
    return async () => {
      disposeWeb();
      for (const dispose of disposeExtensions) dispose();
      await disposeConn?.();
      resetPreflightCaches();
    };
  }, "oh-story: DSH-session workspace API");
}
