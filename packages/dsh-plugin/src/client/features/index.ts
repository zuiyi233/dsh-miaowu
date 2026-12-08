// Feature panels register themselves through the workbench feature registry as an import
// side effect. `registerClientFeatures` is called from the client entry so module
// evaluation is explicit even under tree shaking.
import "./history-feature.js";
import "./search-feature.js";
import "./analysis-feature.js";
import "./tasks-feature.js";
import "./backup-feature.js";
import "./foreshadows-feature.js";
import "./bookshelf-feature.js";
import "./diagnostics-feature.js";
import "./continuity-feature.js";
import "./audiobook-feature.js";
import "./fleet-feature.js";
import "./consistency-feature.js";
import "./benchmark-feature.js";
import "./semantic-review-feature.js";
import "./creative-index-feature.js";
import "./chapter-relations-feature.js";
import "./threads-feature.js";
import "./relation-triage-feature.js";
import "./state-ledger-feature.js";
import "./delivery-feature.js";
import "./book-gate-feature.js";
import "./cross-book-feature.js";
import "./retention-feature.js";
import "./book-plan-feature.js";
import "./revisions-feature.js";
import "./review-pipeline-feature.js";
import "./vault-feature.js";

export function registerClientFeatures(): void {
  // Feature modules above register themselves on import; nothing else to mount here.
}