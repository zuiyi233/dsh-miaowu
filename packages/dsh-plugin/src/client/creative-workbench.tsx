// 创作工作台主组件。2026-11-12 从 1566 行单文件按自包含单元拆分(行为不变纯重构):
// 文件树/查看器宿主 → workbench-file-tree、短剧生产派生与意图 → workbench-drama-production、
// 布局恢复 → workbench-layout-state、导航与编辑器位置 → workbench-navigation、
// 缓冲区同步与保存 → workbench-file-sync、game/video Studio 段 → workbench-studio-sections、
// 分栏叶子 → workbench-split-leaves、功能抽屉 → workbench-feature-drawer。
// 各模块均为原样迁移(签名、注释、逻辑逐字保持);对外导出(FileTreeNodes/FileViewerHost/
// CreativeWorkbench)保持不变。
import type { PartialAssistant, RunningToolCall } from "@deepseek-ai/dsh-client-ui-conversation/client";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  creativeRelativePath,
  fileMutations,
  initialWorkbenchMode,
  preferredWorkbenchFile,
  workbenchWithWork,
  workbenchModeForPath,
  type UndispatchedCall,
  type WorkbenchMode
} from "./file-activity.js";
import { episodeDirectoryForPath, type DramaDocumentTarget } from "./drama-production.js";
import { DramaProductionView } from "./drama-production-view.js";
import type { ProductionQueueEntry } from "./production-runtime.js";
import type { SettledProductionIntent } from "./production-intents.js";
import { productionCanvasNodes } from "./production-canvas-model.js";
import { gameCreativeDocuments } from "./game-canvas-model.js";
import { videoCreativeDocuments } from "./video-workspace-model.js";
import type { GameDocumentEditor } from "./game-documents.js";
import { WorkbenchModeTabs } from "./workbench-mode-tabs.js";
import { WorkbenchSettingsButton, WorkbenchSettingsPanel } from "./workbench-settings-panel.js";
import { resolveVisibleWorkbench, workbenchModesStore } from "./workbench-modes-store.js";
import {
  readWorkbenchPreference,
  workbenchPreferenceStorage,
  writeWorkbenchPreference,
  type WorkbenchPreference
} from "./workbench-presence.js";
import { endpoint, handleTabKey, readFeatureEnabled } from "./workbench-ui.js";
import { EmptyStateOnboarding } from "./empty-state-onboarding.js";
import { OnceWorkbenchStylesheet } from "./workbench-stylesheet.js";
import { getFileViewersSnapshot, matchFileViewer, subscribeFileViewers, workbenchFeatures } from "./features/registry.js";
import { SplitPaneView } from "./layout/split-pane.js";
import { FreeWindow } from "./layout/free-window.js";
import { EDITOR_LEAF_ID, TREE_LEAF_ID, setFraction } from "./layout/split-tree.js";
import {
  DRAMA_PRODUCTION_FLOAT_ID,
  json,
  type WorkbenchMemory,
  type WorkspacePayload,
  type FilePayload,
  type FileBuffer
} from "./workbench-state.js";
import type { WorkbenchSlotProps } from "./workbench-bridge.js";
import { useDramaProductionState, useProductionIntentApplication } from "./workbench-drama-production.js";
import { useWorkbenchLayout } from "./workbench-layout-state.js";
import { useWorkbenchNavigation } from "./workbench-navigation.js";
import { useWorkbenchFileSync, useWorkbenchSavePath } from "./workbench-file-sync.js";
import { WorkbenchStudioSections } from "./workbench-studio-sections.js";
import { WorkbenchEditorLeaf, WorkbenchTreeLeaf } from "./workbench-split-leaves.js";
import { WorkbenchFeatureDrawer } from "./workbench-feature-drawer.js";

export { FileTreeNodes, FileViewerHost } from "./workbench-file-tree.js";

export function CreativeWorkbench({
  sessionId,
  runningCalls,
  partial,
  undispatched,
  settledMutation,
  settledMutationTurn,
  liveTurn,
  sessionRunning,
  productionQueue,
  productionIntents,
  sendProductionPrompt,
  focusProductionChat,
  cancelProduction,
  removeQueuedProduction,
  workspace,
  workbenchModes,
  error,
  workspaceLoading,
  reload,
  open,
  creativeProject,
  useStore,
  actions
}: {
  readonly sessionId: string;
  readonly runningCalls: readonly RunningToolCall[];
  readonly partial: PartialAssistant | null;
  readonly undispatched: readonly UndispatchedCall[];
  readonly settledMutation: string | undefined;
  /** Turn of {@link settledMutation}; only a write from a Turn this mount saw open is followed. */
  readonly settledMutationTurn: number | undefined;
  /** The Session's last Turn while it is open. */
  readonly liveTurn: number | undefined;
  readonly sessionRunning: boolean;
  readonly productionQueue: readonly ProductionQueueEntry[];
  readonly productionIntents: readonly SettledProductionIntent[];
  readonly workspace: WorkspacePayload | undefined;
  readonly workbenchModes: readonly WorkbenchMode[];
  readonly error: string | undefined;
  readonly workspaceLoading: boolean;
  readonly reload: () => void;
  readonly open: boolean;
  readonly creativeProject: boolean;
} & Pick<WorkbenchSlotProps, "useStore" | "actions" | "sendProductionPrompt" | "focusProductionChat" | "cancelProduction" | "removeQueuedProduction">) {
  const activities = useMemo(
    () => fileMutations(runningCalls, partial, undispatched),
    [partial, runningCalls, undispatched]
  );
  const normalizedActivities = useMemo(() => activities.flatMap((activity) => {
    const path = creativeRelativePath(activity.path, workspace?.cwd, workspace?.bookDirectories);
    return path === undefined ? [] : [{ activity, path }];
  }), [activities, workspace?.cwd, workspace?.bookDirectories]);
  const primaryActivity = normalizedActivities.at(-1);
  const activityPaths = useMemo(() => new Set(normalizedActivities.map((value) => value.path)), [normalizedActivities]);
  const latestActivityPaths = useRef(activityPaths);
  latestActivityPaths.current = activityPaths;
  const settledPath = settledMutation === undefined
    ? undefined
    : creativeRelativePath(settledMutation.slice(settledMutation.indexOf("\0") + 1), workspace?.cwd, workspace?.bookDirectories);
  const activity = primaryActivity?.activity;
  const activityPath = primaryActivity?.path;
  const workbench = useStore((memory) => memory.workbench);
  const setWorkbench = actions.setWorkbench;
  const gameTab = useStore((memory) => memory.gameTab);
  const gameChatOpen = useStore((memory) => memory.gameChatOpen);
  const gameCanvasByProject = useStore((memory) => memory.gameCanvas);
  const setGameTab = actions.setGameTab;
  const gameProjectId = useStore((memory) => memory.gameProjectId);
  const setGameProjectId = actions.setGameProjectId;
  const gamePane = useStore((memory) => memory.gamePane);
  const setGamePane = actions.setGamePane;
  const videoTab = useStore((memory) => memory.videoTab);
  const setVideoTab = actions.setVideoTab;
  const videoProjectId = useStore((memory) => memory.videoProjectId);
  const setVideoProjectId = actions.setVideoProjectId;
  const videoChatOpen = useStore((memory) => memory.videoChatOpen);
  const videoPane = useStore((memory) => memory.videoPane);
  const setVideoPane = actions.setVideoPane;
  const videoCanvasByProject = useStore((memory) => memory.videoCanvas);
  const dramaPane = useStore((memory) => memory.dramaPane);
  const dramaFilesOpen = useStore((memory) => memory.dramaFilesOpen);
  const dramaChatOpen = useStore((memory) => memory.dramaChatOpen);
  const dramaEpisode = useStore((memory) => memory.dramaEpisode);
  const storyFilesOpen = useStore((memory) => memory.storyFilesOpen);
  const storySidebarCollapsed = useStore((memory) => memory.storySidebarCollapsed);
  const dramaCanvasActive = workbench === "drama" && dramaPane === "canvas";
  const selected = useStore((memory) => memory.selected);
  const setSelected = actions.setSelected;
  const buffers = useStore((memory) => memory.buffers);
  const dirtyPaths = useMemo(
    () => new Set(Object.entries(buffers).filter(([, value]) => value.source === "human" && value.content !== value.saved).map(([path]) => path)),
    [buffers]
  );
  const missingPaths = useMemo(
    () => new Set(Object.entries(buffers).filter(([, value]) => value.missing === true).map(([path]) => path)),
    [buffers]
  );
  const setBuffers = actions.setBuffers;
  const buffersRef = useRef<Record<string, FileBuffer>>({});
  const expanded = useStore((memory) => memory.expanded);
  const setExpanded = actions.setExpanded;
  const [manualChatContext, setManualChatContext] = useState<string>();
  const [contextCopyStatus, setContextCopyStatus] = useState<string>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [gameLoadAttempt, setGameLoadAttempt] = useState(0);
  const [gameReadErrors, setGameReadErrors] = useState<Readonly<Record<string, string>>>({});
  const activeGame = gameProjectId === "" ? undefined : workspace?.games.find((project) => project.id === gameProjectId) ?? workspace?.games[0];
  const gameDocuments = useMemo(() => activeGame === undefined ? [] : gameCreativeDocuments(activeGame, workspace?.files ?? []), [activeGame, workspace?.files]);
  const activeVideo = workspace?.videos.find((project) => project.id === videoProjectId) ?? workspace?.videos[0];
  const videoDocuments = useMemo(() => activeVideo === undefined ? [] : videoCreativeDocuments(activeVideo), [activeVideo]);
  const creativeDocuments = workbench === "video" ? videoDocuments : gameDocuments;
  useEffect(() => {
    if (workbench !== "video" && (workbench !== "game" || activeGame === undefined)) return;
    const missing = creativeDocuments.filter(({ path }) => {
      const current = buffersRef.current[path];
      const file = workspace?.files.find((item) => item.path === path);
      return !activityPaths.has(path) && (current === undefined || current.source === "agent" || (current.version !== file?.version && current.content === current.saved));
    });
    if (missing.length === 0) return;
    const controller = new AbortController();
    void Promise.all(missing.map(async ({ path }) => {
      try {
        const file = await json<FilePayload>(await fetch(endpoint("file", sessionId, path), { signal: controller.signal }));
        if (controller.signal.aborted) return;
        setBuffers((current) => {
          const existing = current[path];
          if (existing?.source === "human" && existing.content !== existing.saved) return current;
          if (latestActivityPaths.current.has(path)) return current;
          return { ...current, [path]: { content: file.content, saved: file.content, source: "disk", version: file.version } };
        });
        setGameReadErrors((current) => { const next = { ...current }; delete next[path]; return next; });
      } catch (reason) {
        if (!controller.signal.aborted) setGameReadErrors((current) => ({ ...current, [path]: reason instanceof Error ? reason.message : String(reason) }));
      }
    }));
    return () => { controller.abort(); };
  }, [activeGame?.id, activeVideo?.id, activityPaths, creativeDocuments, gameLoadAttempt, sessionId, setBuffers, workbench, workspace?.files]);
  const productionSection = useStore((memory) => memory.productionSection);
  const setProductionSection = actions.setProductionSection;
  const featurePane = useStore((memory) => memory.featurePane);
  const setFeaturePane = actions.setFeaturePane;
  const setFloat = actions.setFloat;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const followWorkbenchTabFocus = useRef(false);
  useLayoutEffect(() => {
    if (!followWorkbenchTabFocus.current) return;
    followWorkbenchTabFocus.current = false;
    // Drama moves the same navigation into its workspace toolbar. Keep keyboard
    // focus on the newly mounted selected tab, not its detached predecessor.
    const tabs = surfaceRef.current?.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="创作工作台"] [role="tab"][aria-selected="true"]');
    Array.from(tabs ?? []).find((tab) => tab.getClientRects().length > 0)?.focus();
  }, [workbench]);
  const setWorkbenchPreference = actions.setWorkbenchPreference;
  const applyWorkbenchPreference = useCallback((preference: WorkbenchPreference): void => {
    setWorkbenchPreference(preference);
    // 没有创作产物时唯一的入口是内置示例,那是一次性访问:记住它会让创作者在这个工作区里
    // 第一个真实项目的布局由示例决定。工作区已经记住的选择仍然由创作者自己改。
    const storage = workbenchPreferenceStorage();
    if (creativeProject || readWorkbenchPreference(storage, workspace?.cwd) !== undefined) {
      writeWorkbenchPreference(storage, workspace?.cwd, preference);
    }
  }, [creativeProject, setWorkbenchPreference, workspace?.cwd]);
  const exampleGameId = workspace?.games.find((game) => game.source === "example")?.id;
  const playExample = exampleGameId === undefined ? undefined : (): void => {
    setGameProjectId(exampleGameId);
    setGameTab("preview");
    setWorkbench("game");
    applyWorkbenchPreference("open");
  };
  const compactTabsId = useId();
  const compactStudioId = `${compactTabsId}-studio-panel`;
  const compactVideoStudioId = `${compactTabsId}-video-studio-panel`;
  const compactChatId = `${compactTabsId}-chat-panel`;
  const navRef = useRef<HTMLElement>(null);
  const buffer = selected === undefined ? undefined : buffers[selected];
  const selectedFile = workspace?.files.find((file) => file.path === selected);
  const selectedMedia = selectedFile?.kind === "media";
  const conflict = buffer?.conflict;
  const selectedLower = selected?.toLocaleLowerCase();
  const markdown = selectedLower?.endsWith(".md") === true;
  const jsonl = selectedLower?.endsWith(".jsonl") === true;
  const structured = jsonl || selectedLower?.endsWith(".json") === true;
  const previewable = markdown || jsonl;
  // 会话先落在「小说」;每个工作区只做一次,移动到真正有作品的标签。空白工作区先不定下,
  // Agent 写出第一份作品时仍会自动切换;创作者显式切换(点页签、开文件、生产意图)后即视为已定。
  const initialWorkbenchFor = useRef<string | undefined>(undefined);
  const {
    dramaEpisodes,
    episodeDirectory,
    productionAvailable,
    editorModes,
    episodeDocumentPaths,
    episodeLoadAttempt,
    setEpisodeLoadAttempt,
    episodeLoadFailure,
    setEpisodeLoadFailure,
    episodeDocuments,
    episodeProduction,
    reviewDocument,
    productionLibrary,
    productionVersions,
    productionSelectedId,
    productionJobs,
    productionSelections,
    productionReferences,
    productionSequence,
    productionCanvas,
    productionViewport,
    setProductionSelectedId,
    setProductionJobs,
    setProductionSelections,
    setProductionReferences,
    setProductionSequence,
    setProductionCanvas,
    setProductionViewport
  } = useDramaProductionState({ useStore, actions, workbench, selected, dramaEpisode, buffers, workspace, sessionId });
  // File-viewer registry (D1): the snapshot re-renders the editor when viewers register/unregister.
  const fileViewerRevision = useSyncExternalStore(subscribeFileViewers, getFileViewersSnapshot);
  const selectedViewer = useMemo(
    () => selected === undefined || selectedMedia ? undefined : matchFileViewer(selected, "text"),
    [fileViewerRevision, selected, selectedMedia]
  );
  const visibleEditorModes = selectedViewer === undefined ? editorModes : [...editorModes, "view" as const];
  const editorMode = useStore((memory) => memory.editorMode);
  const setEditorMode = actions.setEditorMode;
  const editorReady = buffer !== undefined && buffer.missing !== true;
  const { modeSelection, textareaRef, editorPositions, rememberEditorPosition, expandPath, revealPath, revealFeatureTarget, followAgentPath } =
    useWorkbenchNavigation({ actions, selected, editorMode, editorReady, workbench, gameTab, videoTab, surfaceRef, buffersRef, workspace, initialWorkbenchRef: initialWorkbenchFor });
  useEffect(() => {
    if (workspace === undefined || initialWorkbenchFor.current === workspace.cwd) return;
    // 空白工作区还没有答案:等第一份作品出现再选,别先把「小说」定死。
    if (workbenchWithWork(workbench, workspace.files, workspace.games, workspace.videos) === undefined) return;
    initialWorkbenchFor.current = workspace.cwd;
    const next = initialWorkbenchMode(workbench, workspace.files, workspace.games, workspace.videos);
    if (next !== workbench) setWorkbench(next);
  }, [setWorkbench, workbench, workspace]);
  const workspaceKind = workbench === "game" || workbench === "video" ? undefined : workbench;
  const featureList = useMemo(() => {
    if (workspaceKind === undefined) return [];
    let storage: { getItem: (key: string) => string | null } | undefined;
    try {
      const raw = globalThis.localStorage;
      storage = raw === undefined || raw === null ? undefined : raw;
    } catch { storage = undefined; }
    const active = storage;
    // The settings panel owns the toggles; the registry itself stays read-only.
    return workbenchFeatures().filter((feature) => feature.workbenches.includes(workspaceKind) && readFeatureEnabled(active, feature.id));
  }, [workspaceKind, featurePane]);
  // 构建中判定跟随活动项目根目录,不再硬编码 game-adaptations/ 与 video-recaps/ 前缀(上游 #104)。
  const gameBuilding = activeGame !== undefined && normalizedActivities.some(({ path }) => path.startsWith(`${activeGame.root}/build/`));
  const videoBuilding = activeVideo !== undefined && normalizedActivities.some(({ path }) => path.startsWith(`${activeVideo.root}/`));
  const { splitTree, floats, setSplitTree, toggleStudioFloat } = useWorkbenchLayout({ useStore, actions, sessionId, open, applyWorkbenchPreference, cwd: workspace?.cwd });

  useEffect(() => { buffersRef.current = buffers; }, [buffers]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent): void => {
      if (!Object.values(buffersRef.current).some((value) => value.source === "human" && value.content !== value.saved)) return;
      event.preventDefault();
    };
    globalThis.addEventListener("beforeunload", warn);
    return () => { globalThis.removeEventListener("beforeunload", warn); };
  }, []);

  useProductionIntentApplication({ useStore, actions, workspace, productionIntents, initialWorkbenchRef: initialWorkbenchFor, expandPath, setSelected, setWorkbench, setEditorMode, setProductionSection });

  // Latch first entry into the game workbench: before that the Studio must not mount, or every
  // session downloads and runs a game in a display:none iframe. Once mounted it
  // stays mounted so the running game survives later navigation.
  const openedGame = useRef(false);
  if (workbench === "game") openedGame.current = true;
  const gameStudioMounted = openedGame.current;
  const openedVideo = useRef(false);
  if (workbench === "video") openedVideo.current = true;
  const videoStudioMounted = openedVideo.current;

  useEffect(() => {
    if (activityPath !== undefined && activityPath === selected && !selectedMedia) setEditorMode("source");
  }, [activityPath, selected, selectedMedia]);

  useEffect(() => {
    if (modeSelection.current === selected) return;
    modeSelection.current = selected;
    setEditorMode(selected !== undefined && activityPaths.has(selected) ? "source" : selectedMedia || previewable ? "preview" : "source");
  }, [activityPaths, previewable, selected, selectedMedia]);

  // A newly selected file may match a different viewer; never strand the editor on "view".
  useEffect(() => {
    if (selectedViewer === undefined && editorMode === "view") setEditorMode("preview");
  }, [editorMode, selectedViewer]);

  useWorkbenchFileSync({
    useStore,
    actions,
    buffersRef,
    liveTurn,
    settledMutation,
    settledMutationTurn,
    sessionRunning,
    runningCalls,
    workspace,
    workspaceLoading,
    sessionId,
    buffers,
    selected,
    selectedMedia,
    activityPath,
    activityPaths,
    normalizedActivities,
    settledPath,
    workbench,
    expandPath,
    followAgentPath,
    reload,
    episodeDocumentPaths,
    productionAvailable,
    episodeDirectory,
    episodeLoadAttempt,
    setEpisodeLoadFailure
  });

  useEffect(() => {
    if (selected === undefined) return;
    for (const button of navRef.current?.querySelectorAll<HTMLButtonElement>("button[data-file-path]") ?? []) {
      if (button.dataset.filePath === selected) {
        button.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }, [selected]);

  useEffect(() => {
    if (!open || normalizedActivities.length > 0 || workspace === undefined) return;
    const sessionSurface = surfaceRef.current?.parentElement;
    if (sessionSurface === undefined || sessionSurface === null) return;
    const knownPaths = new Set(workspace.files.map((file) => file.path));
    const followOfficialFileLink = (event: MouseEvent): void => {
      const origin = event.target;
      if (!(origin instanceof Element)) return;
      const control = origin.closest<HTMLElement>("button, a");
      if (control === null || control.closest(".oh-story-split-surface") !== null) return;
      const candidates = [control.title, control.getAttribute("aria-label"), control.textContent];
      for (const candidate of candidates) {
        const path = creativeRelativePath(candidate?.trim().replace(/^(?:Open|打开)\s+/u, ""), workspace.cwd, workspace.bookDirectories);
        if (path === undefined || !knownPaths.has(path)) continue;
        event.preventDefault();
        event.stopPropagation();
        revealPath(path);
        // 官方链接落在短剧文档上时,把工作区切到文稿视图并选中对应剧集(上游 #104)。
        if (workbenchModeForPath(path, workspace.bookDirectories) === "drama") { actions.setDramaPane("documents"); actions.setDramaFilesOpen(true); actions.setDramaEpisode(episodeDirectoryForPath(path)); }
        break;
      }
    };
    sessionSurface.addEventListener("click", followOfficialFileLink, true);
    return () => { sessionSurface.removeEventListener("click", followOfficialFileLink, true); };
  }, [actions, normalizedActivities.length, open, revealPath, workspace]);

  useEffect(() => {
    if (workbench !== "game" && workbench !== "video") return;
    const surface = surfaceRef.current;
    const sessionSurface = surface?.parentElement;
    const chat = Array.from(sessionSurface?.children ?? []).find((child) => child !== surface && child instanceof HTMLElement);
    if (!(chat instanceof HTMLElement)) return;
    const previous = {
      id: chat.id,
      role: chat.getAttribute("role"),
      labelledBy: chat.getAttribute("aria-labelledby")
    };
    chat.id = compactChatId;
    chat.setAttribute("role", "tabpanel");
    chat.setAttribute("aria-labelledby", `${compactTabsId}-chat-tab`);
    return () => {
      chat.id = previous.id;
      if (previous.role === null) chat.removeAttribute("role");
      else chat.setAttribute("role", previous.role);
      if (previous.labelledBy === null) chat.removeAttribute("aria-labelledby");
      else chat.setAttribute("aria-labelledby", previous.labelledBy);
    };
  }, [compactChatId, compactTabsId, workbench]);

  const { savePath } = useWorkbenchSavePath({ actions, buffersRef, reload, sessionId });

  useEffect(() => {
    if (!open) return;
    const saveShortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== "s") return;
      // 游戏/视频工作台只在文稿页签接管保存;其余面(试玩/画布)的 Cmd/Ctrl+S 归宿主。
      if ((workbench === "video" && videoTab !== "docs") || (workbench === "game" && (gameTab !== "design" || activeGame?.id === undefined))) return;
      if (workbench === "video" && (!(event.target instanceof Element) || event.target.closest(".oh-video-documents") === null)) return;
      if (workbench === "game" && (!(event.target instanceof Element) || event.target.closest(".oh-game-documents") === null)) return;
      event.preventDefault();
      if (selected !== undefined) void savePath(selected);
    };
    globalThis.addEventListener("keydown", saveShortcut);
    return () => { globalThis.removeEventListener("keydown", saveShortcut); };
  }, [activeGame?.id, gameTab, open, savePath, selected, videoTab, workbench]);

  const changeWorkbenchModes = (modes: readonly WorkbenchMode[]): void => {
    workbenchModesStore.set(workspace?.cwd, modes);
    const next = resolveVisibleWorkbench(workbench, modes);
    if (next !== workbench) selectWorkbench(next);
  };
  const closeWorkbenchSettings = (): void => {
    setSettingsOpen(false);
    globalThis.requestAnimationFrame(() => {
      const buttons = surfaceRef.current?.querySelectorAll<HTMLButtonElement>(".oh-workbench-settings-toggle");
      Array.from(buttons ?? []).find((button) => button.getClientRects().length > 0)?.focus();
    });
  };
  const selectWorkbench = (next: WorkbenchMode): void => {
    if (!workbenchModes.includes(next)) return;
    // 从工作台切换 tab 触发时,让键盘焦点跟随到新工作台挂载的选中 tab(上游 #104)。
    const focused = surfaceRef.current?.ownerDocument.activeElement;
    followWorkbenchTabFocus.current = focused?.closest('[role="tablist"][aria-label="创作工作台"]') !== null && focused?.closest('[role="tablist"][aria-label="创作工作台"]') !== undefined;
    // 显式切换即视为定下每个工作区只做一次的初始选择。
    initialWorkbenchFor.current = workspace?.cwd;
    setWorkbench(next);
    if (next === "game" || next === "video") {
      if (next === "game") setGameTab("preview");
      else setVideoTab("preview");
      setSelected(undefined);
      return;
    }
    const target = workspace === undefined ? undefined : preferredWorkbenchFile(workspace.files, next, workspace.bookDirectories);
    if (target === undefined) setSelected(undefined);
    else revealPath(target);
  };
  const selectEditorMode = (next: WorkbenchMemory["editorMode"]): void => {
    if (next === "preview") rememberEditorPosition();
    // 短剧工作区:生产=制作画布,其余=文稿视图;两套视图共享 editorMode 状态(上游 #104)。
    if (workbench === "drama") actions.setDramaPane(next === "production" ? "canvas" : "documents");
    setEditorMode(next);
  };
  const selectDramaPane = (pane: WorkbenchMemory["dramaPane"]): void => {
    if (pane === "canvas") {
      rememberEditorPosition();
      actions.setDramaPane("canvas");
      setProductionSection("canvas");
    } else {
      actions.setDramaPane("documents");
      actions.setDramaFilesOpen(true);
    }
  };
  const navigateProductionTarget = (target: DramaDocumentTarget): void => {
    actions.setDramaPane("documents");
    actions.setDramaFilesOpen(true);
    const content = buffersRef.current[target.path]?.content ?? "";
    const before = content.slice(0, target.offset);
    const approximateScrollTop = Math.max(0, before.split(/\r?\n/u).length * 28 - 96);
    editorPositions.current.set(target.path, { scrollTop: approximateScrollTop, selectionStart: target.offset, selectionEnd: target.offset });
    modeSelection.current = target.path;
    revealPath(target.path);
    setEditorMode("source");
  };
  const openDramaDocument = (path: string): void => {
    if (workbenchModeForPath(path, workspace?.bookDirectories) === "drama") {
      actions.setDramaPane("documents");
      actions.setDramaEpisode(episodeDirectoryForPath(path) ?? episodeDirectory);
    }
    revealPath(path);
  };
  const focusContextInChat = (prompt?: string): void => {
    globalThis.setTimeout(() => {
      const applied = focusProductionChat(prompt);
      if (prompt !== undefined) { setManualChatContext(applied ? undefined : prompt); setContextCopyStatus(undefined); }
    }, 0);
  };
  const continueDramaInChat = (targetId?: string): void => {
    actions.setDramaChatOpen(true);
    const title = targetId === undefined || episodeProduction === undefined ? undefined
      : productionCanvasNodes(episodeProduction, episodeDocuments).find((node) => node.id === targetId)?.title;
    const prompt = title === undefined
      ? episodeDirectory === undefined ? "我想先讨论这部短剧的第一集，从故事和角色开始。" : undefined
      : `我想继续调整 ${episodeDirectory?.split("/").at(-1) ?? "本集"} 的「${title}」。请先和我讨论思路，不生成任何素材。`;
    focusContextInChat(prompt);
  };
  const continueGameInChat = (prompt: string): void => {
    actions.setGameChatOpen(true);
    setGamePane("chat");
    focusContextInChat(prompt);
  };
  const continueVideoInChat = (prompt: string): void => {
    actions.setVideoChatOpen(true);
    setVideoPane("chat");
    focusContextInChat(prompt);
  };
  // The Chat button is wide-layout only; 制作/对话 owns the pane below 720px.
  const setVideoChatVisible = (visible: boolean): void => {
    actions.setVideoChatOpen(visible);
    if (!visible) setVideoPane("studio");
  };
  const setGameChatVisible = (visible: boolean): void => {
    actions.setGameChatOpen(visible);
    if (!visible) setGamePane("studio");
  };
  const refreshGame = (): void => { setGameLoadAttempt((current) => current + 1); reload(); };
  const gameEditor: GameDocumentEditor = {
    selected, buffers, mode: editorMode === "view" ? "preview" : editorMode, textareaRef, errors: gameReadErrors,
    onSelect: revealPath, onMode: setEditorMode, onSave: savePath, onConflict: resolveGameConflict,
    onEdit: (path, content) => { setBuffers((current) => {
      const existing = current[path];
      return existing === undefined ? current : { ...current, [path]: { ...existing, content, source: "human" } };
    }); },
    onDiscard: (path) => { setBuffers((current) => { const next = { ...current }; delete next[path]; return next; }); setSelected(undefined); },
    onRememberPosition: rememberEditorPosition, onRetry: refreshGame
  };
  const dispatchDramaPrompt = async (prompt: string): Promise<void> => {
    actions.setDramaChatOpen(true);
    await sendProductionPrompt(prompt);
  };
  const toggleGroup = (key: string, open: boolean): void => {
    setExpanded((current) => ({ ...current, [key]: open }));
  };
  function resolveGameConflict(keepLocal: boolean): void { resolveConflict(keepLocal); }
  const resolveConflict = (keepLocal: boolean): void => {
    if (selected === undefined || conflict?.theirs === undefined || conflict.theirsVersion === undefined) return;
    const theirs = conflict.theirs;
    const theirsVersion = conflict.theirsVersion;
    setBuffers((current) => {
      const existing = current[selected];
      if (existing === undefined) return current;
      return {
        ...current,
        [selected]: keepLocal
          ? { ...existing, saved: theirs, version: theirsVersion, source: "human", conflict: undefined }
          : { content: theirs, saved: theirs, source: "disk", version: theirsVersion }
      };
    });
  };

  if (!open) {
    // Without creative work there is nothing to reveal, so a failed workspace
    // request still offers the way in (that error is only readable inside the
    // workbench), an unloaded workspace stays untouched, and a confirmed-empty
    // workspace gets a lightweight onboarding panel. Loading and error behavior
    // are unchanged: null while loading, launcher when the request failed.
    if (!creativeProject && error === undefined && !workspaceLoading) {
      // 不是工作台面：无工程的会话必须保持官方布局（#29），空态入口只是浮层。
      return <div ref={surfaceRef} className="oh-story-empty-host" data-open="false">
        <OnceWorkbenchStylesheet />
        <EmptyStateOnboarding onCreate={sendProductionPrompt} onPlayExample={playExample} />
      </div>;
    }
    if (!creativeProject && error === undefined) return null;
    return <div ref={surfaceRef} className="oh-story-split-surface" data-open="false">
      <OnceWorkbenchStylesheet />
      <button className="oh-story-launcher" type="button" title={error ?? "打开创作工作台"} aria-label="打开创作工作台" onClick={() => { applyWorkbenchPreference("open"); }}>
        <span aria-hidden>✦</span><b>创作工作台</b>
      </button>
    </div>;
  }

  // 本集文稿尚在读取时先显示整理态;读取失败给出可重试的显式错误(上游 #104)。
  const episodeDocumentsPending = episodeDocumentPaths.some((path) => buffers[path] === undefined && !activityPaths.has(path));
  const productionPanel = episodeProduction === undefined ? undefined : episodeDocumentsPending
    ? episodeLoadFailure !== undefined && episodeLoadFailure.episode === episodeDirectory
      ? <div className="oh-story-empty" role="alert">暂时无法读取本集文稿：{episodeLoadFailure.message}<button type="button" onClick={() => { setEpisodeLoadAttempt((current) => current + 1); }}>重新读取</button></div>
      : <div className="oh-story-empty" role="status">正在整理本集画布…</div>
    : <DramaProductionView
        sessionId={sessionId}
        production={episodeProduction}
        reviewDocument={reviewDocument}
        documents={episodeDocuments}
        sessionRunning={sessionRunning}
        queue={productionQueue}
        section={productionSection}
        selectedId={productionSelectedId}
        jobs={productionJobs}
        versions={productionVersions}
        libraryVersions={productionLibrary}
        selections={productionSelections}
        manualReferences={productionReferences}
        sequence={productionSequence}
        canvas={productionCanvas}
        viewport={productionViewport}
        onSectionChange={setProductionSection}
        onSelect={setProductionSelectedId}
        onNavigate={navigateProductionTarget}
        onJobsChange={setProductionJobs}
        onSelectionsChange={setProductionSelections}
        onManualReferencesChange={setProductionReferences}
        onOpenMedia={openDramaDocument}
        onSequenceChange={setProductionSequence}
        onCanvasChange={setProductionCanvas}
        onViewportChange={setProductionViewport}
        onContinueInChat={continueDramaInChat}
        onDispatchPrompt={dispatchDramaPrompt}
        onCancelTurn={cancelProduction}
        onRemoveQueued={removeQueuedProduction}
        onRefresh={reload}
      />;

  return <div ref={surfaceRef} className="oh-story-split-surface" data-open="true" data-workbench={workbench} data-drama-pane={dramaPane} data-drama-files={dramaFilesOpen ? "open" : "closed"} data-drama-chat={dramaChatOpen ? "open" : "closed"} data-story-files={storyFilesOpen ? "open" : "closed"} data-story-sidebar={storySidebarCollapsed ? "collapsed" : "open"}>
    <OnceWorkbenchStylesheet />
    {settingsOpen && <WorkbenchSettingsPanel modes={workbenchModes} onChange={changeWorkbenchModes} onClose={closeWorkbenchSettings} />}
    {manualChatContext !== undefined && <aside className="oh-story-context-fallback" aria-live="polite" aria-label="带到 Chat 的讨论内容">
      <header><strong>讨论内容已保留</strong><button type="button" aria-label="关闭讨论内容" onClick={() => { setManualChatContext(undefined); }}>×</button></header>
      <p>讨论内容未自动填入 Chat，已有输入保持原样。你可以在这里查看或复制选中内容。</p>
      <button type="button" onClick={() => { void navigator.clipboard.writeText(manualChatContext).then(() => { setContextCopyStatus("已复制，可贴入 Chat 继续讨论。"); }).catch(() => { setContextCopyStatus("复制暂不可用，可展开选中内容手动复制。"); }); }}>复制讨论内容</button>
      {contextCopyStatus !== undefined && <p role="status">{contextCopyStatus}</p>}
      <details><summary>查看选中内容</summary><pre>{manualChatContext}</pre></details>
    </aside>}
    <WorkbenchStudioSections
      workbench={workbench}
      workbenchModes={workbenchModes}
      onWorkbenchSettings={() => { setSettingsOpen(true); }}
      onRefresh={reload}
      workspace={workspace}
      error={error}
      compactTabsId={compactTabsId}
      compactStudioId={compactStudioId}
      compactVideoStudioId={compactVideoStudioId}
      compactChatId={compactChatId}
      sessionId={sessionId}
      floats={floats}
      toggleStudioFloat={toggleStudioFloat}
      setFloat={setFloat}
      selectWorkbench={selectWorkbench}
      applyWorkbenchPreference={applyWorkbenchPreference}
      revealPath={revealPath}
      gameStudioMounted={gameStudioMounted}
      videoStudioMounted={videoStudioMounted}
      gamePane={gamePane}
      videoPane={videoPane}
      setGamePane={setGamePane}
      setVideoPane={setVideoPane}
      setGameChatOpen={actions.setGameChatOpen}
      setVideoChatOpen={actions.setVideoChatOpen}
      selected={selected}
      gameBuilding={gameBuilding}
      gameTab={gameTab}
      setGameTab={setGameTab}
      gameProjectId={gameProjectId}
      setGameProjectId={setGameProjectId}
      gameCanvasByProject={gameCanvasByProject}
      gameChatOpen={gameChatOpen}
      setGameChatVisible={setGameChatVisible}
      continueGameInChat={continueGameInChat}
      gameEditor={gameEditor}
      onGameCanvasChange={(projectId, value) => { actions.setGameCanvas((current) => ({ ...current, [projectId]: value })); }}
      videoBuilding={videoBuilding}
      videoTab={videoTab}
      setVideoTab={setVideoTab}
      videoProjectId={videoProjectId}
      setVideoProjectId={setVideoProjectId}
      videoCanvasByProject={videoCanvasByProject}
      videoChatOpen={videoChatOpen}
      setVideoChatVisible={setVideoChatVisible}
      continueVideoInChat={continueVideoInChat}
      onVideoCanvasChange={(id, value) => { actions.setVideoCanvas((current) => ({ ...current, [id]: value })); }}
    />
    {workbench !== "game" && workbench !== "video" && <>
    {workbench === "drama" && <header className="oh-drama-workspace-toolbar">
      <div className="oh-drama-workspace-brand"><WorkbenchModeTabs className="oh-story-mode-tabs" current={workbench} modes={workbenchModes} onSelect={selectWorkbench} /><WorkbenchSettingsButton onClick={() => { setSettingsOpen(true); }} /></div>
      <label className="oh-drama-episode-picker"><span>剧集</span><select aria-label="选择短剧剧集" value={episodeDirectory ?? ""} onChange={(event) => { actions.setDramaEpisode(event.target.value); actions.setDramaPane("canvas"); setProductionSection("canvas"); }}>{dramaEpisodes.length === 0 ? <option value="">还没有剧集</option> : dramaEpisodes.map((directory) => <option value={directory} key={directory}>{directory.split("/").at(-1)}</option>)}</select></label>
      <div className="oh-drama-workspace-views" role="tablist" aria-label="短剧工作区">{(["canvas", "documents"] as const).map((pane) => <button type="button" role="tab" key={pane} aria-selected={dramaPane === pane} tabIndex={dramaPane === pane ? 0 : -1} onKeyDown={(event) => { handleTabKey(event, ["canvas", "documents"] as const, dramaPane, selectDramaPane); }} onClick={() => { selectDramaPane(pane); }}>{pane === "canvas" ? "制作" : "文稿"}</button>)}</div>
      <div className="oh-drama-workspace-actions"><button type="button" aria-label={dramaFilesOpen ? "收起项目文稿" : "展开项目文稿"} aria-expanded={dramaFilesOpen} onClick={() => { actions.setDramaFilesOpen(!dramaFilesOpen); }}>文稿目录</button><button type="button" aria-label={dramaChatOpen ? "收起原生 Chat" : "展开原生 Chat"} aria-expanded={dramaChatOpen} onClick={() => { actions.setDramaChatOpen(!dramaChatOpen); }}>Chat</button><button type="button" aria-label="刷新项目文件" onClick={reload}>↻</button><button type="button" aria-label="收起创作工作台" onClick={() => { applyWorkbenchPreference("closed"); }}>×</button></div>
    </header>}
    <SplitPaneView
      className="oh-story-split"
      tree={splitTree}
      onResize={(path, fraction) => { setSplitTree(setFraction(splitTree, path, fraction)); }}
      renderLeaf={(leafId) => {
        if (leafId === TREE_LEAF_ID) {
          return <WorkbenchTreeLeaf
            workbench={workbench}
            workbenchModes={workbenchModes}
            dirtyPaths={dirtyPaths}
            missingPaths={missingPaths}
            storyFilesOpen={storyFilesOpen}
            onToggleStoryFiles={() => { actions.setStoryFilesOpen(!storyFilesOpen); }}
            workspace={workspace}
            workspaceKind={workspaceKind}
            error={error}
            dramaFilesOpen={dramaFilesOpen}
            featureList={featureList}
            featurePane={featurePane}
            setFeaturePane={setFeaturePane}
            reload={reload}
            applyWorkbenchPreference={applyWorkbenchPreference}
            selectWorkbench={selectWorkbench}
            navRef={navRef}
            expanded={expanded}
            selected={selected}
            activityPath={activityPath}
            toggleGroup={toggleGroup}
            openDramaDocument={openDramaDocument}
          />;
        }
        if (leafId === EDITOR_LEAF_ID) {
          return <WorkbenchEditorLeaf
            workbench={workbench}
            workspace={workspace}
            sessionId={sessionId}
            dramaCanvasActive={dramaCanvasActive}
            productionPanel={productionPanel}
            editorMode={editorMode}
            selectEditorMode={selectEditorMode}
            visibleEditorModes={visibleEditorModes}
            previewable={previewable}
            markdown={markdown}
            structured={structured}
            productionAvailable={productionAvailable}
            episodeProduction={episodeProduction}
            setEditorMode={setEditorMode}
            selectedViewer={selectedViewer}
            selected={selected}
            selectedMedia={selectedMedia}
            selectedFile={selectedFile}
            buffer={buffer}
            activity={activity}
            activityPath={activityPath}
            conflict={conflict}
            floats={floats}
            setFloat={setFloat}
            toggleStudioFloat={toggleStudioFloat}
            savePath={savePath}
            resolveConflict={resolveConflict}
            continueDramaInChat={continueDramaInChat}
            textareaRef={textareaRef}
            rememberEditorPosition={rememberEditorPosition}
            setBuffers={setBuffers}
            setSelected={setSelected}
            revealPath={revealPath}
            storySidebarCollapsed={storySidebarCollapsed}
            onToggleStorySidebar={() => { actions.setStorySidebarCollapsed(!storySidebarCollapsed); }}
          />;
        }
        return null;
      }}
    />
    {featurePane !== undefined && <WorkbenchFeatureDrawer
      featurePane={featurePane}
      featureList={featureList}
      floats={floats}
      sessionId={sessionId}
      workspace={workspace}
      selected={selected}
      revealFeatureTarget={revealFeatureTarget}
      setFloat={setFloat}
      setFeaturePane={setFeaturePane}
    />}
    </>}
    {floats[DRAMA_PRODUCTION_FLOAT_ID] !== undefined && productionPanel !== undefined && workbench === "drama" && (() => {
      const geometry = floats[DRAMA_PRODUCTION_FLOAT_ID];
      if (geometry === undefined) return null;
      return <FreeWindow
        panelId={DRAMA_PRODUCTION_FLOAT_ID}
        title="短剧生产（浮窗）"
        geometry={geometry}
        onMove={(panelId, next) => { setFloat(panelId, next); }}
        onDock={(panelId) => { setFloat(panelId, undefined); }}
      >{productionPanel}</FreeWindow>;
    })()}
  </div>;
}
