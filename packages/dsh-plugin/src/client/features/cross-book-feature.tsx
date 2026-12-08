import { useCallback, useEffect, useState } from "react";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";

const STYLES = diagStyles;
const ROUTE = "/oh-story/state-ledger/cross-book";

interface CrossBookOverview {
  readonly books: readonly { readonly book: string; readonly entities: number; readonly relations: number; readonly events: number }[];
  readonly shared: readonly { readonly name: string; readonly conflict: boolean; readonly books: readonly { readonly book: string; readonly status: string }[] }[];
}

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

export function CrossBookView({ overview, busy, error, onRefresh }: {
  readonly overview: CrossBookOverview | undefined;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly onRefresh: () => void;
}): JSX.Element {
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">跨书总览{overview === undefined ? "" : ` · ${String(overview.books.length)} 本 · ${String(overview.shared.length)} 个跨书实体`}</span>
      <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>刷新</button>
    </div>
    {error === undefined ? null : <p className="oh-diag-error" role="alert">{error}</p>}
    {overview === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在汇总…" : "点「刷新」读取各书台账。"}</p></div>
      : overview.books.length === 0
        ? <div className="oh-diag-empty"><p>还没有带台账的书。</p></div>
        : <>
          <div className="oh-diag-groups"><section className="oh-diag-group"><h3 className="oh-diag-group-title">跨书同名实体</h3>
            {overview.shared.length === 0 ? <p className="oh-consistency-empty">没有同名实体。</p> : <ul className="oh-state-list">
              {overview.shared.map((item) => <li key={item.name} data-status={item.conflict ? "archived" : "active"}>
                <span className="oh-state-name">{item.name}</span>
                {item.conflict ? <span className="oh-state-badge">状态冲突</span> : null}
                <span className="oh-diag-meta">{item.books.map((book) => `${book.book}（${book.status}）`).join(" · ")}</span>
              </li>)}
            </ul>}
          </section></div>
          <details className="oh-state-history"><summary>各书台账 · {String(overview.books.length)}</summary>
            <ul>{overview.books.map((book) => <li key={book.book}><span className="oh-state-name">{book.book}</span><span className="oh-diag-meta">实体 {String(book.entities)} / 关系 {String(book.relations)} / 事件 {String(book.events)}</span></li>)}</ul>
          </details>
        </>}
  </div>;
}

function CrossBookPanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [overview, setOverview] = useState<CrossBookOverview | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const load = useCallback(async () => {
    setBusy(true); setError(undefined);
    try { setOverview(await jsonOrThrow<CrossBookOverview>(await fetch(endpoint(ROUTE.replace(/^\/oh-story\//u, ""), sessionId)))); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "跨书总览失败。"); }
    finally { setBusy(false); }
  }, [sessionId]);
  useEffect(() => { void load(); }, [load]);
  return <div className="oh-diag-panel"><style>{STYLES}</style><CrossBookView overview={overview} busy={busy} error={error} onRefresh={() => { void load(); }} /></div>;
}

registerWorkbenchFeature({ id: "cross-book", label: "跨书总览", icon: "🔗", workbenches: ["story"], component: CrossBookPanel });
