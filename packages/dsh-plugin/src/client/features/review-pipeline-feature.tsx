import { useCallback, useEffect, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import { REVIEW_PIPELINE_ROUTES, type ReviewFeedbackReason, type ReviewPipelinePayload } from "../../services/review-pipeline-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import gateStyles from "./book-gate-feature.css?inline";

const STYLES = `${diagStyles}\n${gateStyles}`;
const REASONS: readonly { readonly reason: ReviewFeedbackReason; readonly label: string }[] = [
  { reason: "false-positive", label: "误报" },
  { reason: "wont-fix", label: "不修" },
  { reason: "style", label: "风格" },
  { reason: "deferred", label: "延后" }
];

interface BookOption {
  readonly label: string;
  readonly path: string;
}

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

export interface ReviewPipelineViewProps {
  readonly pipeline: ReviewPipelinePayload | undefined;
  readonly chapter: string;
  readonly books: readonly BookOption[];
  readonly book: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly onBook: (book: string) => void;
  readonly onChapter: (chapter: string) => void;
  readonly onRefresh: () => void;
  readonly onFeedback: (key: string, reason: ReviewFeedbackReason) => void;
}

export function ReviewPipelineView({
  pipeline, chapter, books, book, busy, error, notice, onBook, onChapter, onRefresh, onFeedback
}: ReviewPipelineViewProps): JSX.Element {
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        审阅管线{pipeline === undefined ? "" : ` · 规则 ${String(pipeline.stageCounts.rule)} / 语义 ${String(pipeline.stageCounts.semantic)} · 反馈 ${String(pipeline.feedbackCount)}`}
      </span>
      <div className="oh-diag-actions">
        <select className="oh-book-gate-select" value={book} onChange={(event) => { onBook(event.target.value); }}>
          {books.length === 0 ? <option value="">（没有可选的书）</option> : null}
          {books.map((option) => <option key={option.path} value={option.path}>{option.label}</option>)}
        </select>
        <input className="oh-book-gate-select" value={chapter} placeholder="章号（可空）" onChange={(event) => { onChapter(event.target.value); }} />
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onRefresh}>重新排序</button>
      </div>
    </div>
    {error === undefined ? null : <p className="oh-diag-error" role="alert">{error}</p>}
    {notice === undefined ? null : <p className="oh-diag-meta">{notice}</p>}
    {pipeline === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在汇总审阅…" : "选择一本书后点「重新排序」。"}</p></div>
      : pipeline.items.length === 0
        ? <div className="oh-diag-empty"><p>本章没有未关闭的规则或语义问题。</p></div>
        : <ul className="oh-state-list">
          {pipeline.items.map((item) => <li key={item.key} data-status={item.level === "P1" ? "archived" : "active"}>
            <span className="oh-state-name">{item.level} · {item.category}</span>
            <span className="oh-state-badge">{item.stage === "rule" ? "规则" : "语义"} · {item.confidence.toFixed(2)}</span>
            <span>{item.message}</span>
            <span className="oh-diag-meta">{item.evidence.map((evidence) => `${evidence.path}:${String(evidence.line)}`).join(" · ")}</span>
            {item.feedback === undefined ? null : <span className="oh-diag-meta">已反馈：{item.feedback.reason}</span>}
            <span className="oh-diag-actions">
              {REASONS.map((entry) => <button key={entry.reason} type="button" className="oh-diag-action" disabled={busy} onClick={() => { onFeedback(item.key, entry.reason); }}>{entry.label}</button>)}
            </span>
          </li>)}
        </ul>}
    {pipeline === undefined ? null : <p className="oh-diag-meta">{pipeline.note}</p>}
  </div>;
}

function ReviewPipelinePanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [books, setBooks] = useState<BookOption[]>([]);
  const [book, setBook] = useState("");
  const [chapter, setChapter] = useState("");
  const [pipeline, setPipeline] = useState<ReviewPipelinePayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const load = useCallback(async (nextBook: string, nextChapter: string) => {
    if (nextBook === "") return;
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(endpoint(REVIEW_PIPELINE_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", nextBook);
      if (nextChapter.trim() !== "") url.searchParams.set("chapter", nextChapter.trim());
      setPipeline(await jsonOrThrow<ReviewPipelinePayload>(await fetch(`${url.pathname}${url.search}`)));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取审阅管线失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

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

  useEffect(() => {
    if (book === "") return;
    const timer = setTimeout(() => { void load(book, chapter); }, 250);
    return () => { clearTimeout(timer); };
  }, [book, chapter, load]);

  const feedback = useCallback(async (key: string, reason: ReviewFeedbackReason) => {
    if (!window.confirm(`登记反馈「${reason}」？只会降低这类问题的排序。`)) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await jsonOrThrow(await fetch(endpoint(REVIEW_PIPELINE_ROUTES.feedback.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, chapter: chapter.trim() === "" ? undefined : Number(chapter), key, reason, confirm: true })
      }));
      setNotice("反馈已登记，重新排序。");
      await load(book, chapter);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "登记反馈失败。");
    } finally {
      setBusy(false);
    }
  }, [book, chapter, load, sessionId]);

  return <div className="oh-diag-panel"><style>{STYLES}</style><ReviewPipelineView
    pipeline={pipeline}
    chapter={chapter}
    books={books}
    book={book}
    busy={busy}
    error={error}
    notice={notice}
    onBook={setBook}
    onChapter={setChapter}
    onRefresh={() => { void load(book, chapter); }}
    onFeedback={(key, reason) => { void feedback(key, reason); }}
  /></div>;
}

registerWorkbenchFeature({ id: "review-pipeline", label: "审阅管线", icon: "🧪", workbenches: ["story"], component: ReviewPipelinePanel });
