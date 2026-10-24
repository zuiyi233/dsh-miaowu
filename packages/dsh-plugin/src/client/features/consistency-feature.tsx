import { registerWorkbenchFeature } from "./registry.js";

function ConsistencyPanel() {
  return <div className="oh-diag-panel">
    <p className="oh-diag-meta">一致性检查尚未启用。</p>
  </div>;
}

registerWorkbenchFeature({
  id: "consistency",
  label: "一致性",
  icon: "🔎",
  workbenches: ["story"],
  component: ConsistencyPanel
});
