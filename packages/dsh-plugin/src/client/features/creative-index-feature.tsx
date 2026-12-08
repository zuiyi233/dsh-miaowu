import { useCallback, useEffect, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import indexStyles from "./creative-index-feature.css?inline";

const STYLES = `${diagStyles}\n${indexStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

const ROLE_LABELS: Readonly<Record<string, string>> = { main: "主对标", secondary: "副对标", candidate: "候选" };

export interface CreativeIndexViewProps {
  readonly payload: CreativeIndexPayload;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly onRefresh: () => void;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

/** 只读总览：把每本书的拆文、质量、对标、正文、追踪与待审数放到一张表。 */
export function CreativeIndexView({ payload, busy, error, onRefresh, onReveal }: CreativeIndexViewProps): JSX.Element {
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        创作总览 · {String(payload.totals.books)} 本 · {String(payload.totals.chapters)} 章 · {String(payload.totals.openReviews)} 条待审
      </span>
      <div className="oh-diag-actions">
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新读取</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {payload.warnings.length > 0
      ? <ul className="oh-index-warnings">{payload.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
      : null}
    {payload.books.length === 0
      ? <div className="oh-diag-empty">
        <p>还没有可汇总的书。</p>
        <p className="oh-diag-meta">先在 `拆文库/` 拆书，或在工作区建一个带 `正文/`、`设定/` 或 `大纲/` 的书目录。</p>
      </div>
      : <div className="oh-index-table" role="table">
        <div className="oh-index-row oh-index-head" role="row">
          <span>书</span><span>来源</span><span>章</span><span>拆文</span><span>质量</span><span>对标</span><span>追踪</span><span>门禁</span><span>收尾</span><span>待审</span><span />
        </div>
        {payload.books.map((book) => {
          const pipeline = book.pipeline;
          return <div className="oh-index-row" role="row" key={`${book.layout}:${book.name}`}>
          <span className="oh-index-name" title={book.name}>{book.name}</span>
          <span className="oh-diag-meta">{book.layout === "library" ? "拆文库" : "工作区"}</span>
          <span>{String(book.chapters)}{book.latestChapter === null ? "" : `（${book.latestChapter}）`}</span>
          <span>{book.stagesTotal === 0 ? "—" : `${String(book.stagesCompleted)}/${String(book.stagesTotal)}`}</span>
          <span>{book.quality === null ? "—" : `${String(book.quality.score)} ${book.quality.source === "model" ? "语义" : "结构"}`}</span>
          <span>{book.benchmark === null ? "—" : `${ROLE_LABELS[book.benchmark.role] ?? book.benchmark.role}${book.benchmark.stale ? "（过期）" : ""}`}</span>
          <span>{book.trackingLastCommitted === null ? "—" : `第 ${String(book.trackingLastCommitted)} 章`}</span>
          <span data-gate={book.gateStatus} title={book.gateReasons === 0 ? undefined : `${String(book.gateReasons)} 项门禁原因`}>
            {book.gateStatus === "unknown" ? "—" : book.gateStatus === "block" ? "阻止" : book.gateStatus === "warn" ? "提醒" : "通过"}
          </span>
          <span data-open={pipeline !== null && pipeline.open > 0 ? "true" : "false"}>
            {pipeline === null ? "—" : `${String(pipeline.open)}/${String(pipeline.total)}`}
          </span>
          <span data-open={book.semanticOpen > 0 ? "true" : "false"}>{String(book.semanticOpen)}</span>
          <span>
            {onReveal === undefined || pipeline === null
              ? null
              : <button type="button" className="oh-diag-action" onClick={() => { onReveal(pipeline.chapterPath, 1, 1); }}>收尾链</button>}
          </span>
        </div>;
        })}
      </div>}
  </div>;
}

function CreativeIndexPanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [payload, setPayload] = useState<CreativeIndexPayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(CREATIVE_INDEX_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId));
      setPayload(await jsonOrThrow<CreativeIndexPayload>(response));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取创作索引失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void load();
  }, [load]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    {payload === undefined
      ? <div className="oh-diag-state">
        {error === undefined
          ? <p className="oh-diag-meta">{busy ? "正在汇总…" : "点「重新读取」加载创作索引。"}</p>
          : <>
            <p className="oh-diag-error" role="alert">{error}</p>
            <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { void load(); }}>重试</button>
          </>}
      </div>
      : <CreativeIndexView payload={payload} busy={busy} error={error} onRefresh={() => { void load(); }} onReveal={onReveal} />}
  </div>;
}

registerWorkbenchFeature({
  id: "creative-index",
  label: "创作总览",
  icon: "🧭",
  workbenches: ["story"],
  component: CreativeIndexPanel
});
