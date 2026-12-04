// 从 src/client/index.tsx 原样迁移的工作台座位层(签名、注释、逻辑逐字保持,仅加 export 并调整 import 来源)。
import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type { ISessions } from "@deepseek-ai/dsh-api-session-controller/client";
import type { IConversation } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { PropsRenderSlots, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";
import type { ToolCallViewProps } from "@deepseek-ai/dsh-client-ui-tool/client";
import { OH_STORY_PRODUCTION_TOOL_NAME } from "../production-intent.js";
import { createWorkbenchStore } from "./workbench-state.js";
import { CreativeSplitBridge } from "./workbench-bridge.js";
import { ComfyuiToolView, OH_STORY_COMFYUI_TOOL_NAME } from "./comfyui-toolview.js";
import { registerClientFeatures } from "./features/index.js";
import { registerSettingsFeature } from "./layout/layout-settings.js";
import { focusChatContext } from "./chat-context.js";
import { OnceWorkbenchStylesheet } from "./workbench-stylesheet.js";
import { HeroWelcomeFrame, setWelcomeGuideController } from "./workbench-hero-welcome.js";
import { OhStoryPluginConfig, WelcomeGuideController, type WelcomeConfigForm } from "./welcome-guide.js";

export const name = "oh-story";
export const inject = ["slots", "sessions", "conversation"];

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "oh-story.workspace": { kind: "single"; scope: "session" };
    "plugins.bundle.config": { kind: "keyed"; scope: "root"; owner: { readonly view: "summary" | "page" } };
  }
}

export type WorkbenchSeatProps = PropsRuntime<"shell.overlay"> & PropsRenderSlots<"oh-story.workspace">;

export function WorkbenchSeat({ SessionProvider, renderSlot }: WorkbenchSeatProps) {
  return <SessionProvider>{renderSlot("oh-story.workspace", {})}</SessionProvider>;
}

export function argsOf(block: ToolCallViewProps["block"]): Record<string, unknown> {
  // 0.2.0 types: Preparing carries no args, Started exposes argsRaw, a result keeps the call head.
  const raw = "argsRaw" in block ? block.argsRaw : "kind" in block ? block.call?.argsRaw : undefined;
  if (raw === undefined) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

export function resultOf(block: ToolCallViewProps["block"]): string | undefined {
  if (!("kind" in block)) return undefined;
  return block.content.map((item) => item.type === "text" ? item.text : JSON.stringify(item, null, 2)).join("\n");
}

export function RoleToolView({ block, inspect }: ToolCallViewProps) {
  const args = argsOf(block);
  const role = typeof args.role === "string" ? args.role : "story-role";
  const output = resultOf(block);
  const state = !("kind" in block) ? "running" : block.isError ? "error" : "done";
  return <details className="oh-story-role" data-state={state}>
    <OnceWorkbenchStylesheet />
    <summary><span>✦ Role</span><strong>{role}</strong><em>{state === "running" ? "运行中" : state === "error" ? "失败" : "完成"}</em></summary>
    {output !== undefined && <pre>{output}</pre>}
    {inspect !== undefined && <button type="button" onClick={inspect}>在轨迹中检查</button>}
  </details>;
}

export function ProductionToolView({ block, inspect }: ToolCallViewProps) {
  const args = argsOf(block);
  const action = typeof args.action === "string" ? args.action : "production";
  const episode = typeof args.episode === "string" ? args.episode : "短剧";
  const state = !("kind" in block) ? "running" : block.isError ? "error" : "done";
  return <details className="oh-story-role" data-state={state}>
    <OnceWorkbenchStylesheet />
    <summary><span>▦ 生产</span><strong>{episode} · {action}</strong><em>{state === "running" ? "执行中" : state === "error" ? "失败" : "已应用"}</em></summary>
    {resultOf(block) !== undefined && <pre>{resultOf(block)}</pre>}
    {inspect !== undefined && <button type="button" onClick={inspect}>在轨迹中检查</button>}
  </details>;
}

/** Register only official DSH surfaces; the split bridge never replaces Chat. */
interface ConfigFormsService {
  get(entryId: string): WelcomeConfigForm;
}

export function apply(context: ClientContext): void {
  const welcomeController = new WelcomeGuideController();
  setWelcomeGuideController(welcomeController);
  void context.inject(["configForms"], (child) => {
    const configForms = child.get("configForms") as ConfigFormsService | undefined;
    if (configForms === undefined) return;
    const form = configForms.get("oh-story");
    child.effect(() => welcomeController.connectForm(form));
  });
  context.slots.inject("plugins.bundle.config", () => context.slots.register({
    name: "plugins.bundle.config",
    key: "@dsh-miaowu/dsh"
  }, ({ view }) => <><OnceWorkbenchStylesheet /><OhStoryPluginConfig view={view} controller={welcomeController} /></>));
  context.slots.inject("conversation.hero.frame", () => context.slots.register({
    name: "conversation.hero.frame",
    id: "oh-story-welcome"
  }, HeroWelcomeFrame));
  registerClientFeatures();
  registerSettingsFeature();
  context.slots.inject("shell.overlay", () => {
    const disposeSeat = context.slots.register({
      name: "shell.overlay",
      id: "oh-story-workspace",
      order: -100,
      children: { "oh-story.workspace": { kind: "single", scope: "session" } }
    }, WorkbenchSeat);
    const disposeWorkbench = context.slots.register({
      name: "oh-story.workspace",
      store: createWorkbenchStore,
      inject: (sessionId) => {
        const binding = (context.sessions as unknown as ISessions).binding(sessionId);
        const conversation = binding?.ctx.get("conversation");
        if (binding === undefined || conversation === undefined) {
          return {
            sendProductionPrompt: () => Promise.reject(new Error("DSH 会话当前不可用。")),
            focusProductionChat: () => false,
            cancelProduction: () => Promise.reject(new Error("DSH 会话当前不可用。")),
            removeQueuedProduction: () => Promise.reject(new Error("DSH 会话当前不可用。"))
          };
        }
        return {
          sendProductionPrompt: (prompt: string) => conversation.send(prompt),
          focusProductionChat: (prompt?: string) => {
            return focusChatContext(conversation.input, binding, prompt);
          },
          cancelProduction: () => conversation.cancel(),
          removeQueuedProduction: (itemId: string) => conversation.updateQueue(itemId as Parameters<IConversation["updateQueue"]>[0], { kind: "remove" })
        };
      }
    }, CreativeSplitBridge);
    return [disposeSeat, disposeWorkbench];
  });
  context.slots.inject("tool.call.toolview", () => context.slots.register({
    name: "tool.call.toolview",
    key: "oh_story_role"
  }, RoleToolView));
  context.slots.inject("tool.call.toolview", () => context.slots.register({
    name: "tool.call.toolview",
    key: OH_STORY_PRODUCTION_TOOL_NAME
  }, ProductionToolView));
  context.slots.inject("tool.call.toolview", () => context.slots.register({
    name: "tool.call.toolview",
    key: OH_STORY_COMFYUI_TOOL_NAME,
    inject: (sessionId) => ({ sessionId })
  }, ComfyuiToolView));
}
