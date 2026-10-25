import { useCallback, useEffect, useRef, useState } from "react";
import type {
  FleetOverview,
  FleetWorkspaceSkip,
  FleetWorkspaceStatus,
  FleetWorkspaceSummary,
} from "../../services/fleet-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import styles from "./fleet-feature.css?inline";

/**
 * 「书库总览」面板:跨项目只读汇总。
 *
 * 数据由宿主的 workspaceRegistry 与各工作区已知元数据组成；面板只展示，
 * 不提供写入、不做跨工作区跳转，也不渲染任何绝对路径。
 */

const STATUS_LABELS: Readonly<Record<FleetWorkspaceStatus, string>> = {
  // status=ok 只表示元数据可读，不代表没有风险（可能仍带 P1 issue），所以不写“正常”。
  ok: "可读",
  partial: "部分可读",
  unreadable: "不可读",
};

const STATUS_GROUPS: readonly { readonly status: FleetWorkspaceStatus; readonly label: string }[] = [
  { status: "ok", label: "可读" },
  { status: "partial", label: "部分可读" },
  { status: "unreadable", label: "不可读" },
];

const SKIP_REASONS: Readonly<Record<FleetWorkspaceSkip["reason"], string>> = {
  timeout: "扫描超时",
  limit: "超过工作区数量上限",
  unreadable: "根目录不可读",
  "no-registry": "没有工作区注册表",
};

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

function backupLabel(summary: FleetWorkspaceSummary): string {
  if (summary.backupAgeDays === null || summary.lastBackupAt === null) return "从未备份";
  if (summary.backupAgeDays === 0) return "今天";
  return `${String(summary.backupAgeDays)} 天前`;
}

function trackingLabel(summary: FleetWorkspaceSummary): string {
  if (summary.issues.some((issue) => issue.id === "tracking-invalid")) return "损坏";
  return summary.tracking ? "已建立" : "缺失";
}

function refreshLabel(nextRefreshAt: number): string {
  return new Date(nextRefreshAt).toISOString();
}

export interface FleetViewProps {
  readonly overview: FleetOverview;
  readonly busy: boolean;
  readonly onRefresh: () => void;
  readonly error?: string | undefined;
}

function WorkspaceCard({ summary }: { readonly summary: FleetWorkspaceSummary }): JSX.Element {
  return <article className="oh-fleet-card" data-status={summary.status}>
    <header className="oh-fleet-card-head">
      <span className="oh-fleet-badge" data-status={summary.status}>{STATUS_LABELS[summary.status]}</span>
      <h4 className="oh-fleet-card-title">{summary.title}</h4>
      <span className="oh-fleet-root">根目录：{summary.rootLabel}</span>
    </header>
    <dl className="oh-fleet-metrics">
      <div className="oh-fleet-metric"><dt>作品</dt><dd>{summary.books}</dd></div>
      <div className="oh-fleet-metric"><dt>章节</dt><dd>{summary.chapters}</dd></div>
      <div className="oh-fleet-metric"><dt>最近备份</dt><dd>{backupLabel(summary)}（{summary.backupCount} 份）</dd></div>
      <div className="oh-fleet-metric"><dt>暂停任务</dt><dd>{summary.pausedRuns}</dd></div>
      <div className="oh-fleet-metric"><dt>待确认候选</dt><dd>{summary.pendingCandidates}</dd></div>
      <div className="oh-fleet-metric"><dt>检索索引</dt><dd>{summary.searchIndex ? "有" : "无"}</dd></div>
      <div className="oh-fleet-metric"><dt>追踪</dt><dd>{trackingLabel(summary)}</dd></div>
    </dl>
    {summary.issues.length === 0
      ? <p className="oh-fleet-clear">没有发现风险。</p>
      : <ul className="oh-fleet-issues" aria-label={`${summary.title} 的风险`}>
        {summary.issues.map((issue) => <li className="oh-fleet-issue" key={issue.id} data-level={issue.level}>
          <span className="oh-fleet-issue-level">{issue.level}</span>
          <span className="oh-fleet-issue-title">{issue.title}</span>
          <span className="oh-fleet-issue-detail">{issue.detail}</span>
        </li>)}
      </ul>}
    {summary.skipped.length > 0
      ? <p className="oh-fleet-skipped">未读取：{summary.skipped.join("、")}</p>
      : null}
  </article>;
}

/** 纯展示组件：只吃 props，可在 SSR/测试里直接渲染。 */
export function FleetView({ overview, busy, onRefresh, error }: FleetViewProps): JSX.Element {
  return <div className="oh-fleet-body" aria-busy={busy}>
    <div className="oh-fleet-bar">
      <span className="oh-fleet-meta">
        更新于 {overview.generatedAt}{overview.stale ? " · 显示缓存" : ""}
      </span>
      <button type="button" className="oh-fleet-action" disabled={busy} onClick={onRefresh}>刷新</button>
    </div>
    {error !== undefined ? <p className="oh-fleet-error" role="alert">{error}</p> : null}
    {overview.stale && overview.nextRefreshAt !== null
      ? <p className="oh-fleet-notice">刷新过于频繁，当前显示缓存；下次刷新不早于 {refreshLabel(overview.nextRefreshAt)}。</p>
      : null}
    {!overview.supported
      ? <section className="oh-fleet-unsupported" aria-label="书库总览不可用">
        <h3 className="oh-fleet-group-title">书库总览不可用</h3>
        <p className="oh-fleet-error" role="alert">{overview.reason ?? "宿主没有提供跨工作区书架信息。"}</p>
        <p className="oh-fleet-hint">
          在宿主进程设置环境变量 <code>OH_STORY_FLEET_ROOTS</code>：多个绝对工作区根目录用系统路径分隔符分隔
          （Windows 为分号，macOS/Linux 为冒号）。插件只做只读扫描，不会修改这些目录。
        </p>
      </section>
      : <>
        <div className="oh-fleet-chips" role="group" aria-label="书库汇总">
          <span className="oh-fleet-chip">工作区 {overview.totals.workspaces}</span>
          <span className="oh-fleet-chip">作品 {overview.totals.books}</span>
          <span className="oh-fleet-chip">章节 {overview.totals.chapters}</span>
          <span className="oh-fleet-chip" data-kind="risk">风险 {overview.totals.issues}</span>
          <span className="oh-fleet-chip">暂停任务 {overview.totals.pausedRuns}</span>
          <span className="oh-fleet-chip">待确认候选 {overview.totals.pendingCandidates}</span>
        </div>
        {overview.reason !== undefined
          ? <p className="oh-fleet-notice">{overview.reason}</p>
          : null}
        <div className="oh-fleet-groups">
          {overview.workspaces.length === 0
            ? <p className="oh-fleet-empty">注册表里还没有工作区。</p>
            : STATUS_GROUPS.map((group) => {
              const summaries = overview.workspaces.filter((summary) => summary.status === group.status);
              if (summaries.length === 0) return null;
              return <section className="oh-fleet-group" data-group={group.status} key={group.status}>
                <h3 className="oh-fleet-group-title">{group.label}（{summaries.length}）</h3>
                {summaries.map((summary) => <WorkspaceCard key={summary.id} summary={summary} />)}
              </section>;
            })}
          {overview.skipped.length > 0
            ? <section className="oh-fleet-group" data-group="skipped">
              <h3 className="oh-fleet-group-title">跳过的工作区（{overview.skipped.length}）</h3>
              <ul className="oh-fleet-skip-list">
                {overview.skipped.map((skip, index) => <li key={`${skip.id}:${String(index)}`}>
                  {skip.title} · {SKIP_REASONS[skip.reason]}
                </li>)}
              </ul>
            </section>
            : null}
        </div>
      </>}
  </div>;
}

function FleetPanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [overview, setOverview] = useState<FleetOverview | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(true);
  // 并发守卫：刷新可能重叠，旧响应不能覆盖新数据；每次加载同时中止上一请求。
  const requestId = useRef(0);
  const abortRef = useRef<AbortController | undefined>(undefined);

  const load = useCallback(async (refresh: boolean): Promise<void> => {
    const id = ++requestId.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(
        endpoint(refresh ? "fleet/refresh" : "fleet", sessionId),
        refresh
          ? { method: "POST", signal: controller.signal }
          : { signal: controller.signal }
      );
      const payload = await jsonOrThrow<FleetOverview>(response);
      if (id !== requestId.current) return;
      setOverview(payload);
    } catch (failure) {
      if (id !== requestId.current) return;
      if (failure instanceof DOMException && failure.name === "AbortError") return;
      setError(failure instanceof Error ? failure.message : "书库总览读取失败。");
    } finally {
      if (id === requestId.current) setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load(false);
    return () => {
      // 卸载时让在途响应失效，避免 finally 再写已卸载组件的 state。
      requestId.current += 1;
      abortRef.current?.abort();
    };
  }, [load]);

  if (overview === undefined) {
    return <div className="oh-fleet-panel">
      <style>{styles}</style>
      <div className="oh-fleet-state">
        {error !== undefined
          ? <>
            <p className="oh-fleet-error" role="alert">{error}</p>
            <button type="button" className="oh-fleet-action" disabled={busy} onClick={() => { void load(false); }}>
              重试
            </button>
          </>
          : <p className="oh-fleet-meta">{busy ? "正在读取书库总览…" : "尚无书库数据。"}</p>}
      </div>
    </div>;
  }

  return <div className="oh-fleet-panel">
    <style>{styles}</style>
    <FleetView
      overview={overview}
      busy={busy}
      onRefresh={() => { void load(true); }}
      error={error}
    />
  </div>;
}

registerWorkbenchFeature({
  id: "fleet",
  label: "书库总览",
  icon: "📚",
  workbenches: ["story", "drama"],
  component: FleetPanel
});
