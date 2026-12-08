import { useCallback, useEffect, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import { REVISION_ROUTES, type RevisionBranchSummary, type RevisionMergePreview } from "../../services/revisions-contract.js";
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
  return status === "merged" ? "已合并" : status === "abandoned" ? "已放弃" : "进行中";
}

export interface RevisionsViewProps {
  readonly branches: readonly RevisionBranchSummary[];
  readonly preview: RevisionMergePreview | undefined;
  readonly choices: Readonly<Record<string, "branch" | "main">>;
  readonly books: readonly BookOption[];
  readonly book: string;
  readonly selected: string;
  readonly name: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly onBook: (book: string) => void;
  readonly onName: (name: string) => void;
  readonly onSelect: (name: string) => void;
  readonly onRefresh: () => void;
  readonly onCreate: () => void;
  readonly onPreview: () => void;
  readonly onChoice: (path: string, choice: "branch" | "main") => void;
  readonly onApply: () => void;
  readonly onAbandon: () => void;
}

export function RevisionsView({
  branches, preview, choices, books, book, selected, name, busy, error, notice,
  onBook, onName, onSelect, onRefresh, onCreate, onPreview, onChoice, onApply, onAbandon
}: RevisionsViewProps): JSX.Element {
  const active = branches.find((branch) => branch.name === selected);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">稿件分支{branches.length === 0 ? "" : ` · ${String(branches.length)} 条`}</span>
      <div className="oh-diag-actions">
        <select className="oh-book-gate-select" value={book} onChange={(event) => { onBook(event.target.value); }}>
          {books.length === 0 ? <option value="">（没有可选的书）</option> : null}
          {books.map((option) => <option key={option.path} value={option.path}>{option.label}</option>)}
        </select>
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onRefresh}>刷新</button>
      </div>
    </div>
    {error === undefined ? null : <p className="oh-diag-error" role="alert">{error}</p>}
    {notice === undefined ? null : <p className="oh-diag-meta">{notice}</p>}
    {book === ""
      ? <div className="oh-diag-empty"><p>选择一本书。</p></div>
      : <>
        <div className="oh-diag-actions">
          <input className="oh-book-gate-select" value={name} placeholder="新分支名" onChange={(event) => { onName(event.target.value); }} />
          <button type="button" className="oh-diag-action" disabled={busy || name.trim() === ""} onClick={onCreate}>新建分支</button>
        </div>
        {branches.length === 0
          ? <div className="oh-diag-empty"><p>还没有分支。Agent 可以用 `oh_story_prose_branch` 提交章节改动。</p></div>
          : <ul className="oh-state-list">
            {branches.map((branch) => <li key={branch.name} data-status={branch.status === "merged" ? "active" : branch.status === "abandoned" ? "archived" : undefined}>
              <button type="button" className="oh-state-name" style={{ background: "none", border: 0, padding: 0, cursor: "pointer" }} onClick={() => { onSelect(branch.name); }}>{branch.name}</button>
              <span className="oh-state-badge">{statusLabel(branch.status)}</span>
              <span className="oh-diag-meta">{String(branch.files)} 个文件 · {branch.updatedAt}</span>
            </li>)}
          </ul>}
        {active === undefined ? null : <div className="oh-diag-actions">
          <button type="button" className="oh-diag-action" disabled={busy || active.status !== "open"} onClick={onPreview}>预览合并</button>
          <button type="button" className="oh-diag-action" disabled={busy || active.status !== "open"} onClick={onAbandon}>放弃分支</button>
        </div>}
      </>}
    {preview === undefined ? null : <section className="oh-diag-group">
      <h3 className="oh-diag-group-title">合并预览 · 可直接合并 {String(preview.clean.length)} / 冲突 {String(preview.conflicts.length)} / 无变化 {String(preview.unchanged.length)}</h3>
      {preview.clean.map((entry) => <div key={entry.path} className="oh-diag-meta">可合并：{entry.path}</div>)}
      {preview.conflicts.length === 0 ? null : <ul className="oh-state-list">
        {preview.conflicts.map((conflict) => <li key={conflict.path}>
          <span className="oh-state-name">{conflict.path}</span>
          <select className="oh-book-gate-select" value={choices[conflict.path] ?? "main"} onChange={(event) => { onChoice(conflict.path, event.target.value === "branch" ? "branch" : "main"); }}>
            <option value="main">保留主稿</option>
            <option value="branch">使用分支稿</option>
          </select>
        </li>)}
      </ul>}
      <button type="button" className="oh-diag-action" disabled={busy} onClick={onApply}>应用合并</button>
    </section>}
  </div>;
}

function RevisionsPanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [books, setBooks] = useState<BookOption[]>([]);
  const [book, setBook] = useState("");
  const [branches, setBranches] = useState<readonly RevisionBranchSummary[]>([]);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<RevisionMergePreview | undefined>(undefined);
  const [choices, setChoices] = useState<Record<string, "branch" | "main">>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const load = useCallback(async (nextBook: string) => {
    if (nextBook === "") return;
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(endpoint(REVISION_ROUTES.list.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", nextBook);
      const result = await jsonOrThrow<{ readonly branches: readonly RevisionBranchSummary[] }>(await fetch(`${url.pathname}${url.search}`));
      setBranches(result.branches);
      setSelected((current) => result.branches.some((branch) => branch.name === current) ? current : result.branches[0]?.name ?? "");
      setPreview(undefined);
      setChoices({});
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取分支失败。");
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

  useEffect(() => { if (book !== "") void load(book); }, [book, load]);

  const create = useCallback(async () => {
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      await jsonOrThrow(await fetch(endpoint(REVISION_ROUTES.create.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, name })
      }));
      setName("");
      setNotice("分支已创建。");
      await load(book);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "创建分支失败。");
    } finally { setBusy(false); }
  }, [book, load, name, sessionId]);

  const showPreview = useCallback(async () => {
    if (selected === "") return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const url = new URL(endpoint(REVISION_ROUTES.preview.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", book);
      url.searchParams.set("name", selected);
      const result = await jsonOrThrow<RevisionMergePreview>(await fetch(`${url.pathname}${url.search}`));
      setPreview(result);
      setChoices(Object.fromEntries(result.conflicts.map((conflict) => [conflict.path, "main" as const])));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "预览合并失败。");
    } finally { setBusy(false); }
  }, [book, selected, sessionId]);

  const apply = useCallback(async () => {
    if (selected === "" || !window.confirm("应用分支合并？冲突按当前选择处理。")) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      const result = await jsonOrThrow<{ readonly written: readonly string[]; readonly kept: readonly string[] }>(await fetch(endpoint(REVISION_ROUTES.apply.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, name: selected, confirm: true, choices })
      }));
      setNotice(`已合并：写入 ${String(result.written.length)}，保留主稿 ${String(result.kept.length)}。`);
      await load(book);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "应用合并失败。");
    } finally { setBusy(false); }
  }, [book, choices, load, selected, sessionId]);

  const abandon = useCallback(async () => {
    if (selected === "" || !window.confirm("放弃这条分支？")) return;
    setBusy(true); setError(undefined); setNotice(undefined);
    try {
      await jsonOrThrow(await fetch(endpoint(REVISION_ROUTES.abandon.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, name: selected, confirm: true })
      }));
      setNotice("分支已放弃。");
      await load(book);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "放弃分支失败。");
    } finally { setBusy(false); }
  }, [book, load, selected, sessionId]);

  return <div className="oh-diag-panel"><style>{STYLES}</style><RevisionsView
    branches={branches}
    preview={preview}
    choices={choices}
    books={books}
    book={book}
    selected={selected}
    name={name}
    busy={busy}
    error={error}
    notice={notice}
    onBook={setBook}
    onName={setName}
    onSelect={(value) => { setSelected(value); setPreview(undefined); }}
    onRefresh={() => { void load(book); }}
    onCreate={() => { void create(); }}
    onPreview={() => { void showPreview(); }}
    onChoice={(path, choice) => { setChoices((current) => ({ ...current, [path]: choice })); }}
    onApply={() => { void apply(); }}
    onAbandon={() => { void abandon(); }}
  /></div>;
}

registerWorkbenchFeature({ id: "revisions", label: "稿件分支", icon: "🌿", workbenches: ["story"], component: RevisionsPanel });
