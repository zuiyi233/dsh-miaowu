import { useCallback, useEffect, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import { BOOK_PLAN_ROUTES, type BookPlanImpact, type BookPlanPayload } from "../../services/book-plan-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import gateStyles from "./book-gate-feature.css?inline";

const STYLES = `${diagStyles}\n${gateStyles}`;

interface BookOption {
  readonly label: string;
  readonly path: string;
}

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

function statusLabel(status: string): string {
  return status === "blocked" ? "阻止" : status === "ready" ? "待办" : "完成";
}

export interface BookPlanViewProps {
  readonly plan: BookPlanPayload | undefined;
  readonly impact: BookPlanImpact | undefined;
  readonly books: readonly BookOption[];
  readonly book: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly onBook: (book: string) => void;
  readonly onRefresh: () => void;
  readonly onImpact: (chapter: number) => void;
  readonly onExport: () => void;
}

export function BookPlanView({ plan, impact, books, book, busy, error, notice, onBook, onRefresh, onImpact, onExport }: BookPlanViewProps): JSX.Element {
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        全书编舞{plan === undefined ? "" : ` · 完成 ${String(plan.totals.done)} / 待办 ${String(plan.totals.ready)} / 阻止 ${String(plan.totals.blocked)}`}
      </span>
      <div className="oh-diag-actions">
        <select className="oh-book-gate-select" value={book} onChange={(event) => { onBook(event.target.value); }}>
          {books.length === 0 ? <option value="">（没有可选的书）</option> : null}
          {books.map((option) => <option key={option.path} value={option.path}>{option.label}</option>)}
        </select>
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onRefresh}>重新编排</button>
        <button type="button" className="oh-diag-action" disabled={busy || plan === undefined} onClick={onExport}>导出任务链</button>
      </div>
    </div>
    {error === undefined ? null : <p className="oh-diag-error" role="alert">{error}</p>}
    {notice === undefined ? null : <p className="oh-diag-meta">{notice}</p>}
    {plan === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在编排全书…" : "选择一本书后点「重新编排」。"}</p></div>
      : plan.chapters.length === 0
        ? <div className="oh-diag-empty"><p>这本书还没有正文章节。</p></div>
        : <>
          <div className="oh-book-gate-table" role="table">
            <div className="oh-book-gate-row oh-book-gate-head" role="row"><span>章</span><span>状态</span><span>任务</span><span>影响</span></div>
            {plan.chapters.map((chapter) => <div className="oh-book-gate-row" role="row" key={chapter.chapterPath} data-status={chapter.status === "blocked" ? "block" : chapter.status === "ready" ? "warn" : "pass"}>
              <span>第 {String(chapter.chapter)} 章</span>
              <span className="oh-book-gate-badge" data-status={chapter.status === "blocked" ? "block" : chapter.status === "ready" ? "warn" : "pass"}>{statusLabel(chapter.status)}</span>
              <span className="oh-diag-meta">{chapter.tasks.length === 0 ? "无" : chapter.tasks.map((task) => task.title).join("；")}</span>
              <span><button type="button" className="oh-diag-action" disabled={busy} onClick={() => { onImpact(chapter.chapter); }}>看下游</button></span>
            </div>)}
          </div>
          <p className="oh-diag-meta">{plan.note}</p>
        </>}
    {impact === undefined ? null : <section className="oh-diag-group">
      <h3 className="oh-diag-group-title">第 {String(impact.chapter)} 章改动影响 · {String(impact.affected.length)} 章</h3>
      {impact.affected.length === 0 ? <p className="oh-consistency-empty">没有后续章节。</p> : <ul className="oh-state-list">
        {impact.affected.map((entry) => <li key={entry.chapter}><span className="oh-state-name">第 {String(entry.chapter)} 章</span><span className="oh-diag-meta">{entry.reasons.join("；")}</span></li>)}
      </ul>}
      <p className="oh-diag-meta">{impact.note}</p>
    </section>}
  </div>;
}

function BookPlanPanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [books, setBooks] = useState<BookOption[]>([]);
  const [book, setBook] = useState("");
  const [plan, setPlan] = useState<BookPlanPayload | undefined>(undefined);
  const [impact, setImpact] = useState<BookPlanImpact | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const load = useCallback(async (nextBook: string) => {
    if (nextBook === "") return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const url = new URL(endpoint(BOOK_PLAN_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", nextBook);
      setPlan(await jsonOrThrow<BookPlanPayload>(await fetch(`${url.pathname}${url.search}`)));
      setImpact(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取全书编舞失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  const analyze = useCallback(async (chapter: number) => {
    if (book === "") return;
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(endpoint(BOOK_PLAN_ROUTES.impact.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", book);
      url.searchParams.set("chapter", String(chapter));
      setImpact(await jsonOrThrow<BookPlanImpact>(await fetch(`${url.pathname}${url.search}`)));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "影响分析失败。");
    } finally {
      setBusy(false);
    }
  }, [book, sessionId]);

  const exportPlan = useCallback(async () => {
    if (book === "" || !window.confirm("把当前全书任务链导出为 Markdown？")) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await jsonOrThrow<{ readonly path: string }>(await fetch(endpoint(BOOK_PLAN_ROUTES.export.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, confirm: true })
      }));
      setNotice(`已导出 ${result.path}`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "导出任务链失败。");
    } finally {
      setBusy(false);
    }
  }, [book, sessionId]);

  useEffect(() => {
    void (async () => {
      try {
        const index = await jsonOrThrow<CreativeIndexPayload>(await fetch(endpoint(CREATIVE_INDEX_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId)));
        const options = index.books.filter((entry) => entry.chapters > 0).map((entry) => ({
          label: entry.layout === "library" ? `${entry.name}（拆文库）` : entry.name,
          path: entry.layout === "library" ? `拆文库/${entry.name}` : entry.name
        }));
        setBooks(options);
        setBook((current) => current === "" ? options[0]?.path ?? "" : current);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "读取书列表失败。");
      }
    })();
  }, [sessionId]);

  useEffect(() => { if (book !== "") void load(book); }, [book, load]);

  return <div className="oh-diag-panel"><style>{STYLES}</style><BookPlanView
    plan={plan}
    impact={impact}
    books={books}
    book={book}
    busy={busy}
    error={error}
    notice={notice}
    onBook={setBook}
    onRefresh={() => { void load(book); }}
    onImpact={(chapter) => { void analyze(chapter); }}
    onExport={() => { void exportPlan(); }}
  /></div>;
}

registerWorkbenchFeature({ id: "book-plan", label: "全书编舞", icon: "🧭", workbenches: ["story"], component: BookPlanPanel });
