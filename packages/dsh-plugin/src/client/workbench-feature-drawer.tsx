// 从 creative-workbench.tsx 原样迁移的功能面板抽屉
// (签名、注释、逻辑逐字保持,仅调整 import 来源并把组件局部变量改为 props)。
import { defaultFloatGeometry, FreeWindow, type FloatGeometry } from "./layout/free-window.js";
import type { WorkbenchFeature } from "./features/registry.js";
import type { WorkspacePayload } from "./workbench-state.js";

export interface WorkbenchFeatureDrawerProps {
  readonly featurePane: string | undefined;
  readonly featureList: readonly WorkbenchFeature[];
  readonly floats: Record<string, FloatGeometry>;
  readonly sessionId: string;
  readonly workspace: WorkspacePayload | undefined;
  readonly selected: string | undefined;
  readonly revealFeatureTarget: (path: string, line: number, offset: number) => void;
  readonly setFloat: (panelId: string, geometry: FloatGeometry | undefined) => void;
  readonly setFeaturePane: (pane: string | undefined) => void;
}

/** 激活的 feature 面板:抽屉常驻或拖出为浮窗(原 creative-workbench 内联 IIFE 原样迁移)。 */
export function WorkbenchFeatureDrawer({
  featurePane,
  featureList,
  floats,
  sessionId,
  workspace,
  selected,
  revealFeatureTarget,
  setFloat,
  setFeaturePane
}: WorkbenchFeatureDrawerProps) {
  const feature = featureList.find((value) => value.id === featurePane);
  if (feature === undefined) return null;
  const Panel = feature.component;
  const panel = <Panel sessionId={sessionId} workspace={workspace} selected={selected} onReveal={revealFeatureTarget} onClose={() => { setFeaturePane(undefined); }} />;
  const geometry = floats[feature.id];
  if (geometry !== undefined) {
    return <FreeWindow
      panelId={feature.id}
      title={feature.label}
      geometry={geometry}
      onMove={(panelId, next) => { setFloat(panelId, next); }}
      onDock={(panelId) => { setFloat(panelId, undefined); }}
    >{panel}</FreeWindow>;
  }
  return <aside className="oh-feature-drawer" role="complementary" aria-label={feature.label}>
    <header className="oh-feature-drawer-header">
      <strong><span aria-hidden>{feature.icon}</span> {feature.label}</strong>
      <span className="oh-feature-drawer-actions">
        <button type="button" title="拖出为浮窗" aria-label={`将${feature.label}拖出为浮窗`} onClick={() => {
          setFloat(feature.id, defaultFloatGeometry({ width: globalThis.innerWidth, height: globalThis.innerHeight }));
        }}>⧉</button>
        <button type="button" title="关闭" aria-label={`关闭 ${feature.label}`} onClick={() => { setFeaturePane(undefined); }}>×</button>
      </span>
    </header>
    <div className="oh-feature-drawer-body">{panel}</div>
  </aside>;
}
