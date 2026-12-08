import { useCallback, useEffect, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import { CHAPTER_GATE_ROUTES, type ChapterGateBookPayload } from "../../services/chapter-gate-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import gateStyles from "./book-gate-feature.css?inline";

const STYLES = `${diagStyles}\n${gateStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

export interface BookGateBook {
  readonly label: string;
  readonly path: string;
}

export interface BookGateViewProps {
  readonly summary: ChapterGateBookPayload | undefined;
  readonly books: readonly BookGateBook[];
  readonly book: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly onBook: (book: string) => void;
  readonly onRefresh: () => void;
}

function statusLabel(status: string): string {
  return status === "block" ? "阻止" : status === "warn" ? "提醒" : "通过";
}

export function BookGateView({ summary, books, book, busy, error, onBook, onRefresh }: BookGateViewProps): JSX.Element {
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        全书门禁{summary === undefined ? "" : ` · 阻止 ${String(summary.counts.block)} / 提醒 ${String(summary.counts.warn)} / 通过 ${String(summary.counts.pass)}`}
      </span>
      <div className="oh-diag-actions">
        <select className="oh-book-gate-select" value={book} onChange={(event) => { onBook(event.target.value); }}>
          {books.length === 0 ? <option value="">（没有可选的书）</option> : null}
          {books.map((option) => <option key={option.path} value={option.path}>{option.label}</option>)}
        </select>
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onRefresh}>重新检查</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {summary === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在检查全书…" : "选择一本书后点「重新检查」。"}</p></div>
      : summary.chapters.length === 0
        ? <div className="oh-diag-empty"><p>这本书还没有正文章节。</p></div>
        : <div className="oh-book-gate-table" role="table">
          <div className="oh-book-gate-row oh-book-gate-head" role="row"><span>章</span><span>状态</span><span>原因</span><span /></div>
          {summary.chapters.map((chapter) => <div className="oh-book-gate-row" role="row" key={chapter.chapterPath} data-status={chapter.status}>
            <span>第 {String(chapter.chapter)} 章</span>
            <span className="oh-book-gate-badge" data-status={chapter.status}>{statusLabel(chapter.status)}</span>
            <span>{String(chapter.reasons)} 项</span>
            <span className="oh-diag-meta">{chapter.chapterPath}</span>
          </div>)}
        </div>}
  </div>;
}

function BookGatePanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [books, setBooks] = useState<BookGateBook[]>([]);
  const [book, setBook] = useState("");
  const [summary, setSummary] = useState<ChapterGateBookPayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async (nextBook: string) => {
    if (nextBook === "") return;
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(endpoint(CHAPTER_GATE_ROUTES.book.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", nextBook);
      setSummary(await jsonOrThrow<ChapterGateBookPayload>(await fetch(`${url.pathname}${url.search}`)));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取全书门禁失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(endpoint(CREATIVE_INDEX_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId));
        const index = await jsonOrThrow<CreativeIndexPayload>(response);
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

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    <BookGateView summary={summary} books={books} book={book} busy={busy} error={error} onBook={setBook} onRefresh={() => { void load(book); }} />
  </div>;
}

registerWorkbenchFeature({
  id: "book-gate",
  label: "全书门禁",
  icon: "🚦",
  workbenches: ["story"],
  component: BookGatePanel
});
