import { useCallback, useEffect, useMemo, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import {
  STATE_LEDGER_ROUTES,
  type StateEntity,
  type StateEntityStatus,
  type StateEntityType,
  type StateLedgerDraft,
  type StateLedgerPayload,
  type StateLedgerVersion
} from "../../services/state-ledger-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import stateStyles from "./state-ledger-feature.css?inline";

const STYLES = `${diagStyles}\n${stateStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

const TYPE_LABELS: Readonly<Record<StateEntityType, string>> = {
  character: "角色",
  location: "地点",
  faction: "势力",
  rule: "规则",
  item: "物品",
  concept: "概念"
};

const TYPE_ORDER: readonly StateEntityType[] = ["character", "location", "faction", "rule", "item", "concept"];

const STATUS_LABELS: Readonly<Record<StateEntityStatus, string>> = {
  active: "有效",
  dead: "已死亡",
  missing: "失踪",
  sealed: "封印",
  archived: "已停用"
};

export interface StateBookOption {
  readonly label: string;
  readonly path: string;
}

export interface StateLedgerViewProps {
  readonly payload: StateLedgerPayload | undefined;
  readonly books: readonly StateBookOption[];
  readonly book: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly notice?: string | undefined;
  readonly draft?: StateLedgerDraft | null | undefined;
  readonly versions?: readonly StateLedgerVersion[] | undefined;
  readonly onSelectBook: (path: string) => void;
  readonly onRefresh: () => void;
  readonly onToggleEntity: (id: string, status: StateEntityStatus) => void;
  readonly onDraftApply?: (() => void) | undefined;
  readonly onDraftReject?: (() => void) | undefined;
  readonly onRollback?: ((version: string) => void) | undefined;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
}

function entityGroups(entities: readonly StateEntity[]): { type: StateEntityType; items: readonly StateEntity[] }[] {
  return TYPE_ORDER
    .map((type) => ({ type, items: entities.filter((entity) => entity.type === type) }))
    .filter((group) => group.items.length > 0);
}

/** 只读台账 + 作者停用/恢复：台账是机器可用的规范状态，markdown 仍是作者视图。 */
export function StateLedgerView({
  payload,
  books,
  book,
  busy,
  error,
  notice,
  draft,
  versions,
  onSelectBook,
  onRefresh,
  onToggleEntity,
  onDraftApply,
  onDraftReject,
  onRollback,
  onReveal
}: StateLedgerViewProps): JSX.Element {
  const names = useMemo(() => new Map((payload?.entities ?? []).map((entity) => [entity.id, entity.name])), [payload]);
  const groups = entityGroups(payload?.entities ?? []);
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        设定台账{payload === undefined ? "" : ` · 实体 ${String(payload.totals.entities)} · 关系 ${String(payload.totals.relations)} · 规则 ${String(payload.totals.rules)} · 事件 ${String(payload.totals.events)}`}
      </span>
      <div className="oh-diag-actions">
        <select className="oh-state-select" value={book} onChange={(event) => { onSelectBook(event.target.value); }}>
          {books.length === 0 ? <option value="">（没有可选的书）</option> : null}
          {books.map((option) => <option key={option.path} value={option.path}>{option.label}</option>)}
        </select>
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onRefresh}>重新读取</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {notice !== undefined ? <p className="oh-diag-notice">{notice}</p> : null}
    {draft?.status === "pending" ? <div className="oh-state-draft">
      <div className="oh-state-draft-head">
        <strong>台账草案待确认</strong>
        <span className="oh-diag-meta">实体 {String(draft.entities.length)} · 关系 {String(draft.relations.length)} · {draft.createdAt}</span>
      </div>
      <p className="oh-diag-meta">草案来自 设定/ 与 追踪/ 的确定性提取，应用前会再次校验逐字证据；不会覆盖已有实体。</p>
      <div className="oh-diag-actions">
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onDraftApply}>应用草案</button>
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onDraftReject}>驳回草案</button>
      </div>
    </div> : null}
    {versions !== undefined && versions.length > 0 ? <details className="oh-state-history">
      <summary>历史版本 · {String(versions.length)}</summary>
      <ul>
        {versions.map((version) => <li key={version.id}>
          <span className="oh-diag-meta">{version.at}</span>
          <span>{String(version.entities)} 实体 / {String(version.relations)} 关系 / {String(version.rules)} 规则</span>
          {onRollback === undefined ? null : <button
            type="button"
            className="oh-diag-action"
            disabled={busy}
            onClick={() => { onRollback(version.id); }}
          >回滚</button>}
        </li>)}
      </ul>
    </details> : null}
    {payload === undefined
      ? <div className="oh-diag-empty"><p>{busy ? "正在读取台账…" : "选择一本书后点「重新读取」。"}</p></div>
      : payload.entities.length === 0 && payload.relations.length === 0 && payload.rules.length === 0 && payload.events.length === 0
        ? <div className="oh-diag-empty">
          <p>这本书还没有台账。</p>
          <p className="oh-diag-meta">让模型用 <code>oh_story_state</code> 的 prepare/submit 提取角色、地点、规则与事件；每条都要逐字证据。</p>
        </div>
        : <div className="oh-state-groups">
          {groups.map((group) => <section className="oh-state-group" key={group.type}>
            <h3 className="oh-state-heading">{TYPE_LABELS[group.type]} · {String(group.items.length)}</h3>
            <ul className="oh-state-list">
              {group.items.map((entity) => <li className="oh-state-entity" data-status={entity.status} key={entity.id}>
                <div className="oh-state-entity-head">
                  <span className="oh-state-name">{entity.name}</span>
                  <span className="oh-state-badge">{STATUS_LABELS[entity.status]}</span>
                  {entity.aliases.length === 0 ? null : <span className="oh-diag-meta">别名：{entity.aliases.join("、")}</span>}
                  {entity.firstChapter === undefined ? null : <span className="oh-diag-meta">起于第 {String(entity.firstChapter)} 章</span>}
                </div>
                {Object.keys(entity.fields).length === 0 ? null : <p className="oh-state-fields">
                  {Object.entries(entity.fields).map(([key, value]) => `${key}：${value}`).join("；")}
                </p>}
                {entity.evidence.map((evidence) => <div className="oh-state-evidence" key={`${evidence.path}:${String(evidence.line)}:${evidence.quote}`}>
                  <blockquote className="oh-state-quote">{evidence.quote}</blockquote>
                  {evidence.status === "moved" ? <span className="oh-state-anchor" data-tone="moved">证据已移动</span> : null}
                  {evidence.status === "stale" ? <span className="oh-state-anchor" data-tone="stale">证据已失效</span> : null}
                  {onReveal === undefined ? null : <button
                    type="button"
                    className="oh-diag-action"
                    onClick={() => { onReveal(evidence.resolvedPath ?? evidence.path, evidence.line, 1); }}
                  >定位第 {String(evidence.line)} 行</button>}
                </div>)}
                <div className="oh-diag-actions">
                  <button
                    type="button"
                    className="oh-diag-action"
                    disabled={busy}
                    onClick={() => { onToggleEntity(entity.id, entity.status === "archived" ? "active" : "archived"); }}
                  >{entity.status === "archived" ? "恢复" : "停用"}</button>
                </div>
              </li>)}
            </ul>
          </section>)}
          {payload.relations.length === 0 ? null : <section className="oh-state-group">
            <h3 className="oh-state-heading">关系 · {String(payload.relations.length)}</h3>
            <ul className="oh-state-list">
              {payload.relations.map((relation) => <li className="oh-state-relation" key={relation.id}>
                <span className="oh-state-name">{names.get(relation.from) ?? relation.from}</span>
                <span className="oh-state-arrow">→</span>
                <span className="oh-state-name">{names.get(relation.to) ?? relation.to}</span>
                <span className="oh-state-badge">{relation.kind}</span>
                {relation.sinceChapter === undefined ? null : <span className="oh-diag-meta">第 {String(relation.sinceChapter)} 章起</span>}
              </li>)}
            </ul>
          </section>}
          {payload.rules.length === 0 ? null : <section className="oh-state-group">
            <h3 className="oh-state-heading">规则 · {String(payload.rules.length)}</h3>
            <ul className="oh-state-list">
              {payload.rules.map((rule) => <li className="oh-state-rule" key={rule.id}>
                <span className="oh-state-name">{rule.title}</span>
                <span className="oh-state-badge">{rule.scope}</span>
                <span className="oh-state-badge">{rule.status}</span>
              </li>)}
            </ul>
          </section>}
          {payload.events.length === 0 ? null : <section className="oh-state-group">
            <h3 className="oh-state-heading">时间线 · {String(payload.events.length)}</h3>
            <ul className="oh-state-list">
              {payload.events.map((event) => <li className="oh-state-event" key={event.id}>
                <span className="oh-state-badge">第 {String(event.chapter)} 章</span>
                {event.storyTime === undefined ? null : <span className="oh-diag-meta">{event.storyTime}</span>}
                <span className="oh-state-name">{event.summary}</span>
              </li>)}
            </ul>
          </section>}
        </div>}
  </div>;
}

function StateLedgerPanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [books, setBooks] = useState<StateBookOption[]>([]);
  const [book, setBook] = useState("");
  const [payload, setPayload] = useState<StateLedgerPayload | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState<StateLedgerDraft | null | undefined>(undefined);
  const [versions, setVersions] = useState<readonly StateLedgerVersion[]>([]);

  const load = useCallback(async (nextBook: string) => {
    if (nextBook === "") return;
    setBusy(true);
    setError(undefined);
    try {
      const url = new URL(endpoint(STATE_LEDGER_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      url.searchParams.set("book", nextBook);
      const response = await fetch(`${url.pathname}${url.search}`);
      setPayload(await jsonOrThrow<StateLedgerPayload>(response));
      const draftUrl = new URL(endpoint(STATE_LEDGER_ROUTES.draft.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      draftUrl.searchParams.set("book", nextBook);
      setDraft(await jsonOrThrow<StateLedgerDraft | null>(await fetch(`${draftUrl.pathname}${draftUrl.search}`)));
      const historyUrl = new URL(endpoint(STATE_LEDGER_ROUTES.history.replace(/^\/oh-story\//u, ""), sessionId), "http://localhost");
      historyUrl.searchParams.set("book", nextBook);
      const history = await jsonOrThrow<{ readonly versions: readonly StateLedgerVersion[] }>(await fetch(`${historyUrl.pathname}${historyUrl.search}`));
      setVersions(history.versions);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "读取设定台账失败。");
    } finally {
      setBusy(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(endpoint(CREATIVE_INDEX_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId));
        const index = await jsonOrThrow<CreativeIndexPayload>(response);
        const options = index.books.map((entry) => ({
          label: entry.layout === "library" ? `${entry.name}（拆文库）` : entry.name,
          path: entry.layout === "library" ? `拆文库/${entry.name}` : entry.name
        }));
        setBooks(options);
        if (options[0] !== undefined) setBook((current) => current === "" ? options[0]!.path : current);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "读取书列表失败。");
      }
    })();
  }, [sessionId]);

  useEffect(() => {
    if (book !== "") void load(book);
  }, [book, load]);

  const toggle = useCallback(async (id: string, status: StateEntityStatus) => {
    if (!window.confirm(status === "archived" ? "停用这个实体？台账会保留证据，但不再参与一致性检查。" : "恢复这个实体？")) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(STATE_LEDGER_ROUTES.entity.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, id, action: status === "archived" ? "archive" : "activate", confirm: true })
      });
      await jsonOrThrow(response);
      setNotice(status === "archived" ? "已停用该实体。" : "已恢复该实体。");
      await load(book);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "修改实体失败。");
    } finally {
      setBusy(false);
    }
  }, [book, load, sessionId]);

  const draftAction = useCallback(async (action: "apply" | "reject") => {
    if (!window.confirm(action === "apply" ? "把草案实体/关系写入台账？写入前会校验证据，旧台账会留历史版本。" : "驳回这份草案？")) return;
    setBusy(true);
    setError(undefined);
    try {
      const path = action === "apply" ? STATE_LEDGER_ROUTES.draftApply : STATE_LEDGER_ROUTES.draftReject;
      const response = await fetch(endpoint(path.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, confirm: true })
      });
      await jsonOrThrow(response);
      setNotice(action === "apply" ? "草案已应用。" : "草案已驳回。");
      await load(book);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "草案操作失败。");
    } finally {
      setBusy(false);
    }
  }, [book, load, sessionId]);

  const rollback = useCallback(async (version: string) => {
    if (!window.confirm("回滚到该历史版本？当前台账会先留一份历史。")) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(STATE_LEDGER_ROUTES.rollback.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, version, confirm: true })
      });
      const result = await jsonOrThrow<{ readonly versions: readonly StateLedgerVersion[] }>(response);
      setVersions(result.versions);
      setNotice("台账已回滚。");
      await load(book);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "回滚失败。");
    } finally {
      setBusy(false);
    }
  }, [book, load, sessionId]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    <StateLedgerView
      payload={payload}
      books={books}
      book={book}
      busy={busy}
      error={error}
      notice={notice}
      draft={draft}
      versions={versions}
      onSelectBook={setBook}
      onRefresh={() => { void load(book); }}
      onToggleEntity={(id, status) => { void toggle(id, status); }}
      onDraftApply={() => { void draftAction("apply"); }}
      onDraftReject={() => { void draftAction("reject"); }}
      onRollback={(version) => { void rollback(version); }}
      onReveal={onReveal}
    />
  </div>;
}

registerWorkbenchFeature({
  id: "state-ledger",
  label: "设定台账",
  icon: "🗂",
  workbenches: ["story"],
  component: StateLedgerPanel
});
