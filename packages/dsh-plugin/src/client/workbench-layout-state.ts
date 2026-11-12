// 从 creative-workbench.tsx 原样迁移的布局恢复/持久化层
// (签名、注释、逻辑逐字保持,仅调整 import 来源并把组件局部变量改为 hook 参数)。
import { useCallback, useEffect, useRef } from "react";
import {
  readWorkbenchLayoutRaw,
  workbenchPreferenceStorage,
  writeWorkbenchLayoutRaw,
  type WorkbenchPreference
} from "./workbench-presence.js";
import { isLayoutRecord } from "./workbench-ui.js";
import { clampFloatGeometry, defaultFloatGeometry, type FloatGeometry, type PartialFloatGeometry } from "./layout/free-window.js";
import {
  defaultSplitTree,
  sanitizeSplit
} from "./layout/split-tree.js";
import { settingsBridge } from "./layout/layout-settings.js";
import type { WorkbenchSlotProps } from "./workbench-bridge.js";

export interface WorkbenchLayoutParams {
  readonly useStore: WorkbenchSlotProps["useStore"];
  readonly actions: WorkbenchSlotProps["actions"];
  readonly sessionId: string;
  readonly open: boolean;
  readonly applyWorkbenchPreference: (preference: WorkbenchPreference) => void;
  readonly cwd: string | undefined;
}

/**
 * Phase C layout restore (session isolated) + debounced persist. The DSH
 * Session Store is not persisted, so localStorage stays the authority and
 * the store mirrors it for this session.
 */
export function useWorkbenchLayout({ useStore, actions, sessionId, open, applyWorkbenchPreference, cwd }: WorkbenchLayoutParams) {
  const splitTree = useStore((memory) => memory.splitTree);
  const floats = useStore((memory) => memory.floats);
  const { setSplitTree, setFloats, setFloat } = actions;
  const appliedLayoutSession = useRef<string>();
  useEffect(() => {
    if (appliedLayoutSession.current === sessionId) return;
    appliedLayoutSession.current = sessionId;
    const raw = readWorkbenchLayoutRaw(workbenchPreferenceStorage(), sessionId);
    if (raw === undefined) {
      setSplitTree(defaultSplitTree());
      setFloats({});
      return;
    }
    try {
      const parsed = JSON.parse(raw) as { readonly split?: unknown; readonly floats?: Readonly<Record<string, unknown>> };
      setSplitTree(sanitizeSplit(parsed.split));
      const view = { width: globalThis.innerWidth, height: globalThis.innerHeight };
      const entries = isLayoutRecord(parsed.floats) ? parsed.floats : {};
      const next: Record<string, FloatGeometry> = {};
      for (const [panelId, geometry] of Object.entries(entries)) {
        if (!isLayoutRecord(geometry)) continue;
        const partial: PartialFloatGeometry = {
          x: typeof geometry.x === "number" ? geometry.x : undefined,
          y: typeof geometry.y === "number" ? geometry.y : undefined,
          width: typeof geometry.width === "number" ? geometry.width : undefined,
          height: typeof geometry.height === "number" ? geometry.height : undefined
        };
        next[panelId] = clampFloatGeometry(partial, view);
      }
      setFloats(next);
    } catch {
      setSplitTree(defaultSplitTree());
      setFloats({});
    }
  }, [sessionId, setFloats, setSplitTree]);

  const persistTimer = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (appliedLayoutSession.current !== sessionId) return;
    globalThis.clearTimeout(persistTimer.current);
    persistTimer.current = globalThis.setTimeout(() => {
      writeWorkbenchLayoutRaw(workbenchPreferenceStorage(), sessionId, JSON.stringify({ split: splitTree, floats }));
    }, 200);
    return () => { globalThis.clearTimeout(persistTimer.current); };
  }, [sessionId, splitTree, floats]);

  const resetLayout = useCallback(() => {
    setSplitTree(defaultSplitTree());
    setFloats({});
  }, [setFloats, setSplitTree]);

  const toggleStudioFloat = useCallback((panelId: string) => {
    const current = floats[panelId];
    setFloat(panelId, current === undefined
      ? defaultFloatGeometry({ width: globalThis.innerWidth, height: globalThis.innerHeight })
      : undefined);
  }, [floats, setFloat]);

  useEffect(() => {
    settingsBridge.current = {
      layoutReset: resetLayout,
      workbenchOpen: open,
      onWorkbenchPreference: applyWorkbenchPreference,
      cwd
    };
  });

  return { splitTree, floats, setSplitTree, toggleStudioFloat };
}
