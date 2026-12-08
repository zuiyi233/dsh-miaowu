import { useCallback, useEffect, useState } from "react";
import { THREADS_ROUTES, type StoryThread, type ThreadStatus, type ThreadType, type ThreadsPayload } from "../../services/threads-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import threadStyles from "./threads-feature.css?inline";

const STYLES = `${diagStyles}\n${threadStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

const TYPE_LABELS: Readonly<Record<ThreadType, string>> = {
  suspense: "悬念",
  emotion: "情感",
  info: "信息",
  promise: "承诺"
};

const TYPE_ORDER: readonly ThreadType[] = ["suspense", "emotion", "info", "promise"];

const STATUS_LABELS: Readonly<Record<ThreadStatus, string>> = {
  open: "未关闭",
  closed: "已关闭",
  abandoned: "已搁置"
};

const FILTERS: readonly { readonly id: ThreadStatus | "all"; readonly label: string }[] = [
  { id: "open", label: "未关闭" },
  { id: "closed", label: "已关闭" },
  { id: "abandoned", label: "已搁置" },
  { id: "all", label: "全部" }
];

export interface ThreadsViewProps {
  readonly payload: ThreadsPayload | undefined;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly filter: ThreadStatus | "all";
  readonly onFilter: (filter: ThreadStatus | "all") => void;
  readonly onRefresh: () => void;
  readonly onClose: (id: string) => void;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

function grouped(items: readonly StoryThread[]): { type: ThreadType; items: readonly StoryThread[] }[] {
  return TYPE_ORDER
    .map((type) => ({ type, items: items.filter((item) => item.type === type) }))
    .filter((group) => group.items.length > 0);
}

/** 只读投影 + 作者关闭：伏笔来源于伏笔台账，其余来自 threads.json。 */
export function ThreadsView({
  payload,
  busy,
  error,
  notice,
  filter,
  onFilter,
  onRefresh,
  onClose,
  onReveal
}: ThreadsViewProps): JSX.Element {
  const items = payload === undefined
    ? []
    : payload.items.filter((item) => filter === "all" || item.status === filter);
  const groups = grouped(items);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        线索台账{payload === undefined ? "" : ` · 未关闭 ${String(payload.totals.open)} 条 · 共 ${String(payload.items.length)} 条`}
      </span>
      <div className="oh-diag-actions">
        {FILTERS.map((option) => <button
          type="button"
          className="oh-diag-action"
          data-active={filter === option.id ? "true" : "false"}
          key={option.id}
          onClick={() => { onFilter(option.id); }}
        >{option.label}</button>)}
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新读取</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {notice !== undefined ? <p className="oh-diag-notice">{notice}</p> : null}
    {payload === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在读取线索台账…" : "点「重新读取」加载线索台账。"}</p></div>
      : items.length === 0
        ? <div className="oh-diag-empty">
          <p>这个状态下没有线索。</p>
          <p className="oh-diag-meta">让模型读几章后用 <code>oh_story_threads</code> 的 submit 登记；伏笔会自动以只读方式出现在这里。</p>
        </div>
        : <div className="oh-thread-groups">
          {groups.map((group) => <section className="oh-thread-group" key={group.type}>
            <h3 className="oh-thread-heading">{TYPE_LABELS[group.type]} · {String(group.items.length)}</h3>
            <ul className="oh-thread-list">
              {group.items.map((item) => <li className="oh-thread-item" data-status={item.status} key={item.id}>
                <div className="oh-thread-item-head">
                  <span className="oh-thread-title">{item.title}</span>
                  <span className="oh-thread-badge" data-tone={item.status}>{STATUS_LABELS[item.status]}</span>
                  <span className="oh-thread-badge">{item.source === "foreshadow" ? "伏笔投影" : item.source === "manual" ? "手动" : "模型"}</span>
                  <span className="oh-thread-importance">重要度 {String(item.importance)}</span>
                </div>
                <p className="oh-thread-meta">
                  {item.openedChapter === undefined ? "" : `起于 ${item.openedChapter}`}
                  {item.plannedCloseChapter === undefined ? "" : ` · 计划 ${item.plannedCloseChapter} 回收`}
                  {item.closedChapter === undefined ? "" : ` · 关闭于 ${item.closedChapter}`}
                </p>
                {item.description === undefined ? null : <p className="oh-thread-detail">{item.description}</p>}
                {item.evidence.length === 0 ? null : <ul className="oh-thread-evidence">
                  {item.evidence.map((evidence) => <li key={`${evidence.path}:${String(evidence.line)}:${evidence.quote}`}>
                    <span className="oh-thread-quote">{evidence.quote === "" ? evidence.path : evidence.quote}</span>
                    {evidence.status === "moved" ? <span className="oh-thread-anchor" data-tone="moved">证据已移动</span> : null}
                    {evidence.status === "stale" ? <span className="oh-thread-anchor" data-tone="stale">证据已失效</span> : null}
                    {onReveal === undefined ? null : <button
                      type="button"
                      className="oh-diag-action"
                      onClick={() => { onReveal(evidence.resolvedPath ?? evidence.path, evidence.line, 1); }}
                    >定位第 {String(evidence.line)} 行</button>}
                  </li>)}
                </ul>}
                <div className="oh-diag-actions">
                  {item.status !== "open" || item.readOnly === true
                    ? null
                    : <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { onClose(item.id); }}>关闭线索</button>}
                  {item.readOnly === true ? <span className="oh-diag-meta">伏笔状态请到伏笔面板修改</span> : null}
                </div>
              </li>)}
            </ul>
          </section>)}
        </div>}
  </div>;
}

function ThreadsPanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [payload, setPayload] = useState<ThreadsPayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [filter, setFilter] = useState<ThreadStatus | "all">("open");

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(THREADS_ROUTES.list.replace(/^\/oh-story\//u, ""), sessionId));
      setPayload(await jsonOrThrow<ThreadsPayload>(response));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取线索台账失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  const close = useCallback(async (id: string) => {
    if (!window.confirm("确认关闭这条线索？关闭只改台账，不改正文。")) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(THREADS_ROUTES.close.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, confirm: true })
      });
      await jsonOrThrow(response);
      setNotice("已关闭该条线索。");
      await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "关闭线索失败。");
    } finally {
      setBusy(false);
    }
  }, [load, sessionId]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    <ThreadsView
      payload={payload}
      busy={busy}
      error={error}
      notice={notice}
      filter={filter}
      onFilter={setFilter}
      onRefresh={() => { void load(); }}
      onClose={(id) => { void close(id); }}
      onReveal={onReveal}
    />
  </div>;
}

registerWorkbenchFeature({
  id: "threads",
  label: "线索台账",
  icon: "🧵",
  workbenches: ["story"],
  component: ThreadsPanel
});
