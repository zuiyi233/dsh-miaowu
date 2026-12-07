// 从 src/client/index.tsx 原样迁移的工作台桥接层(签名、注释、逻辑逐字保持,仅加 export 并调整 import 来源)。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PropsRuntime, PropsStore } from "@deepseek-ai/dsh-client-ui-slots";
import { endpoint } from "./workbench-ui.js";
import { json, type createWorkbenchStore, type WorkbenchMemory, type WorkspacePayload } from "./workbench-state.js";
import { latestSettledMutation, latestSettledMutationTurn, openTurn, sameUndispatchedCalls, shouldRefreshLiveWorkspace, streamingAssistant, undispatchedCalls, type UndispatchedCall } from "./file-activity.js";
import { settledProductionIntents } from "./production-intents.js";
import { productionQueueFromInbox } from "./production-runtime.js";
import {
  hasCreativeProject,
  readWorkbenchPreference,
  resolveWorkbenchOpen,
  workbenchPreferenceStorage
} from "./workbench-presence.js";
import { isParkedAtTail, shouldPinTail, TAIL_UNPARK_WINDOW_MS } from "./workbench-tail.js";
import { CreativeWorkbench } from "./creative-workbench.js";
import { resolveVisibleWorkbench, useWorkbenchModes } from "./workbench-modes-store.js";
import { updateSessionHeroWelcome } from "./workbench-hero-welcome.js";

/** 宿主重排/虚拟化时锚点闪断的宽限:连续 N 次查不到才真正卸载,避免 :has() 瞬间失配。 */
const BRIDGE_ANCHOR_MISS_LIMIT = 3;

/** How often the workspace is re-listed while the Session runs; see {@link useWorkspace}. */
const LIVE_WORKSPACE_REFRESH_MS = 4_000;

export function useWorkspace(sessionId: string, live: boolean): {
  readonly workspace: WorkspacePayload | undefined;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly reload: () => void;
} {
  const [version, setVersion] = useState(0);
  const [workspace, setWorkspace] = useState<WorkspacePayload>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const listed = useRef<string | undefined>(undefined);
  const inFlight = useRef<AbortController | undefined>(undefined);
  const reload = useCallback(() => {
    setLoading(true);
    setVersion((value) => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    inFlight.current = controller;
    void fetch(endpoint("workspace", sessionId), { signal: controller.signal })
      .then((response) => json<WorkspacePayload>(response))
      .then((payload) => {
        // 只在成功时清错误:安静刷新再次失败不该把错误闪掉。
        setError(undefined);
        // 列表没变就复用旧对象,安静刷新不触发重渲染。
        const text = JSON.stringify(payload);
        if (text === listed.current) return;
        listed.current = text;
        setWorkspace(payload);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        // 被取消的请求会在后继请求开始后才 settle,只有当前持有者才能清掉标志。
        if (inFlight.current === controller) inFlight.current = undefined;
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => { controller.abort(); };
  }, [sessionId, version]);
  // 子角色、后台任务与脚本的写入不经过本会话自己的工具调用,整轮结束前不会有事件;
  // 会话运行期间安静地重新列目录,让新文件及时出现在文件树里。
  useEffect(() => {
    if (!live) return;
    const timer = globalThis.setInterval(() => {
      if (!shouldRefreshLiveWorkspace({
        live,
        inFlight: inFlight.current !== undefined,
        visibility: globalThis.document.visibilityState
      })) return;
      setVersion((value) => value + 1);
    }, LIVE_WORKSPACE_REFRESH_MS);
    return () => { globalThis.clearInterval(timer); };
  }, [live]);
  return { workspace, error, loading, reload };
}

export interface ProductionConversationFace {
  readonly sendProductionPrompt: (prompt: string) => Promise<void>;
  /** 聚焦原生 Chat;带 prompt 时尝试写入草稿,宿主未应用返回 false(由工作台兜底展示)。 */
  readonly focusProductionChat: (context?: string) => boolean;
  readonly cancelProduction: () => Promise<void>;
  readonly removeQueuedProduction: (itemId: string) => Promise<void>;
}

export type WorkbenchSlotProps = PropsRuntime<"oh-story.workspace"> & PropsStore<ReturnType<typeof createWorkbenchStore>> & ProductionConversationFace;

/**
 * DSH 0.1.7 binds session-scoped Store instances to the Session binding's generation and drops
 * them when that generation is released or rebound, which a Session switch is enough to do, and
 * a mounted slot can be handed a fresh instance. The workbench keeps unsaved drafts, production
 * jobs and layout in its Store, and those lived for the page before, so the plugin holds its own
 * page-lifetime copy and restores it into every fresh instance.
 */
const workbenchMemoryBySession = new Map<string, WorkbenchMemory>();

const NO_UNDISPATCHED_CALLS: readonly UndispatchedCall[] = [];

/**
 * DSH 0.1.7's SessionProvider stopped keying its subtree by Session, so switching Sessions
 * would carry one Session's selection, drafts and dedup guards into the next. Keep the
 * one-mount-per-Session contract the workbench was written against.
 */
export function CreativeSplitBridge(props: WorkbenchSlotProps) {
  return <SessionWorkbenchMemory key={props.sessionId} {...props} />;
}

/** Restore this Session's workbench memory into a fresh Store before anything reads it. */
function SessionWorkbenchMemory(props: WorkbenchSlotProps) {
  const { sessionId, useStore, actions } = props;
  const hydrated = useStore((state) => state.hydrated);
  // Nothing renders from a fresh instance: its initial state would be mirrored over the saved
  // copy, and the workbench's own effects would act on an empty selection.
  useLayoutEffect(() => {
    if (!hydrated) actions.restore(workbenchMemoryBySession.get(sessionId));
  }, [actions, hydrated, sessionId]);
  return hydrated ? <>
    <WorkbenchMemoryMirror sessionId={sessionId} useStore={useStore} />
    <SessionWorkbenchBridge {...props} />
  </> : null;
}

/** Keeps the page-lifetime copy current without re-rendering the workbench on every edit. */
function WorkbenchMemoryMirror({ sessionId, useStore }: Pick<WorkbenchSlotProps, "sessionId" | "useStore">) {
  const memory = useStore((state) => state);
  useEffect(() => {
    workbenchMemoryBySession.set(sessionId, memory);
  }, [memory, sessionId]);
  return null;
}

/** Mount beside the official conversation without replacing Chat or Composer. */
function SessionWorkbenchBridge({ sessionId, useSession, useProjection, useChat, useStore, actions, sendProductionPrompt, focusProductionChat, cancelProduction, removeQueuedProduction }: WorkbenchSlotProps) {
  const marker = useRef<HTMLSpanElement>(null);
  const [target, setTarget] = useState<HTMLElement>();
  const runningCalls = useChat((snapshot) => snapshot.legacy.runningCalls);
  const partial = useChat((snapshot) => streamingAssistant(snapshot.timeline));
  const undispatched = useChat((snapshot) => undispatchedCalls(snapshot), sameUndispatchedCalls);
  const settledMutation = useChat((snapshot) => latestSettledMutation(snapshot));
  const settledMutationTurn = useChat((snapshot) => latestSettledMutationTurn(snapshot));
  const liveTurn = useChat((snapshot) => openTurn(snapshot));
  const selectedWorkbench = useStore((memory) => memory.workbench);
  const gamePane = useStore((memory) => memory.gamePane);
  const gameChatOpen = useStore((memory) => memory.gameChatOpen);
  const videoChatOpen = useStore((memory) => memory.videoChatOpen);
  const videoPane = useStore((memory) => memory.videoPane);
  const dramaChatOpen = useStore((memory) => memory.dramaChatOpen);
  const dramaFilesOpen = useStore((memory) => memory.dramaFilesOpen);
  const storyPane = useStore((memory) => memory.storyPane);
  const storyFilesOpen = useStore((memory) => memory.storyFilesOpen);
  const storySidebarCollapsed = useStore((memory) => memory.storySidebarCollapsed);
  const sessionRunning = useSession((snapshot) => snapshot.running);
  const inboxRows = useProjection("inbox", (inbox) => inbox?.["next-turn"]);
  const pendingSubmissions = useSession((snapshot) => snapshot.pendingSubmissions);
  const productionQueue = useMemo(() => productionQueueFromInbox(
    inboxRows,
    new Set(pendingSubmissions.filter((item) => item.placement === "transcript").map((item) => item.requestId))
  ), [inboxRows, pendingSubmissions]);
  const chat = useChat((snapshot) => snapshot);
  const productionIntents = useMemo(() => settledProductionIntents(chat), [chat]);
  const { workspace, error, loading: workspaceLoading, reload } = useWorkspace(sessionId, sessionRunning);
  const workbenchModes = useWorkbenchModes(workspace?.cwd);
  const workbench = resolveVisibleWorkbench(selectedWorkbench, workbenchModes);
  useLayoutEffect(() => {
    if (selectedWorkbench !== workbench) actions.setWorkbench(workbench);
  }, [actions, selectedWorkbench, workbench]);
  const chosenPreference = useStore((memory) => memory.workbenchPreference);
  const creativeProject = hasCreativeProject(workspace);
  // DSH 0.1.7 opens a fresh home straight into a blank Session in its default workspace, so
  // "no Session yet" no longer marks a first launch. Blank-session guidance is covered by
  // the EmptyStateOnboarding overlay (cherry workbench's !open branch), so upstream's welcome
  // guide is not duplicated here.
  // The Session Store holds this Session's choice; localStorage carries the workspace's
  // last choice across restarts. Reading it here keeps the decision in the same render
  // that learns the workspace, so a collapsed workbench never flashes the layout open.
  const storedPreference = useMemo(
    () => readWorkbenchPreference(workbenchPreferenceStorage(), workspace?.cwd),
    [workspace?.cwd]
  );
  const preference = chosenPreference ?? storedPreference;
  const open = resolveWorkbenchOpen(preference, creativeProject);
  // 空白会话的欢迎引导由 hero 槽位渲染,bridge 只汇报本 Session 是否还该显示它。
  const startWelcomePrompt = useCallback((prompt: string): boolean => focusProductionChat(prompt), [focusProductionChat]);
  useLayoutEffect(() => {
    const suppress = workspaceLoading || workspace === undefined || creativeProject || open;
    updateSessionHeroWelcome(sessionId, {
      suppress,
      workspaceWelcomeGuide: workspace?.welcomeGuide,
      focusChat: startWelcomePrompt
    });
    return () => { updateSessionHeroWelcome(sessionId, undefined); };
  }, [creativeProject, open, sessionId, startWelcomePrompt, workspace, workspaceLoading]);
  useLayoutEffect(() => {
    const document = marker.current?.ownerDocument;
    if (document === undefined) return;
    // 锚点查不到时保留旧 target:宿主重排/虚拟化会让锚点闪断一两帧,立即置空会让
    // .oh-story-split-surface 卸载、:has() 失配,宿主瞬间弹回官方全宽。
    let missed = 0;
    const locate = (): void => {
      const session = CSS.escape(sessionId);
      const anchor = document.querySelector<HTMLElement>(
        `[data-conversation-content][data-conversation-session="${session}"]:not([data-sidebar-chat] *) > [data-conversation-scroll] > [data-slot='conversation.session']`
      ) ?? document.querySelector<HTMLElement>(
        // DSH 0.2.2-rc.5 在 content 与 scroll 之间多包了一层,严格子选择器落空时退回后代匹配。
        `[data-conversation-content][data-conversation-session="${session}"]:not([data-sidebar-chat] *) [data-conversation-scroll] > [data-slot='conversation.session']`
      );
      if (anchor !== null) {
        missed = 0;
        setTarget((current) => current === anchor ? current : anchor);
        return;
      }
      missed += 1;
      if (missed >= BRIDGE_ANCHOR_MISS_LIMIT) setTarget(undefined);
    };
    locate();
    const observer = new MutationObserver(locate);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => { observer.disconnect(); };
  }, [sessionId]);
  useLayoutEffect(() => {
    const scroller = target?.parentElement;
    if (scroller === undefined || scroller === null) return;
    if (!open) {
      // A collapsed workbench returns the conversation to DSH untouched, so the only
      // measurement left is where that column sits: the launcher floats over its corner.
      const publishSeam = (): void => {
        const box = scroller.getBoundingClientRect();
        scroller.style.setProperty("--oh-story-seam-top", `${String(box.top)}px`);
        scroller.style.setProperty("--oh-story-seam-right", `${String(scroller.ownerDocument.documentElement.clientWidth - box.right)}px`);
      };
      publishSeam();
      const seams = new ResizeObserver(publishSeam);
      seams.observe(scroller);
      const view = scroller.ownerDocument.defaultView;
      view?.addEventListener("resize", publishSeam);
      return () => {
        seams.disconnect();
        view?.removeEventListener("resize", publishSeam);
        scroller.style.removeProperty("--oh-story-seam-top");
        scroller.style.removeProperty("--oh-story-seam-right");
      };
    }
    const composerSeat = (): HTMLElement | null => scroller.querySelector(":scope > [data-composer-seat]");
    // The seat overlaps the Chat column here, so a reader parked at the tail has
    // to be carried across every layout pass; losing the tail does not merely
    // scroll it out of sight, it leaves the last lines behind the Composer.
    // Being parked is a sticky snapshot: reaching the tail always claims it,
    // but only a scroll the reader actually drove releases it. publishLayout
    // must never touch it — a growing scrollHeight during streaming is not
    // the reader leaving (#26).
    const parkedAtTail = (): boolean => isParkedAtTail(scroller.scrollHeight, scroller.scrollTop, scroller.clientHeight);
    let parked = parkedAtTail();
    let drivenAt = 0;
    let pointerHeld = false;
    const markDriven = (event: Event): void => {
      if (event.target instanceof Node && composerSeat()?.contains(event.target) === true) return;
      // A button click (for example switching the editor preview) is not a
      // scrollbar drag. Its subsequent reflow must not release the Chat tail.
      if (event.type === "pointerdown" && event.target !== scroller) return;
      drivenAt = performance.now();
    };
    const trackParked = (): void => {
      if (parkedAtTail()) { parked = true; return; }
      // 只有用户驱动的滚动(指针按下/解除窗口内)才允许解除贴底;
      // scroll anchoring 与宿主重排的自发滚动不得解除(#26 长答复跟随依赖此语义)。
      if (pointerHeld || performance.now() - drivenAt < TAIL_UNPARK_WINDOW_MS) parked = false;
    };
    const pinTail = (): void => {
      // 在底部即认领:程序化跳底/异步 scroll 事件可能迟到,当前几何已在尾部时
      // 跟随永远是正确语义,不依赖事件时序(#26)。
      if (parkedAtTail()) parked = true;
      // 流式输出停在尾部 → 跟随到底;指针按下/用户手势宽限内 → 不写回,滚动条位置归用户。
      if (shouldPinTail({ parked, pointerHeld, lastDrivenAt: drivenAt, now: performance.now() })) {
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
        parked = true;
      }
    };
    const publishLayout = (): void => {
      scroller.style.setProperty("--oh-story-scroll-height", `${String(scroller.clientHeight)}px`);
      // story 宽/中布局的创作列钉住依赖它：split 撑到全滚动高后，钳在视口高
      // 的 sticky pane 才有行程（见 plugin.css 的 .oh-story-split 覆盖）。
      // scroller 自身与 Chat flow 都在 ResizeObserver 上，内容增高会重发布。
      scroller.style.setProperty("--oh-story-content-height", `${String(scroller.scrollHeight)}px`);
      // Publish the seat's measured height beside --dsh-composer-height rather
      // than over it, so writing a variable DSH also owns can never turn into a
      // resize duel. DSH 0.1.2 grew the seat with the streaming Todo panel while
      // its variable reported the bare input height, and DSH 0.2.3-alpha.4
      // resets its variable to a registered 152px on the seat and inside the
      // transcript, so rules evaluated there read this measurement instead.
      // Publish only a real measurement: a valid 0px would override every CSS fallback.
      const seatHeight = composerSeat()?.getBoundingClientRect().height ?? 0;
      if (seatHeight > 0) scroller.style.setProperty("--oh-story-composer-height", `${String(seatHeight)}px`);
      else scroller.style.removeProperty("--oh-story-composer-height");
      scroller.dataset.ohStoryWorkbench = workbench;
      scroller.dataset.ohGameChat = gameChatOpen ? "open" : "closed";
      scroller.dataset.ohVideoChat = videoChatOpen ? "open" : "closed";
      scroller.dataset.ohDramaChat = dramaChatOpen ? "open" : "closed";
      scroller.dataset.ohDramaFiles = dramaFilesOpen ? "open" : "closed";
      scroller.dataset.ohStoryFiles = storyFilesOpen ? "open" : "closed";
      scroller.dataset.ohStorySidebar = storySidebarCollapsed ? "collapsed" : "open";
      const studioPane = workbench === "video" ? videoPane : workbench === "story" ? storyPane : gamePane;
      scroller.dataset.ohStudioPane = studioPane;
      const compactAt = workbench === "game" || workbench === "video" ? 720 : 620;
      const mediumAt = workbench === "game" || workbench === "video" ? 960 : 900;
      const layout = scroller.clientWidth < compactAt ? "compact" : scroller.clientWidth < mediumAt ? "medium" : "wide";
      if (scroller.dataset.ohStoryLayout !== layout) scroller.dataset.ohStoryLayout = layout;
      pinTail();
    };
    const observer = new ResizeObserver(publishLayout);
    const observed = new WeakSet<Element>();
    // The official seat and Chat flow mount and remount independently of this
    // bridge. The flow is observed because a resized Chat keeps re-wrapping for
    // several frames afterwards: pinning once against the height the first frame
    // reports leaves the reader behind the Composer again once it settles.
    let flowObserved = false;
    const observePanes = (): void => {
      const flow = scroller.querySelector("[data-chat-flow]");
      flowObserved = flow !== null;
      for (const pane of [composerSeat(), flow]) {
        if (pane === null || observed.has(pane)) continue;
        observed.add(pane);
        observer.observe(pane);
      }
    };
    publishLayout();
    const view = scroller.ownerDocument;
    // 滚动条拖拽的 pointerdown 落在 scroller 自身:capture 捕获起始,全局 up/cancel 释放按下态。
    const holdPointer = (event: Event): void => {
      if (event.target instanceof Node && composerSeat()?.contains(event.target) === true) return;
      pointerHeld = true;
      drivenAt = performance.now();
    };
    const releasePointer = (): void => { pointerHeld = false; drivenAt = performance.now(); };
    scroller.addEventListener("scroll", trackParked, { passive: true });
    for (const driven of ["wheel", "touchmove", "keydown"]) {
      scroller.addEventListener(driven, markDriven, { passive: true });
    }
    scroller.addEventListener("pointerdown", markDriven, { passive: true, capture: true });
    view.addEventListener("pointerdown", holdPointer, { capture: true });
    view.addEventListener("pointerup", releasePointer);
    view.addEventListener("pointercancel", releasePointer);
    observer.observe(scroller);
    observePanes();
    const seats = new MutationObserver(() => { observePanes(); publishLayout(); });
    seats.observe(scroller, { childList: true });
    // The flow mounts below the seat's level, and streaming mutates it token by
    // token: watch the subtree only until it has been found once.
    const panes = new MutationObserver(() => { if (!flowObserved) observePanes(); });
    panes.observe(scroller, { childList: true, subtree: true });
    return () => {
      panes.disconnect();
      scroller.removeEventListener("scroll", trackParked);
      for (const driven of ["wheel", "touchmove", "keydown"]) {
        scroller.removeEventListener(driven, markDriven);
      }
      scroller.removeEventListener("pointerdown", markDriven, { capture: true });
      view.removeEventListener("pointerdown", holdPointer, { capture: true });
      view.removeEventListener("pointerup", releasePointer);
      view.removeEventListener("pointercancel", releasePointer);
      observer.disconnect();
      seats.disconnect();
      scroller.style.removeProperty("--oh-story-scroll-height");
      scroller.style.removeProperty("--oh-story-content-height");
      scroller.style.removeProperty("--oh-story-composer-height");
      delete scroller.dataset.ohStoryLayout;
      delete scroller.dataset.ohStoryWorkbench;
      delete scroller.dataset.ohStudioPane;
      delete scroller.dataset.ohGameChat;
      delete scroller.dataset.ohVideoChat;
      delete scroller.dataset.ohDramaChat;
      delete scroller.dataset.ohDramaFiles;
      delete scroller.dataset.ohStoryFiles;
      delete scroller.dataset.ohStorySidebar;
    };
  }, [dramaChatOpen, dramaFilesOpen, gameChatOpen, gamePane, open, storyFilesOpen, storyPane, storySidebarCollapsed, target, videoChatOpen, videoPane, workbench]);
  return <>
    <span ref={marker} className="oh-story-bridge-marker" aria-hidden />
    {target === undefined ? null : createPortal(<CreativeWorkbench
      sessionId={sessionId}
      runningCalls={runningCalls}
      partial={partial}
      undispatched={sessionRunning ? undispatched : NO_UNDISPATCHED_CALLS}
      settledMutation={settledMutation}
      settledMutationTurn={settledMutationTurn}
      liveTurn={liveTurn}
      sessionRunning={sessionRunning}
      productionQueue={productionQueue}
      productionIntents={productionIntents}
      workspace={workspace}
      workbenchModes={workbenchModes}
      error={error}
      workspaceLoading={workspaceLoading}
      reload={reload}
      open={open}
      creativeProject={creativeProject}
      sendProductionPrompt={sendProductionPrompt}
      focusProductionChat={focusProductionChat}
      cancelProduction={cancelProduction}
      removeQueuedProduction={removeQueuedProduction}
      useStore={useStore}
      actions={actions}
    />, target)}
  </>;
}
