import { useSyncExternalStore } from "react";
import type { WorkbenchMode } from "./file-activity.js";
import { workbenchPreferenceStorage } from "./workbench-presence.js";
import { createWorkbenchModesStore, resolveVisibleWorkbench } from "./workbench-settings.js";

/**
 * 工作台页卡开关的唯一实例:bridge 用它推导当前工作台,设置面板用它写入,
 * 各 Studio 工具栏用它渲染页卡。页面级单例,避免每个组件各存一份快照。
 */
export const workbenchModesStore = createWorkbenchModesStore(workbenchPreferenceStorage());

export function useWorkbenchModes(cwd: string | undefined): readonly WorkbenchMode[] {
  return useSyncExternalStore(
    (notify) => workbenchModesStore.subscribe(cwd, notify),
    () => workbenchModesStore.get(cwd),
    () => workbenchModesStore.get(cwd)
  );
}

export { resolveVisibleWorkbench };
