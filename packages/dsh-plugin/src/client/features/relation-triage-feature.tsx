import { useCallback, useEffect, useState } from "react";
import {
  RELATION_TRIAGE_ROUTES,
  TRIAGE_SEVERITIES,
  type RelationTriageItem,
  type RelationTriagePayload,
  type TriageSeverity
} from "../../services/relation-triage-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import triageStyles from "./relation-triage-feature.css?inline";

const STYLES = `${diagStyles}\n${triageStyles}`;
const LAST_SEEN_KEY = "oh-story.triage.lastSeen";

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

const KIND_LABELS: Readonly<Record<string, string>> = {
  "finding-open": "待处理",
  "finding-regressed": "复发",
  "anchor-stale": "证据失效",
  "foreshadow-overdue": "伏笔逾期",
  "thread-overdue": "线索逾期",
  "benchmark-stale": "对标过期",
  "candidate-dangling": "候选悬空",
  "pipeline-open": "收尾未闭环"
};

export interface RelationTriageViewProps {
  readonly payload: RelationTriagePayload | undefined;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly filter: TriageSeverity | "all";
  readonly digest: number | null;
  readonly onFilter: (filter: TriageSeverity | "all") => void;
  readonly onRefresh: () => void;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

function percent(onTime: number, late: number): string {
  const total = onTime + late;
  if (total === 0) return "—";
  return `${String(Math.round((onTime / total) * 100))}%`;
}

function kindLabel(item: RelationTriageItem): string {
  return KIND_LABELS[item.kind] ?? item.kind;
}

/** 只读体检：先看 P0/P1，再看指标；每条都能跳回证据。 */
export function RelationTriageView({
  payload,
  busy,
  error,
  filter,
  digest,
  onFilter,
  onRefresh,
  onReveal
}: RelationTriageViewProps): JSX.Element {
  const items = payload === undefined
    ? []
    : payload.items.filter((item) => filter === "all" || item.severity === filter);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        关联体检{payload === undefined ? "" : ` · ${String(payload.items.length)} 条 · ${payload.generatedAt}`}
      </span>
      <div className="oh-diag-actions">
        <button
          type="button"
          className="oh-diag-action"
          data-active={filter === "all" ? "true" : "false"}
          onClick={() => { onFilter("all"); }}
        >全部 {payload === undefined ? "" : String(payload.items.length)}</button>
        {TRIAGE_SEVERITIES.map((severity) => <button
          type="button"
          className="oh-diag-action"
          data-active={filter === severity ? "true" : "false"}
          key={severity}
          onClick={() => { onFilter(severity); }}
        >{severity} {payload === undefined ? "" : String(payload.totals[severity])}</button>)}
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新读取</button>
      </div>
    </div>
    {digest !== null ? <p className="oh-diag-notice">自上次查看以来：{String(digest)} 条新信号。</p> : null}
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {payload === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在体检…" : "点「重新读取」运行关联体检。"}</p></div>
      : items.length === 0
        ? <div className="oh-diag-empty">
          <p>这个严重度下没有待处理信号。</p>
          <p className="oh-diag-meta">体检只读汇总；先处理 P0/P1，再看指标。</p>
        </div>
        : <ul className="oh-triage-list">
          {items.map((item) => <li className="oh-triage-item" data-severity={item.severity} key={item.id}>
            <div className="oh-triage-head">
              <span className="oh-triage-severity">{item.severity}</span>
              <span className="oh-triage-kind">{kindLabel(item)}</span>
              <span className="oh-triage-title">{item.title}</span>
              {item.ageDays > 0 ? <span className="oh-triage-age">{String(item.ageDays)} 天</span> : null}
            </div>
            <p className="oh-triage-detail">{item.detail}</p>
            <div className="oh-diag-actions">
              {item.book === undefined ? null : <span className="oh-diag-meta">{item.book}</span>}
              {onReveal === undefined || item.path === undefined
                ? null
                : <button
                  type="button"
                  className="oh-diag-action"
                  onClick={() => { onReveal(item.path!, item.line ?? 1, 1); }}
                >定位</button>}
            </div>
          </li>)}
        </ul>}
    {payload === undefined ? null : <section className="oh-triage-metrics">
      <h3 className="oh-triage-heading">闭环度量</h3>
      <div className="oh-triage-metric-grid">
        <span>finding 总数</span><span>{String(payload.metrics.findings.total)}</span>
        <span>待处理 / 复发</span><span>{String(payload.metrics.findings.open)} / {String(payload.metrics.findings.regressed)}</span>
        <span>待验证 / 已修复</span><span>{String(payload.metrics.findings.fixed)} / {String(payload.metrics.findings.verified)}</span>
        <span>线索未关闭 / 已关闭</span><span>{String(payload.metrics.threads.open)} / {String(payload.metrics.threads.closed)}</span>
        <span>线索按期关闭率</span><span>{percent(payload.metrics.threads.closedOnTime, payload.metrics.threads.closedLate)}</span>
        <span>语义候选 待确认 / 已应用</span><span>{String(payload.metrics.candidates.semanticFixProposed)} / {String(payload.metrics.candidates.semanticFixApplied)}</span>
        <span>过期对标</span><span>{String(payload.metrics.benchmarks.stale)}</span>
      </div>
    </section>}
  </div>;
}

function RelationTriagePanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [payload, setPayload] = useState<RelationTriagePayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [filter, setFilter] = useState<TriageSeverity | "all">("all");
  const [digest, setDigest] = useState<number | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(RELATION_TRIAGE_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId));
      const next = await jsonOrThrow<RelationTriagePayload>(response);
      const raw = window.localStorage.getItem(LAST_SEEN_KEY);
      const lastSeen = raw === null ? null : Number(raw);
      setDigest(lastSeen === null || !Number.isFinite(lastSeen)
        ? null
        : next.items.filter((item) => Date.parse(item.at) > lastSeen).length);
      setPayload(next);
      window.localStorage.setItem(LAST_SEEN_KEY, String(Date.now()));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "运行关联体检失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    <RelationTriageView
      payload={payload}
      busy={busy}
      error={error}
      filter={filter}
      digest={digest}
      onFilter={setFilter}
      onRefresh={() => { void load(); }}
      onReveal={onReveal}
    />
  </div>;
}

registerWorkbenchFeature({
  id: "relation-triage",
  label: "关联体检",
  icon: "📋",
  workbenches: ["story"],
  component: RelationTriagePanel
});
