import { useCallback, useEffect, useState } from "react";
import {
  SEMANTIC_REVIEW_ROUTES,
  type SemanticReviewListPayload,
  type SemanticReviewRecord
} from "../../services/semantic-review-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import reviewStyles from "./semantic-review-feature.css?inline";

const STYLES = `${diagStyles}\n${reviewStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

const KIND_LABELS: Readonly<Record<string, string>> = {
  consistency: "一致性复核",
  blueprint: "蓝图校验"
};

export interface SemanticReviewViewProps {
  readonly payload: SemanticReviewListPayload;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly showDismissed: boolean;
  readonly onRefresh: () => void;
  readonly onToggleDismissed: () => void;
  readonly onDismiss: (record: SemanticReviewRecord, fingerprint: string) => void;
  readonly onStageTask: (record: SemanticReviewRecord, fingerprint: string) => void;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

function activeFindings(record: SemanticReviewRecord, showDismissed: boolean): SemanticReviewRecord["findings"] {
  return showDismissed ? record.findings : record.findings.filter((finding) => !finding.dismissed);
}

/** 纯展示：模型提交的语义 findings，证据可定位、可逐条忽略。 */
export function SemanticReviewView({
  payload,
  busy,
  error,
  notice,
  showDismissed,
  onRefresh,
  onToggleDismissed,
  onDismiss,
  onStageTask,
  onReveal
}: SemanticReviewViewProps): JSX.Element {
  const visible = payload.records
    .map((record) => ({ record, findings: activeFindings(record, showDismissed) }))
    .filter((entry) => entry.findings.length > 0);
  const total = visible.reduce((sum, entry) => sum + entry.findings.length, 0);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">语义审阅 · {String(total)} 条 · {payload.directory}</span>
      <div className="oh-diag-actions">
        <button type="button" className="oh-diag-action" onClick={onToggleDismissed}>
          {showDismissed ? "隐藏已忽略" : "显示已忽略"}
        </button>
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新读取</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {notice !== undefined ? <p className="oh-diag-notice">{notice}</p> : null}
    {visible.length === 0
      ? <div className="oh-diag-empty">
        <p>还没有语义审阅记录。</p>
        <p className="oh-diag-meta">
          在对话里用 <code>oh_story_semantic_review</code> 的 prepare/submit（一致性或蓝图），结果会写到 {payload.directory}/。
        </p>
      </div>
      : <div className="oh-semantic-list">
        {visible.map(({ record, findings }) => <section className="oh-semantic-record" key={`${record.kind}:${record.target}`}>
          <header className="oh-semantic-head">
            <div>
              <h3 className="oh-semantic-title">{KIND_LABELS[record.kind] ?? record.kind} · {record.target}</h3>
              <p className="oh-diag-meta">提交于 {record.submittedAt}</p>
            </div>
            {onReveal === undefined ? null : <button
              type="button"
              className="oh-diag-action"
              onClick={() => { onReveal(record.target, 1, 1); }}
            >打开目标</button>}
          </header>
          <ul className="oh-semantic-findings">
            {findings.map((finding) => <li
              className="oh-semantic-finding"
              data-level={finding.level}
              data-dismissed={finding.dismissed ? "true" : "false"}
              key={finding.fingerprint}
            >
              <div className="oh-semantic-finding-head">
                <span className="oh-semantic-level">{finding.level}</span>
                <span className="oh-semantic-category">{finding.category}</span>
                <span className="oh-semantic-message">{finding.message}</span>
              </div>
              <blockquote className="oh-semantic-evidence">{finding.evidence}</blockquote>
              {finding.suggestion === undefined ? null : <p className="oh-semantic-suggestion">建议：{finding.suggestion}</p>}
              <div className="oh-diag-actions">
                {onReveal === undefined ? null : <button
                  type="button"
                  className="oh-diag-action"
                  onClick={() => { onReveal(record.target, finding.line, 1); }}
                >定位第 {String(finding.line)} 行</button>}
                {finding.dismissed
                  ? null
                  : <>
                    <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { onStageTask(record, finding.fingerprint); }}>登记待改</button>
                    <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { onDismiss(record, finding.fingerprint); }}>忽略</button>
                  </>}
              </div>
            </li>)}
          </ul>
        </section>)}
      </div>}
  </div>;
}

function SemanticReviewPanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [payload, setPayload] = useState<SemanticReviewListPayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [showDismissed, setShowDismissed] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(SEMANTIC_REVIEW_ROUTES.list.replace(/^\/oh-story\//u, ""), sessionId));
      const result = await jsonOrThrow<SemanticReviewListPayload>(response);
      setPayload(result);
      setNotice(result.records.length === 0 ? "暂无审阅记录。" : undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取语义审阅记录失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const stageTask = useCallback(async (record: SemanticReviewRecord, fingerprint: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(SEMANTIC_REVIEW_ROUTES.task.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: record.kind, target: record.target, fingerprint, confirm: true })
      });
      await jsonOrThrow(response);
      setNotice("已登记到任务与候选，等作者确认后应用。");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "登记待改失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  const dismiss = useCallback(async (record: SemanticReviewRecord, fingerprint: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(SEMANTIC_REVIEW_ROUTES.dismiss.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: record.kind, target: record.target, fingerprint, confirm: true })
      });
      await jsonOrThrow(response);
      setNotice("已忽略该条。");
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "忽略失败。");
    } finally {
      setBusy(false);
    }
  }, [load, sessionId]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    {payload === undefined
      ? <div className="oh-diag-state">
        {error === undefined
          ? <p className="oh-diag-meta">{busy ? "正在读取…" : "点「重新读取」加载语义审阅记录。"}</p>
          : <>
            <p className="oh-diag-error" role="alert">{error}</p>
            <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { void load(); }}>重试</button>
          </>}
      </div>
      : <SemanticReviewView
        payload={payload}
        busy={busy}
        error={error}
        notice={notice}
        showDismissed={showDismissed}
        onRefresh={() => { void load(); }}
        onToggleDismissed={() => { setShowDismissed((current) => !current); }}
        onDismiss={(record, fingerprint) => { void dismiss(record, fingerprint); }}
        onStageTask={(record, fingerprint) => { void stageTask(record, fingerprint); }}
        onReveal={onReveal}
      />}
  </div>;
}

registerWorkbenchFeature({
  id: "semantic-review",
  label: "语义审阅",
  icon: "🔎",
  workbenches: ["story"],
  component: SemanticReviewPanel
});
