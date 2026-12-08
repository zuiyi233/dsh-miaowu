import { useCallback, useEffect, useState } from "react";
import {
  BENCHMARK_ROUTES,
  type BenchmarkCard,
  type BenchmarkListPayload
} from "../../services/benchmark-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import benchmarkStyles from "./benchmark-feature.css?inline";

/**
 * 「对标」面板：只读展示 `.oh-story/benchmark/{slug}/推荐.json` 与 `基准卡.md`。
 * 不扫描拆文库、不跑推荐、不写文件；空状态提示先跑 `/benchmark`。
 */

const STYLES = `${diagStyles}\n${benchmarkStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

function gateText(card: BenchmarkCard, name: string): string {
  const book = card.books.find((candidate) => candidate.name === name);
  if (book === undefined) return "";
  if (book.gates.length > 0) return book.gates.map((gate) => gate.detail || gate.code).join("；");
  return book.complement === null ? "" : `与主对标差异 ${String(book.complement)}%`;
}

export interface BenchmarkViewProps {
  readonly payload: BenchmarkListPayload;
  readonly selectedSlug: string | undefined;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly onRefresh: () => void;
  readonly onSelect: (slug: string) => void;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

/** 纯展示组件：只吃 props，可在 SSR/测试里直接渲染。 */
export function BenchmarkView({
  payload,
  selectedSlug,
  busy,
  error,
  notice,
  onRefresh,
  onSelect,
  onReveal
}: BenchmarkViewProps): JSX.Element {
  const selected = payload.cards.find((card) => card.slug === selectedSlug) ?? payload.cards[0];
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        对标基准卡 · {String(payload.cards.length)} 份 · {payload.directory}
      </span>
      <div className="oh-diag-actions">
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新读取</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {notice !== undefined ? <p className="oh-diag-notice">{notice}</p> : null}
    {payload.cards.length === 0
      ? <div className="oh-diag-empty">
        <p>还没有对标基准卡。</p>
        <p className="oh-diag-meta">
          在对话里跑 <code>/benchmark</code>（或「对标选书」），脚本会把推荐与基准卡写到 {payload.directory}/{"{新书}"}/。
        </p>
      </div>
      : <div className="oh-benchmark-layout">
        <div className="oh-benchmark-list" role="list">
          {payload.cards.map((card) => <button
            key={card.slug}
            type="button"
            role="listitem"
            className="oh-benchmark-item"
            data-active={card.slug === selected?.slug ? "true" : "false"}
            onClick={() => { onSelect(card.slug); }}
          >
            <span className="oh-benchmark-item-slug">{card.slug}</span>
            <span className="oh-benchmark-item-main">{card.main === null ? "无主对标" : `主：${card.main}`}</span>
            <span className="oh-benchmark-item-meta">
              {card.secondary.length === 0 ? "无副对标" : `副：${card.secondary.join("、")}`}
            </span>
          </button>)}
        </div>
        {selected === undefined ? null : <div className="oh-benchmark-detail">
          <div className="oh-benchmark-head">
            <div>
              <h3 className="oh-benchmark-title">{selected.slug}</h3>
              <p className="oh-diag-meta">
                主对标：{selected.main ?? "无"} · 预设：{selected.preset === "" ? "未知" : selected.preset}
              </p>
            </div>
            {onReveal === undefined
              ? null
              : <button
                type="button"
                className="oh-diag-action"
                onClick={() => { onReveal(selected.cardPath, 1, 1); }}
              >打开基准卡</button>}
          </div>
          {selected.warnings.length === 0
            ? null
            : <ul className="oh-benchmark-warnings">
              {selected.warnings.map((warning) => <li key={warning}>{warning}</li>)}
            </ul>}
          <div className="oh-benchmark-table-wrap">
            <table className="oh-benchmark-table">
              <thead>
                <tr>
                  <th scope="col">书名</th>
                  <th scope="col">状态</th>
                  <th scope="col">综合分</th>
                  <th scope="col">题材</th>
                  <th scope="col">说明</th>
                </tr>
              </thead>
              <tbody>
                {selected.books.map((book) => <tr key={book.name} data-status={book.status}>
                  <td>{book.name}</td>
                  <td>{book.status === "eligible" ? "可用" : "剔除"}</td>
                  <td>{book.status === "eligible" ? String(book.total) : "—"}</td>
                  <td>{book.genre === "" ? "未知" : book.genre}</td>
                  <td className="oh-benchmark-note">{gateText(selected, book.name)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          {payload.skipped.length === 0
            ? null
            : <ul className="oh-benchmark-skipped">
              {payload.skipped.map((item) => <li key={item.slug}>{item.slug}：{item.reason}</li>)}
            </ul>}
          <h4 className="oh-benchmark-subtitle">基准卡</h4>
          <pre className="oh-benchmark-card-text">{selected.cardText === "" ? "（缺基准卡.md，可重跑 /benchmark 生成）" : selected.cardText}</pre>
        </div>}
      </div>}
  </div>;
}

function BenchmarkPanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [payload, setPayload] = useState<BenchmarkListPayload | undefined>(undefined);
  const [selectedSlug, setSelectedSlug] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const load = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(BENCHMARK_ROUTES.list.replace(/^\/oh-story\//u, ""), sessionId));
      const result = await jsonOrThrow<BenchmarkListPayload>(response);
      setPayload(result);
      setSelectedSlug((current) => {
        if (current !== undefined && result.cards.some((card) => card.slug === current)) return current;
        return result.cards[0]?.slug;
      });
      setNotice(result.cards.length === 0 ? "暂无基准卡。" : undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取对标基准卡失败。");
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
          ? <p className="oh-diag-meta">{busy ? "正在读取…" : "点「重新读取」加载基准卡。"}</p>
          : <>
            <p className="oh-diag-error" role="alert">{error}</p>
            <button type="button" className="oh-diag-action" disabled={busy} onClick={() => { void load(); }}>重试</button>
          </>}
      </div>
      : <BenchmarkView
        payload={payload}
        selectedSlug={selectedSlug}
        busy={busy}
        error={error}
        notice={notice}
        onRefresh={() => { void load(); }}
        onSelect={setSelectedSlug}
        onReveal={onReveal}
      />}
  </div>;
}

registerWorkbenchFeature({
  id: "benchmark",
  label: "对标",
  icon: "🎯",
  workbenches: ["story"],
  component: BenchmarkPanel
});
