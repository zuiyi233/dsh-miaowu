import { useCallback, useEffect, useState } from "react";
import {
  SEMANTIC_REVIEW_ROUTES,
  type SemanticReviewFilter,
  type SemanticReviewFinding,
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

const STATUS_LABELS: Readonly<Record<string, string>> = {
  open: "待处理",
  regressed: "复发",
  fixed: "待验证",
  verified: "已修复",
  dismissed: "已忽略"
};

const FILTERS: readonly { readonly id: SemanticReviewFilter; readonly label: string }[] = [
  { id: "active", label: "待处理" },
  { id: "fixed", label: "待验证" },
  { id: "verified", label: "已修复" },
  { id: "dismissed", label: "已忽略" },
  { id: "all", label: "全部" }
];

export interface SemanticReviewViewProps {
  readonly payload: SemanticReviewListPayload;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly filter: SemanticReviewFilter;
  readonly onRefresh: () => void;
  readonly onFilter: (filter: SemanticReviewFilter) => void;
  readonly onDismiss: (record: SemanticReviewRecord, fingerprint: string) => void;
  readonly onRestore: (record: SemanticReviewRecord, fingerprint: string) => void;
  readonly onStageTask: (record: SemanticReviewRecord, fingerprint: string) => void;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

function matchesFilter(finding: SemanticReviewFinding, filter: SemanticReviewFilter): boolean {
  if (filter === "all") return true;
  if (filter === "active") return finding.status === "open" || finding.status === "regressed";
  return finding.status === filter;
}

function countFindings(payload: SemanticReviewListPayload, filter: SemanticReviewFilter): number {
  return payload.records.reduce(
    (sum, record) => sum + record.findings.filter((finding) => matchesFilter(finding, filter)).length,
    0
  );
}

/** 纯展示：finding 带生命周期，证据可定位、可忽略/恢复、可登记待改。 */
export function SemanticReviewView({
  payload,
  busy,
  error,
  notice,
  filter,
  onRefresh,
  onFilter,
  onDismiss,
  onRestore,
  onStageTask,
  onReveal
}: SemanticReviewViewProps): JSX.Element {
  const visible = payload.records
    .map((record) => ({ record, findings: record.findings.filter((finding) => matchesFilter(finding, filter)) }))
    .filter((entry) => entry.findings.length > 0);
  const total = visible.reduce((sum, entry) => sum + entry.findings.length, 0);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">语义审阅 · 当前 {String(total)} 条 · {payload.directory}</span>
      <div className="oh-diag-actions">
        {FILTERS.map((item) => <button
          type="button"
          className="oh-diag-action"
          data-active={filter === item.id ? "true" : "false"}
          key={item.id}
          onClick={() => { onFilter(item.id); }}
        >{item.label} {String(countFindings(payload, item.id))}</button>)}
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新读取</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {notice !== undefined ? <p className="oh-diag-notice">{notice}</p> : null}
    {visible.length === 0
      ? <div className="oh-diag-empty">
        <p>{payload.records.length === 0 ? "还没有语义审阅记录。" : "这个状态下没有记录。"}</p>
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
              data-status={finding.status}
              data-dismissed={finding.dismissed ? "true" : "false"}
              key={finding.fingerprint}
            >
              <div className="oh-semantic-finding-head">
                <span className="oh-semantic-level">{finding.level}</span>
                <span className="oh-semantic-category">{finding.category}</span>
                <span className="oh-semantic-status">{STATUS_LABELS[finding.status] ?? finding.status}</span>
                {finding.occurrences > 1 ? <span className="oh-semantic-occurrences">×{String(finding.occurrences)}</span> : null}
                {finding.anchorStatus === "moved" ? <span className="oh-semantic-anchor" data-tone="moved">证据已移动</span> : null}
                {finding.anchorStatus === "stale" ? <span className="oh-semantic-anchor" data-tone="stale">证据已失效</span> : null}
                <span className="oh-semantic-message">{finding.message}</span>
              </div>
              <blockquote className="oh-semantic-evidence">{finding.evidence}</blockquote>
              {finding.suggestion === undefined ? null : <p className="oh-semantic-suggestion">建议：{finding.suggestion}</p>}
              {finding.candidateId === undefined ? null : <p className="oh-diag-meta">已登记待改候选</p>}
              <div className="oh-diag-actions">
                {onReveal === undefined ? null : <button
                  type="button"
                  className="oh-diag-action"
                  onClick={() => { onReveal(finding.anchorPath ?? record.target, finding.line, 1); }}
                >定位第 {String(finding.line)} 行</button>}
                {finding.status === "dismissed"
                  ? <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { onRestore(record, finding.fingerprint); }}>恢复</button>
                  : null}
                {finding.status === "open" || finding.status === "regressed"
                  ? <>
                    <button
                      type="button"
                      className="oh-diag-action"
                      disabled={busy || finding.candidateId !== undefined}
                      onClick={() => { onStageTask(record, finding.fingerprint); }}
                    >{finding.candidateId === undefined ? "登记待改" : "已登记"}</button>
                    <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { onDismiss(record, finding.fingerprint); }}>忽略</button>
                  </>
                  : null}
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
  const [filter, setFilter] = useState<SemanticReviewFilter>("active");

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
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "登记待改失败。");
    } finally {
      setBusy(false);
    }
  }, [load, sessionId]);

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

  const restore = useCallback(async (record: SemanticReviewRecord, fingerprint: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(SEMANTIC_REVIEW_ROUTES.restore.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: record.kind, target: record.target, fingerprint, confirm: true })
      });
      await jsonOrThrow(response);
      setNotice("已恢复为待处理。");
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "恢复失败。");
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
        filter={filter}
        onRefresh={() => { void load(); }}
        onFilter={setFilter}
        onDismiss={(record, fingerprint) => { void dismiss(record, fingerprint); }}
        onRestore={(record, fingerprint) => { void restore(record, fingerprint); }}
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
