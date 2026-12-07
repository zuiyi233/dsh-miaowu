// 从 creative-workbench.tsx 原样迁移的短剧生产状态层
// (签名、注释、逻辑逐字保持,仅调整 import 来源并把组件局部变量改为 hook 参数)。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  creatorDocumentPaths,
  episodeDirectoryForPath,
  isCreatorDocumentPath,
  parseEpisodeProduction
} from "./drama-production.js";
import type { SettledProductionIntent } from "./production-intents.js";
import { createPendingJob, mediaTargetFromPath, type CanvasPoint, type ProductionJob, type ProductionMediaVersion, type ProductionSequenceItem } from "./production-runtime.js";
import { endpoint } from "./workbench-ui.js";
import type { WorkbenchMode } from "./file-activity.js";
import { EDITOR_MODES, type FileBuffer, type WorkspacePayload } from "./workbench-state.js";
import type { CanvasViewport } from "./canvas-viewport.js";
import type { WorkbenchSlotProps } from "./workbench-bridge.js";

/** {@link useDramaProductionState} 的入参;命名与 CreativeWorkbench 组件局部变量保持一致。 */
export interface DramaProductionStateParams {
  readonly useStore: WorkbenchSlotProps["useStore"];
  readonly actions: WorkbenchSlotProps["actions"];
  readonly workbench: WorkbenchMode;
  readonly selected: string | undefined;
  readonly dramaEpisode: string | undefined;
  readonly buffers: Record<string, FileBuffer>;
  readonly workspace: WorkspacePayload | undefined;
  readonly sessionId: string;
}

export function useDramaProductionState({
  useStore,
  actions,
  workbench,
  selected,
  dramaEpisode,
  buffers,
  workspace,
  sessionId
}: DramaProductionStateParams) {
  const productionSelectedIds = useStore((memory) => memory.productionSelectedIds);
  const productionJobsByEpisode = useStore((memory) => memory.productionJobs);
  const productionSelectionsByEpisode = useStore((memory) => memory.productionSelections);
  const productionReferencesByEpisode = useStore((memory) => memory.productionReferences);
  const productionSequenceByEpisode = useStore((memory) => memory.productionSequence);
  const productionCanvasByEpisode = useStore((memory) => memory.productionCanvas);
  const productionViewportByEpisode = useStore((memory) => memory.productionViewport);
  // 短剧工作区的剧集清单来自全部创作文稿,不依赖当前选中文件(上游 #104);
  // dramaEpisode 显式选择时优先,否则跟随选中文件,再退到第一集。
  const dramaEpisodes = useMemo(() => [...new Set((workspace?.files ?? [])
    .filter((file) => isCreatorDocumentPath(file.path))
    .flatMap((file) => { const directory = episodeDirectoryForPath(file.path); return directory === undefined ? [] : [directory]; }))].sort(), [workspace?.files]);
  const selectedEpisode = episodeDirectoryForPath(selected);
  const episodeDirectory = workbench === "drama"
    ? dramaEpisode !== undefined && dramaEpisodes.includes(dramaEpisode) ? dramaEpisode : selectedEpisode ?? dramaEpisodes[0]
    : selectedEpisode;
  const productionAvailable = episodeDirectory !== undefined && (workbench === "drama" || (selected !== undefined && isCreatorDocumentPath(selected)));
  const editorModes = productionAvailable ? EDITOR_MODES : EDITOR_MODES.filter((mode) => mode !== "production");
  const episodeDocumentPaths = useMemo(
    () => episodeDirectory === undefined ? [] : creatorDocumentPaths(workspace?.files.filter((file) => file.kind === "text") ?? [], episodeDirectory),
    [episodeDirectory, workspace?.files]
  );
  const [episodeLoadAttempt, setEpisodeLoadAttempt] = useState(0);
  const [episodeLoadFailure, setEpisodeLoadFailure] = useState<{ readonly episode: string; readonly message: string }>();
  const episodeDocuments = useMemo(() => Object.fromEntries(episodeDocumentPaths.flatMap((path) => {
    const current = buffers[path];
    return current === undefined || current.missing === true ? [] : [[path, current.content] as const];
  })), [buffers, episodeDocumentPaths]);
  const episodeVoiceoverFiles = useMemo(
    () => (workspace?.files ?? []).filter((file) => file.kind === "media" && file.mimeType?.startsWith("audio/") === true),
    [workspace?.files]
  );
  const episodeProduction = useMemo(
    () => episodeDirectory === undefined ? undefined : parseEpisodeProduction(episodeDocuments, episodeDirectory, episodeVoiceoverFiles),
    [episodeDirectory, episodeDocuments, episodeVoiceoverFiles]
  );
  // 审查文档按 EP 精确命名(审查/<EP>-审查.md);存在但未打开时 content 为 undefined,
  // 徽标如实提示"未加载"而不猜结论。
  const episodeName = episodeDirectory === undefined ? undefined : episodeDirectory.split("/").at(-1);
  const reviewDocument = useMemo(() => {
    if (episodeName === undefined) return undefined;
    const path = (workspace?.files ?? []).find((file) => file.kind === "text" && file.path === `审查/${episodeName}-审查.md`)?.path;
    if (path === undefined) return undefined;
    return { path, content: buffers[path]?.missing === true ? undefined : buffers[path]?.content };
  }, [buffers, episodeName, workspace?.files]);
  const productionLibrary = useMemo(() => (workspace?.files ?? []).flatMap((file): ProductionMediaVersion[] => {
    if (file.kind !== "media") return [];
    // 音频(配音/配乐产物)进生产库:music 产量行与播放器都靠它;游戏 audio 在
    // game-adaptations/ 下,被 剧集/交付 前缀过滤自然排除。
    if (!file.path.startsWith("剧集/") && !file.path.startsWith("交付/")) return [];
    const targetId = file.path.toLocaleUpperCase().match(/(?:SHOT|IMG|MOTION|VISUAL)-[A-Z0-9-]+/u)?.[0] ?? file.path.split("/").at(-2) ?? "PROJECT-MEDIA";
    return [{
      id: `workspace:${file.path}:${file.version}`,
      targetId,
      kind: file.mimeType?.startsWith("image/") === true ? "image"
        : file.mimeType?.startsWith("audio/") === true ? "audio" : "video",
      url: endpoint("media", sessionId, file.path),
      path: file.path
    }];
  }), [sessionId, workspace?.files]);
  const productionVersions = useMemo(() => {
    if (episodeProduction === undefined) return [];
    const episodeName = episodeProduction.episodeDirectory.split("/").at(-1) ?? "";
    const knownTargets = [
      ...episodeProduction.shots.map((shot) => shot.id),
      ...episodeProduction.assets.map((asset) => asset.id),
      ...episodeProduction.visualAssets.map((asset) => asset.id),
      ...episodeProduction.motions.map((motion) => motion.id)
    ].sort((left, right) => right.length - left.length);
    const motionTargets = new Map(episodeProduction.motions.flatMap((motion) => motion.shotId === undefined ? [] : [[motion.id, motion.shotId] as const]));
    const fromWorkspace = productionLibrary.flatMap((version) => {
      if (version.path === undefined || (!version.path.startsWith(`${episodeProduction.episodeDirectory}/`) && !version.path.startsWith(`交付/${episodeName}/`))) return [];
      const matched = mediaTargetFromPath(version.path, knownTargets);
      // Drama Skills 0.7 renders the assembled cut into 制作成果/成片/; earlier native
      // compositions wrote 成片-<job>.mp4 beside the per-shot results.
      const composition = /(?:^|\/)成片-[^/]+\.mp4$/iu.test(version.path)
        || /(?:^|\/)制作成果\/成片\//u.test(version.path);
      if (matched === undefined && !composition) return [];
      const targetId = matched === undefined ? episodeProduction.episodeDirectory : motionTargets.get(matched) ?? matched;
      return [{ ...version, targetId }];
    });
    const byId = new Map<string, ProductionMediaVersion>();
    for (const version of fromWorkspace) byId.set(version.id, version);
    return [...byId.values()];
  }, [episodeProduction, productionLibrary]);
  const productionSelectedId = episodeDirectory === undefined ? undefined : productionSelectedIds[episodeDirectory];
  const productionJobs = episodeDirectory === undefined ? [] : productionJobsByEpisode[episodeDirectory] ?? [];
  const productionSelections = episodeDirectory === undefined ? {} : productionSelectionsByEpisode[episodeDirectory] ?? {};
  const productionReferences = episodeDirectory === undefined ? {} : productionReferencesByEpisode[episodeDirectory] ?? {};
  const productionSequence = episodeDirectory === undefined ? [] : productionSequenceByEpisode[episodeDirectory] ?? [];
  const productionCanvas = episodeDirectory === undefined ? {} : productionCanvasByEpisode[episodeDirectory] ?? {};
  const productionViewport = episodeDirectory === undefined ? undefined : productionViewportByEpisode[episodeDirectory];
  const setProductionSelectedId = useCallback((selectedId: string | undefined) => {
    if (episodeDirectory !== undefined) actions.setProductionSelectedIds((current) => ({ ...current, [episodeDirectory]: selectedId }));
  }, [actions, episodeDirectory]);
  const setProductionJobs = useCallback((jobs: ProductionJob[]) => {
    if (episodeDirectory !== undefined) actions.setProductionJobs((current) => ({ ...current, [episodeDirectory]: jobs }));
  }, [actions, episodeDirectory]);
  const setProductionSelections = useCallback((selections: Record<string, string>) => {
    if (episodeDirectory !== undefined) actions.setProductionSelections((current) => ({ ...current, [episodeDirectory]: selections }));
  }, [actions, episodeDirectory]);
  const setProductionReferences = useCallback((references: Record<string, string[]>) => {
    if (episodeDirectory !== undefined) actions.setProductionReferences((current) => ({ ...current, [episodeDirectory]: references }));
  }, [actions, episodeDirectory]);
  const setProductionSequence = useCallback((sequence: ProductionSequenceItem[]) => {
    if (episodeDirectory !== undefined) actions.setProductionSequence((current) => ({ ...current, [episodeDirectory]: sequence }));
  }, [actions, episodeDirectory]);
  const setProductionCanvas = useCallback((canvas: Record<string, CanvasPoint>) => {
    if (episodeDirectory !== undefined) actions.setProductionCanvas((current) => ({ ...current, [episodeDirectory]: canvas }));
  }, [actions, episodeDirectory]);
  const setProductionViewport = useCallback((viewport: CanvasViewport) => {
    if (episodeDirectory !== undefined) actions.setProductionViewport((current) => ({ ...current, [episodeDirectory]: viewport }));
  }, [actions, episodeDirectory]);
  return {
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
  };
}

/** {@link useProductionIntentApplication} 的入参;命名与 CreativeWorkbench 组件局部变量保持一致。 */
export interface ProductionIntentParams {
  readonly useStore: WorkbenchSlotProps["useStore"];
  readonly actions: WorkbenchSlotProps["actions"];
  readonly workspace: WorkspacePayload | undefined;
  readonly productionIntents: readonly SettledProductionIntent[];
  readonly initialWorkbenchRef: { current: string | undefined };
  readonly expandPath: (path: string) => void;
  readonly setSelected: WorkbenchSlotProps["actions"]["setSelected"];
  readonly setWorkbench: WorkbenchSlotProps["actions"]["setWorkbench"];
  readonly setEditorMode: WorkbenchSlotProps["actions"]["setEditorMode"];
  readonly setProductionSection: WorkbenchSlotProps["actions"]["setProductionSection"];
}

/** 把 Agent 已落定的生产意图应用到工作台状态(原 creative-workbench 内联 effect 原样迁移)。 */
export function useProductionIntentApplication({
  useStore,
  actions,
  workspace,
  productionIntents,
  initialWorkbenchRef,
  expandPath,
  setSelected,
  setWorkbench,
  setEditorMode,
  setProductionSection
}: ProductionIntentParams): void {
  const productionIntentCalls = useStore((memory) => memory.productionIntentCalls);
  useEffect(() => {
    if (workspace === undefined) return;
    const pending = productionIntents.filter(({ callId }) => productionIntentCalls[callId] !== true);
    if (pending.length === 0) return;
    for (const { intent } of pending) {
      if (intent.action === "open_section" || intent.action === "focus_target") {
        const documentPath = ["分镜.md", "图片提示词.md", "视觉设定.md", "剧本.md", "视频提示词.md"]
          .map((name) => `${intent.episode}/${name}`)
          .find((path) => workspace.files.some((file) => file.path === path));
        if (documentPath !== undefined) {
          // 生产意图显式切到短剧,即视为定下每个工作区只做一次的初始选择。
          initialWorkbenchRef.current = workspace.cwd;
          setWorkbench("drama");
          actions.setDramaEpisode(intent.episode);
          actions.setDramaPane("canvas");
          setSelected(documentPath);
          expandPath(documentPath);
          globalThis.setTimeout(() => { setEditorMode("production"); }, 0);
        }
      }
      if (intent.action === "open_section") setProductionSection(intent.section ?? "shots");
      else if (intent.action === "focus_target") {
        actions.setProductionSelectedIds((current) => ({ ...current, [intent.episode]: intent.targetId }));
        setProductionSection(intent.section ?? (intent.targetId?.startsWith("SHOT-") === true ? "shots" : "assets"));
      } else if (intent.action === "set_sequence") {
        actions.setProductionSequence((current) => ({
          ...current,
          [intent.episode]: (intent.shotIds ?? []).map((shotId) => ({ shotId }))
        }));
      } else if (intent.action === "track_job" && intent.jobId !== undefined && intent.targetId !== undefined && intent.jobKind !== undefined) {
        const { jobId, targetId, jobKind } = intent;
        // 有 outputs 时数量以列表长度为准:旧任务重 track 补文件名也同步修正数量。
        const declaredOutputs = intent.outputs !== undefined && intent.outputs.length > 0 ? [...intent.outputs] : undefined;
        const declaredCount = declaredOutputs?.length;
        actions.setProductionJobs((current) => {
          const jobs = current[intent.episode] ?? [];
          if (jobs.some((job) => job.id === jobId)) {
            return {
              ...current,
              [intent.episode]: jobs.map((job) => job.id === jobId ? {
                ...job,
                targetId,
                kind: jobKind,
                status: "running",
                progress: Math.max(10, job.progress),
                prompt: intent.prompt ?? job.prompt,
                ...(declaredOutputs === undefined ? {} : { outputs: declaredOutputs }),
                expectedOutputs: declaredCount ?? intent.expectedOutputs ?? job.expectedOutputs,
                error: undefined
              } : job)
            };
          }
          return {
            ...current,
            [intent.episode]: [...jobs, {
              ...createPendingJob({
                id: jobId,
                targetId,
                kind: jobKind,
                prompt: intent.prompt ?? "",
                expectedOutputs: intent.expectedOutputs,
                ...(declaredOutputs === undefined ? {} : { outputs: declaredOutputs })
              }),
              status: "running",
              progress: 10
            }]
          };
        });
      }
    }
    actions.setProductionIntentCalls((current) => ({
      ...current,
      ...Object.fromEntries(pending.map(({ callId }) => [callId, true]))
    }));
  }, [actions, expandPath, productionIntentCalls, productionIntents, setEditorMode, setProductionSection, setSelected, setWorkbench, workspace]);
}
