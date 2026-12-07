// 从 creative-workbench.tsx 原样迁移的导航与编辑器位置层
// (签名、注释、逻辑逐字保持,仅调整 import 来源并把组件局部变量改为 hook 参数)。
import { useCallback, useLayoutEffect, useRef } from "react";
import { workbenchModeForPath } from "./file-activity.js";
import type { WorkbenchMode } from "./file-activity.js";
import { groupForPath, type FileBuffer, type WorkspacePayload, type WorkbenchMemory } from "./workbench-state.js";
import type { WorkbenchSlotProps } from "./workbench-bridge.js";

export interface WorkbenchNavigationParams {
  readonly actions: WorkbenchSlotProps["actions"];
  readonly selected: string | undefined;
  readonly editorMode: WorkbenchMemory["editorMode"];
  readonly editorReady: boolean;
  readonly workbench: WorkbenchMode;
  readonly gameTab: WorkbenchMemory["gameTab"];
  readonly videoTab: WorkbenchMemory["videoTab"];
  readonly surfaceRef: { current: HTMLDivElement | null };
  readonly buffersRef: { current: Record<string, FileBuffer> };
  readonly initialWorkbenchRef: { current: string | undefined };
  readonly workspace: WorkspacePayload | undefined;
}

/**
 * 文件树导航、编辑器滚动/光标位置记忆与 Agent 写入跟随。
 * modeSelection/editorPositions 与组件其他回调共享,由 hook 返回。
 */
export function useWorkbenchNavigation({
  actions,
  selected,
  editorMode,
  editorReady,
  workbench,
  gameTab,
  videoTab,
  surfaceRef,
  buffersRef,
  initialWorkbenchRef,
  workspace
}: WorkbenchNavigationParams) {
  const { setExpanded, setWorkbench, setGameTab, setGameProjectId, setEditorMode, setVideoTab, setVideoProjectId, setSelected } = actions;
  const modeSelection = useRef(selected);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const editorPositions = useRef(new Map<string, { readonly scrollTop: number; readonly selectionStart: number; readonly selectionEnd: number }>());

  const rememberEditorPosition = useCallback((): void => {
    const element = textareaRef.current;
    if (element === null || selected === undefined || element.getAttribute("aria-label") !== selected) return;
    editorPositions.current.set(selected, {
      scrollTop: element.scrollTop,
      selectionStart: element.selectionStart,
      selectionEnd: element.selectionEnd
    });
  }, [selected]);

  useLayoutEffect(() => {
    if (editorMode !== "source" || selected === undefined || !editorReady) return;
    const element = textareaRef.current;
    const position = editorPositions.current.get(selected);
    if (element === null || position === undefined) return;
    const end = Math.min(position.selectionEnd, element.value.length);
    element.setSelectionRange(Math.min(position.selectionStart, end), end);
    element.scrollTop = position.scrollTop;
  }, [editorMode, editorReady, selected]);

  const expandPath = useCallback((path: string): void => {
    const segments = path.split("/");
    const ancestors = [groupForPath(path)];
    for (let index = 1; index < segments.length - 1; index += 1) ancestors.push(segments.slice(0, index + 1).join("/"));
    setExpanded((current) => {
      const next = { ...current };
      for (const ancestor of ancestors) next[ancestor] = true;
      return next;
    });
  }, []);

  const revealPath = useCallback((path: string): void => {
    rememberEditorPosition();
    const nextWorkbench = workbenchModeForPath(path, workspace?.bookDirectories) ?? "story";
    // 显式打开文件即视为定下每个工作区只做一次的初始选择。
    initialWorkbenchRef.current = workspace?.cwd;
    setWorkbench(nextWorkbench);
    if (nextWorkbench === "game") {
      const project = workspace?.games.find((item) => path.startsWith(`${item.root}/`));
      if (project !== undefined) setGameProjectId(project.id);
      if (!path.includes("/build/app/")) setGameTab("design");
    }
    if (nextWorkbench === "video") {
      modeSelection.current = path;
      setEditorMode("preview");
      const project = workspace?.videos.find((item) => path.startsWith(`${item.root}/`));
      if (project !== undefined) setVideoProjectId(project.id);
      if (!/\.(?:mp4|mov|webm|mkv)$/iu.test(path)) setVideoTab("docs");
    }
    setSelected(path);
    expandPath(path);
  }, [expandPath, initialWorkbenchRef, rememberEditorPosition, setEditorMode, setGameProjectId, setVideoProjectId, setVideoTab, workspace?.bookDirectories, workspace?.games, workspace?.videos, workspace?.cwd]);

  // Feature panels (search, history, ...) ask for a file to be opened at a line and
  // character offset. The editor applies the remembered position once the buffer loads.
  const revealFeatureTarget = useCallback((path: string, line: number, offset: number): void => {
    rememberEditorPosition();
    editorPositions.current.set(path, {
      scrollTop: Math.max(0, (line - 1) * 28 - 72),
      selectionStart: offset,
      selectionEnd: offset
    });
    modeSelection.current = path;
    revealPath(path);
    setEditorMode("source");
  }, [rememberEditorPosition, revealPath]);

  const followAgentPath = useCallback((path: string): void => {
    expandPath(path);
    const current = selected === undefined ? undefined : buffersRef.current[selected];
    const preserveFocusedDraft = path !== selected
      && current?.source === "human"
      && current.content !== current.saved
      && surfaceRef.current?.ownerDocument.activeElement === textareaRef.current;
    if (preserveFocusedDraft) return;
    // The editor textarea is not mounted in the Game Studio, so the draft guard above can never
    // fire there. Never preempt a running game or the video player: agent writes may expand the
    // tree, not navigate — unless the creator is in the documents tab with a clean buffer.
    if ((workbench === "game" && (gameTab !== "design" || (current?.source === "human" && current.content !== current.saved))) || (workbench === "video" && (videoTab !== "docs" || (current?.source === "human" && current.content !== current.saved)))) return;
    revealPath(path);
  }, [expandPath, gameTab, revealPath, selected, videoTab, workbench]);

  return { modeSelection, textareaRef, editorPositions, rememberEditorPosition, expandPath, revealPath, revealFeatureTarget, followAgentPath };
}
