import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { WelcomeGuide, WelcomeGuideController } from "./welcome-guide.js";
import { resolveWelcomeGuideEnabled } from "./workbench-presence.js";
import { useWorkbenchStylesheet } from "./workbench-stylesheet.js";

interface SessionHeroWelcomeEntry {
  readonly suppress: boolean;
  readonly workspaceWelcomeGuide?: boolean | undefined;
  readonly focusChat?: ((prompt: string) => boolean) | undefined;
}

/**
 * 各 Session 的「首屏欢迎态」登记处:workbench bridge 汇报本 Session 是否还该显示欢迎引导,
 * hero 槽位(conversation.hero.frame)读取合并后的快照。多个 Session 同时挂载时,任一
 * Session 有创作内容或工作台已打开就整体抑制欢迎态,避免在已工作的界面上重复打扰。
 */
const sessionHeroWelcomeState = new Map<string, SessionHeroWelcomeEntry>();
const heroWelcomeListeners = new Set<() => void>();
let heroWelcomeSnapshot: SessionHeroWelcomeEntry = { suppress: false };

function publishHeroWelcomeSnapshot(): void {
  let suppress = false;
  let workspaceWelcomeGuide: boolean | undefined;
  let focusChat: ((prompt: string) => boolean) | undefined;
  for (const entry of sessionHeroWelcomeState.values()) {
    if (entry.suppress) suppress = true;
    if (entry.workspaceWelcomeGuide !== undefined) workspaceWelcomeGuide = entry.workspaceWelcomeGuide;
    if (entry.focusChat !== undefined) focusChat = entry.focusChat;
  }
  if (
    heroWelcomeSnapshot.suppress === suppress
    && heroWelcomeSnapshot.workspaceWelcomeGuide === workspaceWelcomeGuide
    && heroWelcomeSnapshot.focusChat === focusChat
  ) return;
  heroWelcomeSnapshot = { suppress, workspaceWelcomeGuide, focusChat };
  for (const listener of heroWelcomeListeners) listener();
}

export function updateSessionHeroWelcome(sessionId: string, entry: SessionHeroWelcomeEntry | undefined): void {
  if (entry === undefined) sessionHeroWelcomeState.delete(sessionId);
  else sessionHeroWelcomeState.set(sessionId, entry);
  publishHeroWelcomeSnapshot();
}

function subscribeHeroWelcome(listener: () => void): () => void {
  heroWelcomeListeners.add(listener);
  return () => { heroWelcomeListeners.delete(listener); };
}

function getHeroWelcomeSnapshot(): SessionHeroWelcomeEntry {
  return heroWelcomeSnapshot;
}

/**
 * 插件 Config 表单的连接点:apply 时创建一次,欢迎引导与「插件配置」槽位共享同一个控制器,
 * 这样关闭引导后配置页立刻显示新状态。
 */
export let activeWelcomeGuideController = new WelcomeGuideController();

export function setWelcomeGuideController(controller: WelcomeGuideController): void {
  activeWelcomeGuideController = controller;
}

/**
 * 官方 DSH `conversation.hero.frame` 槽位:直接渲染在空白首页会话里,不用 MutationObserver
 * 或 portal,`[data-conversation-scroll]` 仍然是 `.body` 的直接 flex 子节点。
 */
export function HeroWelcomeFrame({ hero, children }: { readonly hero: boolean; readonly children?: ReactNode }) {
  useWorkbenchStylesheet();
  const welcomeController = activeWelcomeGuideController;
  const welcomeSnapshot = useSyncExternalStore(welcomeController.subscribe, welcomeController.getSnapshot, welcomeController.getSnapshot);
  const sessionHero = useSyncExternalStore(subscribeHeroWelcome, getHeroWelcomeSnapshot, getHeroWelcomeSnapshot);
  useEffect(() => {
    if (hero) welcomeController.ensureFallbackHostConfig();
  }, [hero, welcomeController]);
  const welcomeEnabled = resolveWelcomeGuideEnabled({
    formStatus: welcomeSnapshot.formStatus,
    hostValue: welcomeSnapshot.hostValue,
    writable: welcomeSnapshot.writable,
    optimisticValue: welcomeSnapshot.optimisticValue,
    localPreference: welcomeSnapshot.localPreference,
    workspaceWelcomeGuide: sessionHero.workspaceWelcomeGuide ?? welcomeSnapshot.fallbackHostValue
  });
  const showWelcome = hero && !sessionHero.suppress && welcomeEnabled;
  return <>
    {showWelcome && <WelcomeGuide
      dismissing={welcomeSnapshot.saving}
      error={welcomeSnapshot.error}
      onDismiss={() => { void welcomeController.setEnabled(false); }}
      onStartPrompt={sessionHero.focusChat}
    />}
    {children}
  </>;
}
