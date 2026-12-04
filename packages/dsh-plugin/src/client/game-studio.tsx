/**
 * 游戏 Studio 组件层(由 src/client/index.tsx 389-731 行逐字迁移;上游 #104 改版创作画布后交织合并:
 * 保留 fork 的 质检/GameExportButton/浮窗/GameDesign(美术·音频·ART 诊断),吸收上游的
 * 创作画布 tab、新建想法空态、试玩版本保持与设备预览)。
 * 状态类型与 json 工具由 ./workbench-state.js 提供;本文件不得 import ./index.js(成环)。
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WorkbenchMode } from "./file-activity.js";
import { WorkbenchModeTabs } from "./workbench-mode-tabs.js";
import { GameCanvas } from "./game-canvas.js";
import { gameCreativeDocuments } from "./game-canvas-model.js";
import type { GameDocumentEditor } from "./game-documents.js";
import { EMPTY_GAME_CANVAS, type GameCanvasState } from "./game-workspace-types.js";
import { isGameArtImage } from "./game-art.js";
import { GameQa } from "./game-qa.js";
import { MarkdownPreview } from "./markdown-preview.js";
import { appendRuntimeError, formatRuntimeErrorsPrompt, gamePreviewStatus, normalizeRuntimeError, previewUrls } from "./game-preview-state.js";
import { WorkbenchSettingsButton } from "./workbench-settings-panel.js";
import { endpoint, handleTabKey } from "./workbench-ui.js";
import { json } from "./workbench-state.js";
import type {
  FilePayload,
  GameProject,
  WorkbenchMemory,
  WorkspaceFile,
  WorkspacePayload
} from "./workbench-state.js";

/**
 * An iframe fires `load`, not `error`, when a navigation commits an HTTP error response, so the
 * frame's own events cannot tell a working preview from the route's JSON error body. Probe the
 * same build out of band (on the page's own origin, see previewUrls) and report a non-OK or
 * non-HTML answer as a real failure.
 */
export function PreviewProbe({ href, onResult }: { readonly href: string; readonly onResult: (href: string, result: "ok" | "failed") => void }) {
  // Hold the callback in a ref so an inline arrow from the caller cannot re-trigger the probe.
  const resultRef = useRef(onResult);
  useEffect(() => { resultRef.current = onResult; }, [onResult]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(href, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const type = response.headers.get("content-type") ?? "";
        resultRef.current(href, response.ok && type.includes("text/html") ? "ok" : "failed");
      })
      .catch(() => { if (!controller.signal.aborted) resultRef.current(href, "failed"); });
    return () => { controller.abort(); };
  }, [href]);
  return null;
}

export function GamePreview({ project, building, onDiscuss, onFixRuntimeError }: {
  readonly project: GameProject;
  readonly building: boolean;
  readonly onDiscuss: () => void;
  readonly onFixRuntimeError: (prompt: string) => void;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const fullscreenButtonRef = useRef<HTMLButtonElement>(null);
  const restoreFullscreenFocus = useRef(false);
  const [focused, setFocused] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [runtimeErrors, setRuntimeErrors] = useState<readonly string[]>([]);
  const [errorsExpanded, setErrorsExpanded] = useState(false);
  const [probe, setProbe] = useState<{ readonly href: string; readonly result: "ok" | "failed" }>();
  const [revision, setRevision] = useState(0);
  // 保留最后一个可玩的构建:新构建待确认时画面不闪空(上游 #104)。
  const lastPlayable = useRef<GameProject>(project);
  if (project.previewReady) lastPlayable.current = project;
  const [acceptedVersion, setLoadedVersion] = useState<string | undefined>(project.previewReady ? project.previewVersion : undefined);
  const [acceptedPreviewUrl, setAcceptedPreviewUrl] = useState<string | undefined>(project.previewReady ? project.previewUrl : undefined);
  const loadedVersion = acceptedVersion ?? project.previewVersion;
  useEffect(() => {
    if (project.previewReady && acceptedVersion === undefined) {
      setLoadedVersion(project.previewVersion);
      setAcceptedPreviewUrl(project.previewUrl);
    }
  }, [acceptedVersion, project.previewReady, project.previewUrl, project.previewVersion]);
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenNotice, setFullscreenNotice] = useState<string>();
  useEffect(() => {
    const document = shellRef.current?.ownerDocument;
    if (document === undefined) return;
    const sync = (): void => {
      const active = shellRef.current !== null && document.fullscreenElement === shellRef.current;
      setIsFullscreen(active);
      if (document.fullscreenElement !== null || !restoreFullscreenFocus.current) return;
      restoreFullscreenFocus.current = false;
      fullscreenButtonRef.current?.focus();
    };
    document.addEventListener("fullscreenchange", sync);
    return () => { document.removeEventListener("fullscreenchange", sync); };
  }, []);
  // 试玩页把运行期错误用 postMessage 回填工作台,交给 Chat 修复(上游 #107)。
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (iframeRef.current === null || event.source !== iframeRef.current.contentWindow) return;
      const data = event.data as { readonly type?: unknown } | null | undefined;
      if (typeof data !== "object" || data === null || data.type !== "oh-story:game-preview-error") return;
      const normalized = normalizeRuntimeError(data);
      if (normalized !== null) setRuntimeErrors((current) => appendRuntimeError(current, normalized, 10));
    };
    globalThis.addEventListener("message", onMessage);
    return () => { globalThis.removeEventListener("message", onMessage); };
  }, []);
  const playable = lastPlayable.current;
  const effectivePreviewUrl = acceptedPreviewUrl ?? playable.previewUrl;
  if (!playable.previewReady || effectivePreviewUrl === undefined) return <div className="oh-game-preview-empty">
    <span aria-hidden>◫</span>
    <strong>还没有可试玩版本</strong>
    <p>故事已经有了轮廓。可以继续完善创作设定，也可以先做一小段能玩的体验。</p>
    <button type="button" onClick={onDiscuss}>和 AI 做一段试玩</button>
    <div className="oh-game-prompt-example"><span>描述示例</span><q>把《{project.title}》改编成网页互动游戏，目标玩家是……，核心玩法是……，希望整体风格……</q></div>
  </div>;
  const previewBase = typeof globalThis.document === "object"
    && typeof globalThis.document.baseURI === "string"
    && /^https?:\/\//iu.test(globalThis.document.baseURI)
    ? globalThis.document.baseURI
    : globalThis.location.origin;
  const previewPath = effectivePreviewUrl.startsWith("/") ? effectivePreviewUrl.slice(1) : effectivePreviewUrl;
  const preview = previewUrls(previewPath, loadedVersion, revision, previewBase);
  const pending = project.previewReady && project.previewVersion !== loadedVersion;
  const latestRuntimeError = runtimeErrors.at(-1) ?? null;
  /** Accept the newer build the creator just chose. */
  const reload = (): void => {
    setLoaded(false);
    setLoadError(false);
    setRuntimeErrors([]);
    setErrorsExpanded(false);
    setLoadedVersion(project.previewVersion);
    setAcceptedPreviewUrl(project.previewUrl);
    setRevision((value) => value + 1);
  };
  /** Re-run the build the creator already accepted; never silently adopt a newer one. */
  const refresh = (): void => {
    setLoaded(false);
    setLoadError(false);
    setRuntimeErrors([]);
    setErrorsExpanded(false);
    if (project.previewUrl !== undefined && !pending) setAcceptedPreviewUrl(project.previewUrl);
    setRevision((value) => value + 1);
  };
  const status = gamePreviewStatus({
    frameLoaded: loaded,
    frameError: loadError,
    // 早先 URL 的探测结果描述的是画面已经不再显示的构建。
    probe: probe?.href === preview.probeHref ? probe.result : "pending",
    building,
    pending,
    isolated: preview.isolated,
    runtimeError: latestRuntimeError
  });
  const runtimeState = status.label;
  const fullscreen = (): void => {
    const shell = shellRef.current;
    if (shell === null) return;
    const doc = shell.ownerDocument;
    if (doc.fullscreenElement === shell) {
      void doc.exitFullscreen().catch(() => { setFullscreenNotice("暂时无法退出全屏，请按 Esc 键退出。"); });
      return;
    }
    setFullscreenNotice(undefined);
    restoreFullscreenFocus.current = true;
    void shell.requestFullscreen().catch(() => {
      restoreFullscreenFocus.current = false;
      setFullscreenNotice("当前环境暂不支持全屏试玩。");
    });
  };
  return <div ref={shellRef} className="oh-game-preview-shell" data-state={status.tone} data-device={device} data-update={pending && !building ? "pending" : undefined} data-runtime-error={latestRuntimeError !== null || undefined}>
    {fullscreenNotice !== undefined && <div className="oh-story-production-notice" role="status"><span>{fullscreenNotice}</span><button type="button" aria-label="关闭提示" onClick={() => { setFullscreenNotice(undefined); }}>×</button></div>}
    {pending && !building && <div className="oh-game-new-version" role="status"><div><strong>新的试玩版本已准备好</strong><span>可以先玩完这里，再选择载入更新。</span></div><button type="button" onClick={reload}>载入新版本</button></div>}
    {latestRuntimeError !== null && <div className="oh-game-runtime-error" role="alert">
      <div className="oh-game-runtime-error-copy">
        <strong>运行期错误{runtimeErrors.length > 1 ? `（${String(runtimeErrors.length)} 条）` : ""}</strong>
        <span title={latestRuntimeError}>{latestRuntimeError}</span>
        {runtimeErrors.length > 1 && errorsExpanded && <ol className="oh-game-runtime-error-list">
          {runtimeErrors.map((item) => <li key={item}>{item}</li>)}
        </ol>}
      </div>
      <div className="oh-game-runtime-error-actions">
        {runtimeErrors.length > 1 && <button type="button" aria-expanded={errorsExpanded} onClick={() => { setErrorsExpanded((current) => !current); }}>
          {errorsExpanded ? "收起" : `查看全部 (${String(runtimeErrors.length)})`}
        </button>}
        <button type="button" onClick={() => { onFixRuntimeError(formatRuntimeErrorsPrompt(project.title, runtimeErrors)); }}>
          {runtimeErrors.length > 1 ? "全部带去 Chat 修复" : "带报错去 Chat 修复"}
        </button>
        <button type="button" aria-label="忽略运行期错误" onClick={() => { setRuntimeErrors([]); setErrorsExpanded(false); }}>×</button>
      </div>
    </div>}
    <div className="oh-game-preview-status">
      <span className="oh-game-runtime-state" role="status" aria-live="polite" title={runtimeState}><i aria-hidden /><em>{runtimeState}</em></span>
      {/* 放在状态栏而不是盖在画面上:游戏自己的角落控件要保持可点。 */}
      <span className="oh-game-focus-hint" data-focused={focused || undefined}>{focused ? "键鼠已激活" : "点击画面激活键鼠"}</span>
      <div>
        <button type="button" className="oh-game-device" title="桌面端预览" aria-label="桌面预览" aria-pressed={device === "desktop"} onClick={() => { setDevice("desktop"); }}><svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><rect x="2" y="3" width="16" height="11" rx="1" /><path d="M10 14v3M6 17h8" /></svg></button>
        <button type="button" className="oh-game-device" title="手机端预览 (9:19.5)" aria-label="手机预览" aria-pressed={device === "phone"} onClick={() => { setDevice("phone"); }}><svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><rect x="6" y="2" width="8" height="16" rx="1" /><path d="M9 15h2" /></svg></button>
        <button className="oh-game-reload" type="button" disabled={pending || building || !project.previewReady} title={pending ? "请通过载入新版本更新试玩" : "重新载入当前游戏版本"} onClick={refresh} aria-label="重新载入游戏"><span aria-hidden>↻</span><b>刷新</b></button>
        <button type="button" className="oh-game-discuss" title="把试玩体验带去 Chat 讨论调整方向" onClick={() => { onFixRuntimeError(`我刚试玩了《${project.title}》，想一起聊聊当前手感、节奏和接下来想调整的地方。`); }}>讨论试玩</button>
        <button ref={fullscreenButtonRef} type="button" aria-pressed={isFullscreen} onClick={fullscreen}>{isFullscreen ? "退出全屏" : "全屏试玩"}</button>
      </div>
    </div>
    <PreviewProbe href={preview.probeHref} onResult={(href, result) => { setProbe({ href, result }); }} />
    <div className="oh-game-iframe-stage">
      <iframe
        ref={iframeRef}
        key={`${project.id}:${loadedVersion}:${String(revision)}`}
        src={preview.href}
        title={`《${project.title}》可试玩预览`}
        sandbox={preview.isolated
          ? "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
          : "allow-scripts allow-forms allow-modals allow-downloads"}
        allow="autoplay; fullscreen; gamepad"
        allowFullScreen
        referrerPolicy="no-referrer"
        onLoad={() => { setLoaded(true); }}
        onError={() => { setLoaded(false); setLoadError(true); }}
        onFocus={() => { setFocused(true); }}
        onBlur={() => { setFocused(false); }}
      />
      {status.tone === "error" && latestRuntimeError === null && <div className="oh-game-error-overlay" role="alert">
        <strong>预览暂时无法载入</strong>
        <p>{status.label}</p>
        <div>
          <button type="button" onClick={refresh}>重试载入</button>
          <button type="button" onClick={() => { onFixRuntimeError(`《${project.title}》的网页试玩预览无法载入（${status.label}），请帮我检查构建产物并修复。`); }}>去 Chat 排查</button>
        </div>
      </div>}
    </div>
  </div>;
}

/**
 * 游戏音频分组规则:当前项目 audio/ 下递归,仅 .wav/.mp3/.flac。
 * ComfyUI 音乐工作流产物经 oh_story_comfyui 落在 game-adaptations/<项目>/audio/。
 * 纯函数,便于 tests/game-audio.test.ts 直接覆盖。
 */
export function isGameAudio(path: string, root: string): boolean {
  if (!/\.(?:wav|mp3|flac)$/iu.test(path)) return false;
  return path.startsWith(`${root}/audio/`);
}

export function GameDesign({
  project,
  files,
  selected,
  sessionId,
  onSelect
}: {
  readonly project: GameProject;
  readonly files: readonly WorkspaceFile[];
  readonly selected: string | undefined;
  readonly sessionId: string;
  readonly onSelect: (path: string) => void;
}) {
  const documents = useMemo(() => files.filter((file) => file.path.startsWith(`${project.root}/`) && (
    /\.(?:md|txt|json|jsonl|html|css|[cm]?js|tsx?|jsx)$/iu.test(file.path)
  )), [files, project.root]);
  const artworks = useMemo(() => files.filter((file) => isGameArtImage(file.path, project.root)), [files, project.root]);
  const audios = useMemo(() => files.filter((file) => isGameAudio(file.path, project.root)), [files, project.root]);
  const preferred = selected !== undefined && (documents.some((file) => file.path === selected) || artworks.some((file) => file.path === selected) || audios.some((file) => file.path === selected))
    ? selected
    : documents.find((file) => file.path === `${project.root}/PRODUCT_BRIEF.md`)?.path ?? documents[0]?.path ?? artworks[0]?.path ?? audios[0]?.path;
  const [path, setPath] = useState(preferred);
  const [content, setContent] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => { setPath(preferred); }, [preferred, project.id]);
  const artwork = path === undefined ? undefined : artworks.find((file) => file.path === path);
  const audio = artwork === undefined && path !== undefined ? audios.find((file) => file.path === path) : undefined;
  useEffect(() => {
    if (path === undefined || artwork !== undefined || audio !== undefined || project.source === "example") { setContent(undefined); return; }
    const controller = new AbortController();
    setContent(undefined);
    setError(undefined);
    void fetch(endpoint("file", sessionId, path), { signal: controller.signal })
      .then((response) => json<FilePayload>(response))
      .then((file) => { setContent(file.content); })
      .catch((reason: unknown) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { controller.abort(); };
  }, [artwork, audio, path, project.source, sessionId]);
  if (project.source === "example") return <div className="oh-game-design-empty">
    <strong>内置完整示例</strong>
    <p>《金瓶梅 · 风月总账》的完整可玩构建与 QA 校验结果随插件打包，可直接在左侧试玩。上游的产品简报、分析、概念、设计与源小说不随包分发，可在 novel-to-game 仓库查看完整创作过程。</p>
    <code>novel-to-game/examples/jin-ping-mei</code>
  </div>;
  if ((documents.length === 0 && artworks.length === 0 && audios.length === 0) || path === undefined) return <div className="oh-game-design-empty">当前项目还没有可检查的设计或源文件。</div>;
  const markdown = path.toLocaleLowerCase().endsWith(".md");
  const diagnostics = project.gameArtDiagnostics ?? [];
  return <div className="oh-game-design">
    {diagnostics.length > 0 && <details className="oh-game-art-diagnostics" data-level={diagnostics.some((item) => item.level === "error") ? "error" : "warning"}>
      <summary>美术接入诊断（三方对账）: {diagnostics.length} 项</summary>
      <ul>{diagnostics.map((item, index) => <li data-level={item.level} key={`${item.code}:${String(index)}`}>{item.level === "error" ? "⛔" : "⚠"} {item.message}</li>)}</ul>
    </details>}
    <p className="oh-game-cost-note" role="note">美术 / 音频均由 ComfyUI 本地生成 · 免费（需本地已部署 ComfyUI）</p>
    <label>项目文件<select value={path} onChange={(event) => {
      setPath(event.target.value);
      onSelect(event.target.value);
    }}>{documents.map((file) => <option value={file.path} key={file.path}>{file.path.slice(project.root.length + 1)}</option>)}{artworks.length > 0 && <optgroup label="美术">{artworks.map((file) => <option value={file.path} key={file.path}>{file.path.slice(project.root.length + 1)}</option>)}</optgroup>}{audios.length > 0 && <optgroup label="音频">{audios.map((file) => <option value={file.path} key={file.path}>{file.path.slice(project.root.length + 1)}</option>)}</optgroup>}</select></label>
    {artwork !== undefined ? <div className="oh-story-media-document"><img src={endpoint("media", sessionId, artwork.path)} alt={artwork.path} loading="lazy" /></div>
      : audio !== undefined ? <div className="oh-story-media-document"><audio className="oh-game-audio" src={endpoint("media", sessionId, audio.path)} controls preload="metadata" /></div>
      : error !== undefined ? <div className="oh-story-error">{error}</div>
      : content === undefined ? <div className="oh-game-design-empty">正在载入文件…</div>
        : markdown ? <MarkdownPreview content={content} label={path} />
          : <pre className="oh-game-source" aria-label={`${path} 源码`}>{content}</pre>}
  </div>;
}

/**
 * Float mirrors never clone the live Studio (iframe/player state would fork).
 * The Studio stays mounted in place; the float is a status card with a
 * dock-back action. Docking restores the original rendering.
 */
export function FloatMirror({ title, hint }: { readonly title: string; readonly hint: string }) {
  return <div className="oh-game-design-empty">
    <span aria-hidden>⧉</span>
    <strong>{title}</strong>
    <p>{hint}</p>
  </div>;
}

/**
 * 构建导出:把可玩 build/app 冻结为项目内交付快照(POST /oh-story/game-export)。
 * 仅 workspace 项目的 previewReady 态可用;错误显式展示,不吞。
 */
export function GameExportButton({ sessionId, project }: {
  readonly sessionId: string;
  readonly project: GameProject;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ readonly ok: true; readonly exportPath: string; readonly fileCount: number } | { readonly ok: false; readonly message: string } | undefined>();
  if (project.source !== "workspace" || !project.previewReady) return null;
  const projectName = project.root.slice("game-adaptations/".length);
  const run = (): void => {
    if (busy) return;
    setBusy(true);
    setOutcome(undefined);
    void fetch(endpoint("game-export", sessionId), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: projectName })
    }).then(async (response) => {
      const payload = await response.json().catch(() => undefined) as { readonly exportPath?: string; readonly fileCount?: number; readonly error?: string } | undefined;
      if (!response.ok || payload === undefined) {
        throw new Error(payload?.error ?? `HTTP ${String(response.status)}`);
      }
      setOutcome({ ok: true, exportPath: payload.exportPath ?? "", fileCount: payload.fileCount ?? 0 });
    }).catch((reason: unknown) => {
      setOutcome({ ok: false, message: reason instanceof Error ? reason.message : String(reason) });
    }).finally(() => { setBusy(false); });
  };
  return <span className="oh-game-export">
    <button type="button" disabled={busy} onClick={run}>{busy ? "导出中…" : "导出交付快照"}</button>
    {outcome?.ok === true && <span role="status">已导出到 {outcome.exportPath}（{String(outcome.fileCount)} 个文件）</span>}
    {outcome?.ok === false && <span className="oh-story-error" role="alert">导出失败:{outcome.message}</span>}
  </span>;
}

export function GameStudio({
  sessionId,
  workspace,
  building,
  selected,
  gameTab,
  gameProjectId,
  hidden,
  onGameTab,
  onGameProject,
  paneId,
  labelledBy,
  onWorkbench,
  workbenchModes,
  onWorkbenchSettings,
  onCollapse,
  onRefresh,
  workspaceError,
  onSelect,
  floatActive,
  onFloatToggle,
  editor,
  canvasByProject,
  onCanvasChange,
  chatOpen,
  onChatOpen,
  onContinueInChat
}: {
  readonly sessionId: string;
  readonly workspace: WorkspacePayload;
  readonly building: boolean;
  readonly selected: string | undefined;
  readonly gameTab: WorkbenchMemory["gameTab"];
  readonly gameProjectId: string | undefined;
  readonly hidden: boolean;
  readonly onGameTab: (tab: WorkbenchMemory["gameTab"]) => void;
  readonly onGameProject: (id: string) => void;
  readonly paneId: string;
  readonly labelledBy: string;
  readonly onWorkbench: (mode: WorkbenchMode) => void;
  readonly workbenchModes?: readonly WorkbenchMode[] | undefined;
  readonly onWorkbenchSettings?: (() => void) | undefined;
  readonly onCollapse: () => void;
  readonly onRefresh?: (() => void) | undefined;
  readonly workspaceError?: string | undefined;
  readonly onSelect: (path: string) => void;
  /** The studio floats in a FreeWindow; the toolbar button docks it back. */
  readonly floatActive: boolean;
  readonly onFloatToggle: () => void;
  readonly editor: GameDocumentEditor;
  readonly canvasByProject: Readonly<Record<string, GameCanvasState>>;
  readonly onCanvasChange: (projectId: string, value: GameCanvasState) => void;
  readonly chatOpen: boolean;
  readonly onChatOpen: (open: boolean) => void;
  readonly onContinueInChat: (prompt: string) => void;
}) {
  // 空字符串表示创作者显式选择「新建游戏想法」:不落任何已有项目(上游 #104)。
  const project = gameProjectId === "" ? undefined : workspace.games.find((value) => value.id === gameProjectId) ?? workspace.games[0];
  const studioRef = useRef<HTMLElement>(null);
  const tabsId = useId();
  useLayoutEffect(() => {
    const studio = studioRef.current;
    if (studio === null) return;
    // 低于该宽度,工作台切换 tab 在 制作/对话 开关旁放不下(上游 #104 把阈值 300 收到 340)。
    const measure = () => { studio.toggleAttribute("data-oh-game-narrow", studio.clientWidth <= 340); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(studio);
    return () => { observer.disconnect(); };
  }, []);
  useEffect(() => {
    if (project !== undefined && project.id !== gameProjectId) onGameProject(project.id);
  }, [gameProjectId, onGameProject, project]);
  const documents = Object.fromEntries(Object.entries(editor.buffers).filter(([, value]) => value.missing !== true).map(([path, value]) => [path, value.content]));
  const canvasDocumentsReady = project === undefined || gameCreativeDocuments(project, workspace.files).every(({ path }) => editor.buffers[path] !== undefined || editor.errors[path] !== undefined);
  const selectTab = (tab: WorkbenchMemory["gameTab"]) => {
    onGameTab(tab);
    // 创作画布占满工作台:进入画布时收起原生 Chat(上游 #104)。
    if (tab === "canvas") onChatOpen(false);
  };
  const tabs = ["preview", "canvas", "design", "qa"] as const;
  const tabLabels: Readonly<Record<(typeof tabs)[number], string>> = { preview: "试玩", canvas: "创作画布", design: project?.source === "example" ? "说明" : "项目文件", qa: "质检" };
  return <main ref={studioRef} id={paneId} className="oh-game-studio" data-oh-floated={floatActive || undefined} role="tabpanel" aria-labelledby={labelledBy} hidden={hidden}>
    <header className="oh-game-toolbar">
      <div className="oh-workbench-cluster">
        <WorkbenchModeTabs className="oh-game-mode-tabs" current="game" modes={workbenchModes} onSelect={onWorkbench} />{onWorkbenchSettings !== undefined && <WorkbenchSettingsButton onClick={onWorkbenchSettings} />}
        <button className="oh-workbench-collapse" type="button" title="收起创作工作台" aria-label="收起创作工作台" onClick={onCollapse}>×</button>
        <button className="oh-workbench-float" type="button" title={floatActive ? "放回工作台" : "拖出为浮窗"} aria-label={floatActive ? "将游戏放回工作台" : "将游戏拖出为浮窗"} aria-pressed={floatActive} onClick={onFloatToggle}>⧉</button>
      </div>
      <label className="oh-game-project" title="切换项目将重新载入试玩"><span>游戏项目</span><select aria-label="游戏项目；切换将重新载入试玩" value={project?.id ?? ""} onChange={(event) => { onGameProject(event.target.value); }}>
        <option value="">新建游戏想法</option>
        {workspace.games.some((item) => item.source === "workspace") && <optgroup label="我的项目">{workspace.games.filter((item) => item.source === "workspace").map((item) => <option value={item.id} key={item.id}>{`我的项目 · ${item.title}`}</option>)}</optgroup>}
        {workspace.games.some((item) => item.source === "example") && <optgroup label="内置示例">{workspace.games.filter((item) => item.source === "example").map((item) => <option value={item.id} key={item.id}>{`内置示例 · ${item.title}`}</option>)}</optgroup>}
      </select></label>
      <div className="oh-game-tabs" role="tablist" aria-label="游戏工作台">
        {tabs.map((tab) => <button
          key={tab}
          type="button"
          role="tab"
          tabIndex={gameTab === tab ? 0 : -1}
          aria-selected={gameTab === tab}
          id={`${tabsId}-${tab}-tab`}
          aria-controls={`${tabsId}-${tab}-panel`}
          onKeyDown={(event) => { handleTabKey(event, tabs, gameTab, selectTab); }}
          onClick={() => { selectTab(tab); }}
        >{tabLabels[tab]}</button>)}
      </div>
      {project !== undefined && <GameExportButton sessionId={sessionId} project={project} />}
      <div className="oh-game-toolbar-actions">{onRefresh !== undefined && <button type="button" aria-label="刷新游戏项目" title="刷新游戏项目" onClick={onRefresh}>↻</button>}<button type="button" className="oh-game-chat-toggle" aria-label={chatOpen ? "收起原生 Chat" : "展开原生 Chat"} aria-expanded={chatOpen} onClick={() => { onChatOpen(!chatOpen); }}>Chat</button></div>
    </header>
    {workspaceError !== undefined && workspaceError !== "" && <div className="oh-story-error oh-game-workspace-error" role="alert"><span>{workspaceError}</span>{onRefresh !== undefined && <button type="button" onClick={onRefresh}>重试</button>}</div>}
    {workspace.truncated === true && <div className="oh-story-warning oh-story-truncated-banner" role="status">工作区文件数已达上限，部分文件未列出；请清理临时目录或刷新。</div>}
    {project === undefined ? <div className="oh-game-create-empty"><span aria-hidden>◫</span><small>一个故事，可以有很多种玩法</small><h2>把你的故事，变成能玩的世界。</h2><p>带来一部小说、一个人物，或者一个刚冒出来的念头。<br />先聊聊你希望玩家经历什么。</p><div><button type="button" onClick={() => { onContinueInChat("我想做一段可以选择结局的故事，先聊聊玩家会经历什么。"); }}>一段可以选择的故事</button><button type="button" onClick={() => { onContinueInChat("我想围绕小说里的人物做一款轻策略游戏，先和我讨论核心玩法。"); }}>围绕人物的轻策略</button><button type="button" onClick={() => { onContinueInChat("我想把小说里的地点做成可以探索的世界，先讨论可玩的体验。"); }}>可以探索的世界</button></div><button type="button" className="oh-game-primary" onClick={() => { onContinueInChat("我有一个游戏想法，想先聊聊故事和玩家的体验。"); }}>和 AI 讨论游戏想法</button></div>
      : <div className="oh-game-panels">
        <div className="oh-game-panel oh-game-play-panel" role="tabpanel" id={`${tabsId}-preview-panel`} aria-labelledby={`${tabsId}-preview-tab`} hidden={gameTab !== "preview"}>
          <GamePreview key={project.id} project={project} building={building} onDiscuss={() => { onContinueInChat(`先把「${project.title}」做成一小段可以玩的体验，请先和我核对故事、玩法和范围。`); }} onFixRuntimeError={onContinueInChat} />
        </div>
        <div className="oh-game-panel" role="tabpanel" id={`${tabsId}-canvas-panel`} aria-labelledby={`${tabsId}-canvas-tab`} hidden={gameTab !== "canvas"}>{canvasDocumentsReady ? <GameCanvas key={project.id} project={project} files={workspace.files} documents={documents} state={canvasByProject[project.id] ?? EMPTY_GAME_CANVAS} onChange={(value) => { onCanvasChange(project.id, value); }} onOpenDocument={(path) => { editor.onSelect(path); onGameTab("design"); editor.onMode("preview"); }} onContinueInChat={(title, path) => { onContinueInChat(`我想继续讨论「${title}」。${path === undefined ? "" : `文稿：${path}`} 请先和我讨论玩家体验，不直接开始制作。`); }} onPlay={() => { onGameTab("preview"); }} /> : <div className="oh-game-design-empty" role="status">正在整理创作画布…</div>}</div>
        <div className="oh-game-panel" role="tabpanel" id={`${tabsId}-design-panel`} aria-labelledby={`${tabsId}-design-tab`} hidden={gameTab !== "design"}>
          <GameDesign project={project} files={workspace.files} selected={selected} sessionId={sessionId} onSelect={onSelect} />
        </div>
        <div className="oh-game-panel" role="tabpanel" id={`${tabsId}-qa-panel`} aria-labelledby={`${tabsId}-qa-tab`} hidden={gameTab !== "qa"}>
          <GameQa qa={project.qa ?? { present: false }} projectTitle={project.title} />
        </div>
      </div>}
  </main>;
}
