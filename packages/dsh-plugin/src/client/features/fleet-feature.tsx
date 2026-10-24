import { registerWorkbenchFeature } from "./registry.js";

function FleetPanel() {
  return <div className="oh-diag-panel">
    <p className="oh-diag-meta">书库总览尚未启用。</p>
  </div>;
}

registerWorkbenchFeature({
  id: "fleet",
  label: "书库总览",
  icon: "📚",
  workbenches: ["story", "drama"],
  component: FleetPanel
});
