// 从 creative-workbench.tsx 原样迁移的缓冲区同步/保存层
// (签名、注释、逻辑逐字保持,仅调整 import 来源并把组件局部变量改为 hook 参数)。
import { useCallback, useEffect, useRef } from "react";
import type { RunningToolCall } from "@deepseek-ai/dsh-client-ui-conversation/client";
import { creativeRelativePath, mutatingCallIds, preferredWorkbenchFile, previewMutation, workbenchModeForPath, type FileMutationActivity } from "./file-activity.js";
import { endpoint } from "./workbench-ui.js";
import { json, WorkspaceRequestError, type FilePayload, type WorkspacePayload } from "./workbench-state.js";
import type { WorkbenchMode } from "./file-activity.js";
import type { FileBuffer } from "./workbench-state.js";
import type { WorkbenchSlotProps } from "./workbench-bridge.js";

export interface WorkbenchFileSyncParams {
  readonly useStore: WorkbenchSlotProps["useStore"];
  readonly actions: WorkbenchSlotProps["actions"];
  readonly buffersRef: { current: Record<string, FileBuffer> };
  /** Session 的最后一个开启 Turn;历史重放(已关闭的 Turn)不视为新鲜的 Agent 写入。 */
  readonly liveTurn: number | undefined;
  readonly settledMutation: string | undefined;
  readonly settledMutationTurn: number | undefined;
  readonly sessionRunning: boolean;
  readonly runningCalls: readonly RunningToolCall[];
  readonly workspace: WorkspacePayload | undefined;
  readonly workspaceLoading: boolean;
  readonly sessionId: string;
  readonly buffers: Record<string, FileBuffer>;
  readonly selected: string | undefined;
  readonly selectedMedia: boolean;
  readonly activityPath: string | undefined;
  readonly activityPaths: ReadonlySet<string>;
  readonly normalizedActivities: readonly { readonly activity: FileMutationActivity; readonly path: string }[];
  readonly settledPath: string | undefined;
  readonly workbench: WorkbenchMode;
  readonly expandPath: (path: string) => void;
  readonly followAgentPath: (path: string) => void;
  readonly reload: () => void;
  readonly episodeDocumentPaths: readonly string[];
  readonly productionAvailable: boolean;
  readonly episodeDirectory: string | undefined;
  readonly episodeLoadAttempt: number;
  readonly setEpisodeLoadFailure: (update: { readonly episode: string; readonly message: string } | undefined) => void;
}

/**
 * workspace 文件与缓冲区同步的 effect 群:选中文件加载/剪除/Agent 预览/落定跟随
 * (原 creative-workbench 内联 effect 原样迁移,执行顺序与原文件一致)。
 */
export function useWorkbenchFileSync({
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
}: WorkbenchFileSyncParams): void {
  const { setBuffers, setSelected } = actions;
  const activityBases = useRef(new Map<string, { readonly path: string; readonly base: string }>());
  const previousSignals = useRef<ReadonlySet<string>>(new Set());
  // The consumed signal lives in the Store so it survives a remount: DSH 0.1.7 reloads a Session's
  // Chat after a switch, and replaying its history must not look like a fresh Agent write.
  const consumedSettledMutation = useStore((memory) => memory.settledMutation);
  // A reloaded Session shows its history as closed Turns; only a Turn seen open is live work.
  const liveTurns = useRef(new Set<number>());
  if (liveTurn !== undefined) liveTurns.current.add(liveTurn);

  useEffect(() => {
    if (workspaceLoading) return;
    if (activityPath !== undefined) return;
    if (selected !== undefined && (
      (workspace?.files.some((file) => file.path === selected) ?? false)
      || buffers[selected] !== undefined
    ) && workbenchModeForPath(selected, workspace?.bookDirectories) === workbench) return;
    setSelected(workspace === undefined ? undefined : preferredWorkbenchFile(workspace.files, workbench, workspace.bookDirectories));
  }, [activityPath, buffers, selected, workbench, workspace, workspaceLoading]);

  useEffect(() => {
    if (workspace === undefined || workspaceLoading) return;
    const paths = new Set(workspace.files.map((file) => file.path));
    setBuffers((current) => {
      let changed = false;
      const next = { ...current };
      for (const [path, value] of Object.entries(current)) {
        if (paths.has(path) || activityPaths.has(path)) continue;
        // A write that just settled is on disk before the workspace reload lists it; keep its
        // preview (and so the selection) until then. A denied write never settles and is pruned.
        if (value.source === "agent" && sessionRunning && path === settledPath) continue;
        if (value.source === "human" && value.content !== value.saved) {
          if (value.missing !== true) {
            next[path] = { ...value, missing: true, error: "文件已从 workspace 移除。本地草稿仍保留，可复制后放弃草稿。" };
            changed = true;
          }
        } else {
          delete next[path];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [activityPaths, sessionRunning, settledPath, workspace, workspaceLoading]);

  useEffect(() => {
    if (selected === undefined || selectedMedia || activityPaths.has(selected)) return;
    if (!(workspace?.files.some((file) => file.path === selected) ?? false)) return;
    const controller = new AbortController();
    setBuffers((current) => {
      const existing = current[selected];
      return existing === undefined ? current : { ...current, [selected]: { ...existing, error: undefined } };
    });
    void fetch(endpoint("file", sessionId, selected), { signal: controller.signal })
      .then((response) => json<FilePayload>(response))
      .then((file) => {
        setBuffers((current) => {
          const existing = current[file.path];
          if (existing?.source === "human" && existing.content !== existing.saved) {
            if (existing.version === file.version) return { ...current, [file.path]: { ...existing, missing: false, error: undefined } };
            return {
              ...current,
              [file.path]: {
                ...existing,
                missing: false,
                error: undefined,
                conflict: {
                  message: `${file.path} 已在磁盘上更新；你的本地草稿没有被覆盖。`,
                  theirs: file.content,
                  theirsVersion: file.version
                }
              }
            };
          }
          return {
            ...current,
            [file.path]: { content: file.content, saved: file.content, source: "disk", version: file.version }
          };
        });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setBuffers((current) => {
          const existing = current[selected];
          return existing === undefined ? current : {
            ...current,
            [selected]: { ...existing, error: reason instanceof Error ? reason.message : String(reason) }
          };
        });
      });
    return () => { controller.abort(); };
  }, [activityPaths, selected, selectedMedia, sessionId, workspace?.files]);

  useEffect(() => {
    if (!productionAvailable) return;
    const missing = episodeDocumentPaths.filter((path) => buffersRef.current[path] === undefined && !activityPaths.has(path));
    if (missing.length === 0) return;
    const controller = new AbortController();
    setEpisodeLoadFailure(undefined);
    void Promise.all(missing.map((path) => fetch(endpoint("file", sessionId, path), { signal: controller.signal }).then((response) => json<FilePayload>(response))))
      .then((files) => {
        setBuffers((current) => {
          const next = { ...current };
          for (const file of files) {
            const existing = next[file.path];
            if (existing?.source === "human" && existing.content !== existing.saved) continue;
            next[file.path] = { content: file.content, saved: file.content, source: "disk", version: file.version };
          }
          return next;
        });
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setEpisodeLoadFailure({ episode: episodeDirectory ?? "", message: reason instanceof Error ? reason.message : String(reason) });
          setBuffers((current) => {
            const next = { ...current };
            for (const path of missing) {
              const existing = next[path];
              if (existing !== undefined) next[path] = { ...existing, error: reason instanceof Error ? reason.message : String(reason) };
            }
            return next;
          });
        }
      });
    return () => { controller.abort(); };
  }, [activityPaths, episodeDirectory, episodeDocumentPaths, episodeLoadAttempt, productionAvailable, sessionId]);

  useEffect(() => {
    if (normalizedActivities.length === 0) return;
    for (const { path } of normalizedActivities) expandPath(path);
    if (activityPath !== undefined) followAgentPath(activityPath);
    setBuffers((current) => {
      let next = current;
      for (const { activity: currentActivity, path } of normalizedActivities) {
        const existing = next[path];
        if (existing?.source === "human" && existing.content !== existing.saved) {
          next = {
            ...next,
            [path]: {
              ...existing,
              conflict: { message: `${path} 正由 Agent 修改；你的本地草稿已锁定，不会被覆盖。` }
            }
          };
          continue;
        }
        let basis = activityBases.current.get(currentActivity.callId);
        if (basis === undefined || basis.path !== path) {
          basis = { path, base: existing?.content ?? "" };
          activityBases.current.set(currentActivity.callId, basis);
        }
        const preview = previewMutation(currentActivity, basis.base);
        if (preview === undefined || (existing?.source === "agent" && existing.content === preview)) continue;
        next = {
          ...next,
          [path]: {
            content: preview,
            saved: existing?.saved ?? "",
            source: "agent",
            version: existing?.version ?? ""
          }
        };
      }
      return next;
    });
  }, [activityPath, expandPath, followAgentPath, normalizedActivities]);

  useEffect(() => {
    const signals = new Set(mutatingCallIds(runningCalls));
    for (const { activity: currentActivity } of normalizedActivities) signals.add(currentActivity.callId.split(":", 1)[0] ?? currentActivity.callId);
    const settled = [...previousSignals.current].some((callId) => !signals.has(callId));
    for (const callId of activityBases.current.keys()) {
      if (!signals.has(callId.split(":", 1)[0] ?? callId)) activityBases.current.delete(callId);
    }
    previousSignals.current = signals;
    if (!settled) return;
    reload();
  }, [normalizedActivities, reload, runningCalls]);

  useEffect(() => {
    if (settledMutation === undefined || settledMutation === consumedSettledMutation) return;
    // History replayed after a reload or a Session switch is not a fresh Agent write.
    if (settledMutationTurn === undefined || !liveTurns.current.has(settledMutationTurn)) {
      actions.setSettledMutation(settledMutation);
      return;
    }
    // The signal carries an absolute path, so creativeRelativePath cannot resolve it until the
    // workspace (and its cwd) has loaded. Consuming the signal first would burn it: the effect
    // re-runs when cwd arrives, but the guard above then short-circuits and the agent's file is
    // never selected. Wait for cwd instead of dropping the follow.
    if (workspace?.cwd === undefined) return;
    actions.setSettledMutation(settledMutation);
    const path = creativeRelativePath(settledMutation.slice(settledMutation.indexOf("\0") + 1), workspace.cwd, workspace.bookDirectories);
    if (path !== undefined) followAgentPath(path);
    reload();
  }, [actions, consumedSettledMutation, followAgentPath, reload, settledMutation, settledMutationTurn, workspace?.cwd, workspace?.bookDirectories]);
}

export interface WorkbenchSavePathParams {
  readonly actions: WorkbenchSlotProps["actions"];
  readonly buffersRef: { current: Record<string, FileBuffer> };
  readonly reload: () => void;
  readonly sessionId: string;
}

/** 保存单个文件(带 412 冲突处理);saveLocks 防并发提交(原 creative-workbench 内联实现原样迁移)。 */
export function useWorkbenchSavePath({ actions, buffersRef, reload, sessionId }: WorkbenchSavePathParams) {
  const { setBuffers } = actions;
  const saveLocks = useRef(new Set<string>());
  const savePath = useCallback(async (path: string) => {
    if (saveLocks.current.has(path)) return;
    const submitted = buffersRef.current[path];
    if (submitted === undefined || submitted.missing === true || submitted.content === submitted.saved) return;
    saveLocks.current.add(path);
    setBuffers((current) => {
      const existing = current[path];
      return existing === undefined ? current : { ...current, [path]: { ...existing, saving: true, error: undefined } };
    });
    try {
      const file = await json<FilePayload>(await fetch(endpoint("file", sessionId, path), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: submitted.content, baseVersion: submitted.version })
      }));
      setBuffers((current) => {
        const latest = current[path];
        if (latest === undefined) return current;
        const unchanged = latest.content === submitted.content;
        return {
          ...current,
          [path]: {
            content: unchanged ? file.content : latest.content,
            saved: file.content,
            source: unchanged ? "disk" : "human",
            version: file.version,
            saving: false
          }
        };
      });
      reload();
    } catch (reason) {
      if (reason instanceof WorkspaceRequestError && reason.status === 412) {
        try {
          const theirs = await json<FilePayload>(await fetch(endpoint("file", sessionId, path)));
          setBuffers((current) => {
            const latest = current[path];
            if (latest === undefined) return current;
            return {
              ...current,
              [path]: {
                ...latest,
                saving: false,
                conflict: {
                  message: `${path} 已在磁盘上更新；请选择保留哪一版。`,
                  theirs: theirs.content,
                  theirsVersion: theirs.version
                }
              }
            };
          });
        } catch (refreshError) {
          setBuffers((current) => {
            const existing = current[path];
            return existing === undefined ? current : {
              ...current,
              [path]: { ...existing, saving: false, error: refreshError instanceof Error ? refreshError.message : String(refreshError) }
            };
          });
        }
      } else {
        setBuffers((current) => {
          const existing = current[path];
          return existing === undefined ? current : {
            ...current,
            [path]: { ...existing, saving: false, error: reason instanceof Error ? reason.message : String(reason) }
          };
        });
      }
    } finally {
      saveLocks.current.delete(path);
    }
  }, [reload, sessionId]);
  return { savePath };
}
