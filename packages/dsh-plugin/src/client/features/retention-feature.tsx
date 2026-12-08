import { useCallback, useEffect, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import { RETENTION_ROUTE, type RetentionChapter, type RetentionPayload } from "../../services/retention-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";

const STYLES = diagStyles;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

function statusLabel(status: string): string {
  return status === "fail" ? "需改" : status === "warn" ? "提醒" : "通过";
}

export function RetentionView({ report, busy, error, onRefresh }: {
  readonly report: RetentionPayload | undefined;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly onRefresh: () => void;
}): JSX.Element {
  const rows: readonly RetentionChapter[] = report === undefined ? [] : [...report.chapters].sort((left, right) => left.score - right.score);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">留存体检{report === undefined ? "" : ` · 平均 ${String(report.averageScore)} 分 · 需改 ${String(report.counts.fail)}`}</span>
      <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新体检</button>
    </div>
    {error === undefined ? null : <p className="oh-diag-error" role="alert">{error}</p>}
    {report === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在体检…" : "选择一本书后点「重新体检」。"}</p></div>
      : rows.length === 0
        ? <div className="oh-diag-empty"><p>这本书还没有正文章节。</p></div>
        : <>
          <div className="oh-book-gate-table" role="table">
            <div className="oh-book-gate-row oh-book-gate-head" role="row"><span>章</span><span>分数</span><span>状态</span><span>原因</span></div>
            {rows.map((chapter) => <div className="oh-book-gate-row" role="row" key={chapter.chapterPath} data-status={chapter.status === "fail" ? "block" : chapter.status}>
              <span>第 {String(chapter.chapter)} 章</span>
              <span>{String(chapter.score)}</span>
              <span className="oh-book-gate-badge" data-status={chapter.status === "fail" ? "block" : chapter.status}>{statusLabel(chapter.status)}</span>
              <span className="oh-diag-meta">{chapter.reasons.join("；")}</span>
            </div>)}
          </div>
          <p className="oh-diag-meta">{report.note}</p>
        </>}
  </div>;
}

function RetentionPanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [book, setBook] = useState("");
  const [report, setReport] = useState<RetentionPayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async (nextBook: string) => {
    if (nextBook === "") return;
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(endpoint(RETENTION_ROUTE.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", nextBook);
      setReport(await jsonOrThrow<RetentionPayload>(await fetch(`${url.pathname}${url.search}`)));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取留存体检失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void (async () => {
      try {
        const index = await jsonOrThrow<CreativeIndexPayload>(await fetch(endpoint(CREATIVE_INDEX_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId)));
        const first = index.books.find((entry) => entry.chapters > 0);
        if (first !== undefined) setBook(first.layout === "library" ? `拆文库/${first.name}` : first.name);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "读取书列表失败。");
      }
    })();
  }, [sessionId]);

  useEffect(() => { if (book !== "") void load(book); }, [book, load]);

  return <div className="oh-diag-panel"><style>{STYLES}</style><RetentionView report={report} busy={busy} error={error} onRefresh={() => { void load(book); }} /></div>;
}

registerWorkbenchFeature({ id: "retention", label: "留存体检", icon: "📈", workbenches: ["story"], component: RetentionPanel });
