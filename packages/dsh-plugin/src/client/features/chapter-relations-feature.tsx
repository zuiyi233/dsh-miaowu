import { useCallback, useEffect, useMemo, useState } from "react";
import type { ChapterRelationItem, ChapterRelationKind } from "../../services/chapter-context.js";
import { CHAPTER_RELATIONS_ROUTES, type ChapterRelationsPayload } from "../../services/chapter-relations-contract.js";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import relationStyles from "./chapter-relations-feature.css?inline";

const STYLES = `${diagStyles}\n${relationStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

const GROUP_LABELS: Readonly<Record<ChapterRelationKind, string>> = {
  blueprint: "本章蓝图",
  previous: "上一章",
  foreshadow: "伏笔",
  benchmark: "基准参数",
  finding: "未关闭审阅",
  setting: "设定"
};

const GROUP_ORDER: readonly ChapterRelationKind[] = ["blueprint", "previous", "foreshadow", "finding", "benchmark", "setting"];

export interface ChapterBookOption {
  readonly label: string;
  readonly path: string;
  readonly chapters: number;
  readonly nextChapter: number;
}

export interface ChapterRelationsViewProps {
  readonly payload: ChapterRelationsPayload | undefined;
  readonly books: readonly ChapterBookOption[];
  readonly book: string;
  readonly chapter: number;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly onSelectBook: (path: string) => void;
  readonly onChapter: (chapter: number) => void;
  readonly onRefresh: () => void;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

function grouped(items: readonly ChapterRelationItem[]): { kind: ChapterRelationKind; items: readonly ChapterRelationItem[] }[] {
  return GROUP_ORDER
    .map((kind) => ({ kind, items: items.filter((item) => item.kind === kind) }))
    .filter((group) => group.items.length > 0);
}

/** 只读：把写作上下文包按“这一章需要记住什么”分组展示，每条可跳证据行。 */
export function ChapterRelationsView({
  payload,
  books,
  book,
  chapter,
  busy,
  error,
  onSelectBook,
  onChapter,
  onRefresh,
  onReveal
}: ChapterRelationsViewProps): JSX.Element {
  const groups = useMemo(() => grouped(payload?.items ?? []), [payload]);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        本章关联{payload === undefined ? "" : ` · 第 ${String(payload.chapter)} 章 · ${String(payload.items.length)} 条`}
      </span>
      <div className="oh-diag-actions">
        <select
          className="oh-relation-select"
          value={book}
          onChange={(event) => { onSelectBook(event.target.value); }}
        >
          {books.length === 0 ? <option value="">（没有可选的书）</option> : null}
          {books.map((option) => <option key={option.path} value={option.path}>{option.label}</option>)}
        </select>
        <label className="oh-diag-meta">
          第
          <input
            className="oh-relation-chapter"
            type="number"
            min={1}
            value={chapter}
            onChange={(event) => { onChapter(Number(event.target.value)); }}
          />
          章
        </label>
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onRefresh}>读取</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {payload === undefined
      ? <div className="oh-diag-empty">
        <p>{busy ? "正在组装本章关联…" : "选择一本书和章号，再点「读取」。"}</p>
        <p className="oh-diag-meta">这里只读汇总蓝图、上一章、伏笔、未关闭审阅、基准与设定文件，不写任何文件。</p>
      </div>
      : groups.length === 0
        ? <div className="oh-diag-empty">
          <p>这一章暂时没有可关联的内容。</p>
          <p className="oh-diag-meta">先补大纲/蓝图、设定或伏笔，再回来读取。</p>
        </div>
        : <div className="oh-relation-groups">
          {groups.map((group) => <section className="oh-relation-group" key={group.kind}>
            <h3 className="oh-relation-heading">{GROUP_LABELS[group.kind]} · {String(group.items.length)}</h3>
            <ul className="oh-relation-list">
              {group.items.map((item, index) => <li className="oh-relation-item" key={`${group.kind}:${item.fingerprint ?? item.path ?? String(index)}`}>
                <div className="oh-relation-item-head">
                  <span className="oh-relation-title">{item.title}</span>
                  {item.due === true ? <span className="oh-relation-badge" data-tone="due">本章回收</span> : null}
                  {item.status === undefined ? null : <span className="oh-relation-badge" data-tone={item.status}>{item.status === "regressed" ? "复发" : item.status === "open" ? "待处理" : item.status}</span>}
                </div>
                <p className="oh-relation-detail">{item.detail}</p>
                <div className="oh-diag-actions">
                  {onReveal === undefined || item.path === undefined
                    ? null
                    : <button
                      type="button"
                      className="oh-diag-action"
                      onClick={() => { onReveal(item.path!, item.line ?? 1, 1); }}
                    >{item.line === undefined ? "打开" : `定位第 ${String(item.line)} 行`}</button>}
                </div>
              </li>)}
            </ul>
          </section>)}
        </div>}
  </div>;
}

function toOptions(payload: CreativeIndexPayload): ChapterBookOption[] {
  return payload.books
    .filter((entry) => entry.chapters > 0 || entry.layout === "workspace")
    .map((entry) => {
      const path = entry.layout === "library" ? `拆文库/${entry.name}` : entry.name;
      const ordinal = entry.latestChapter === null ? 0 : Number(entry.latestChapter.match(/第\s*(\d+)\s*章/u)?.[1] ?? 0);
      return { label: entry.layout === "library" ? `${entry.name}（拆文库）` : entry.name, path, chapters: entry.chapters, nextChapter: ordinal + 1 };
    });
}

function ChapterRelationsPanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [books, setBooks] = useState<ChapterBookOption[]>([]);
  const [book, setBook] = useState("");
  const [chapter, setChapter] = useState(1);
  const [payload, setPayload] = useState<ChapterRelationsPayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async (nextBook: string, nextChapter: number) => {
    if (nextBook === "" || !Number.isInteger(nextChapter) || nextChapter < 1) return;
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(endpoint(CHAPTER_RELATIONS_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", nextBook);
      url.searchParams.set("chapter", String(nextChapter));
      const response = await fetch(`${url.pathname}${url.search}`);
      setPayload(await jsonOrThrow<ChapterRelationsPayload>(response));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取本章关联失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(endpoint(CREATIVE_INDEX_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId));
        const index = await jsonOrThrow<CreativeIndexPayload>(response);
        const options = toOptions(index);
        setBooks(options);
        const first = options[0];
        if (first !== undefined) {
          setBook((current) => current === "" ? first.path : current);
          setChapter((current) => current === 1 ? first.nextChapter : current);
        }
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "读取书列表失败。");
      }
    })();
  }, [sessionId]);

  useEffect(() => {
    if (book !== "" && chapter >= 1) void load(book, chapter);
  }, [book, chapter, load]);

  const selectBook = useCallback((path: string) => {
    setBook(path);
    const option = books.find((entry) => entry.path === path);
    if (option !== undefined) setChapter(option.nextChapter);
  }, [books]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    <ChapterRelationsView
      payload={payload}
      books={books}
      book={book}
      chapter={chapter}
      busy={busy}
      error={error}
      onSelectBook={selectBook}
      onChapter={setChapter}
      onRefresh={() => { void load(book, chapter); }}
      onReveal={onReveal}
    />
  </div>;
}

registerWorkbenchFeature({
  id: "chapter-relations",
  label: "本章关联",
  icon: "🧩",
  workbenches: ["story"],
  component: ChapterRelationsPanel
});
