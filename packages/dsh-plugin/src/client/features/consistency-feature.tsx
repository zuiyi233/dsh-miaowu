import { useCallback, useEffect, useRef, useState } from "react";
import {
  CONSISTENCY_ROUTES,
  type ConsistencyChapter,
  type ConsistencyFinding,
  type ConsistencyReport,
  type ConsistencyRule,
  type ConsistencySnoozeResult
} from "../../services/consistency-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import consistencyStyles from "./consistency-feature.css?inline";

/**
 * 「一致性」面板：GET 只读检查，唯一写入是「忽略此条」→ POST snooze。
 * 错误原文直接显示，不静默；展示组件 ConsistencyView 可脱离 fetch 做 SSR 测试。
 */

const STYLES = `${diagStyles}\n${consistencyStyles}`;

const RULE_LABELS: Readonly<Record<ConsistencyRule, string>> = {
  "alias-ambiguity": "别名歧义",
  "relation-conflict": "关系冲突",
  "location-conflict": "地点冲突",
  "premature-reveal": "提前揭示",
  "character-state": "角色状态",
  "character-location": "角色位置",
  "ledger-relation": "台账关系",
  "ledger-timeline": "台账时间线",
  "ledger-alias": "台账别名"
};

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

function chapterText(chapter: ConsistencyChapter): string {
  if (chapter.ordinal === null) return chapter.title;
  const suffix = chapter.title.replace(/^第0*\d+章[\s_·—–-]*/u, "").trim();
  return suffix === "" ? `第 ${String(chapter.ordinal)} 章` : `第 ${String(chapter.ordinal)} 章 · ${suffix}`;
}

function chapterLabel(chapter: ConsistencyChapter): string {
  return chapter.ordinal === null ? chapter.title : `第 ${String(chapter.ordinal)} 章`;
}

export interface ConsistencyViewProps {
  readonly report: ConsistencyReport;
  readonly busy: boolean;
  readonly onRefresh: () => void;
  readonly onSelectChapter: (path: string) => void;
  readonly onSnooze: (finding: ConsistencyFinding) => void;
  readonly onException?: ((finding: ConsistencyFinding) => void) | undefined;
  readonly onReveal?: ((path: string, line: number, offset: number) => void) | undefined;
  readonly notice?: string | undefined;
  readonly error?: string | undefined;
}

/** 纯展示组件：只吃 props，可在 SSR/测试里直接渲染。 */
export function ConsistencyView({
  report,
  busy,
  onRefresh,
  onSelectChapter,
  onSnooze,
  onException,
  onReveal,
  notice,
  error
}: ConsistencyViewProps): JSX.Element {
  const { book, chapter, chapters, findings, counts, skipped } = report;
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">
        {book.title}{book.root === "" ? "" : ` · ${book.root}`} · {String(book.settingFiles)} 个设定文件
        {" · "}{String(book.entities)} 个实体 · 生成于 {report.generatedAt}
      </span>
      <div className="oh-diag-actions">
        <button type="button" className="oh-diag-action" disabled={busy} onClick={onRefresh}>重新检查</button>
      </div>
    </div>
    <div className="oh-consistency-chapter-bar">
      <label htmlFor="oh-consistency-chapter-select">检查章节</label>
      <select
        id="oh-consistency-chapter-select"
        className="oh-consistency-select"
        value={chapter?.path ?? ""}
        disabled={busy || chapters.length === 0}
        onChange={(event) => { onSelectChapter(event.currentTarget.value); }}
      >
        {chapters.length === 0
          ? <option value="">没有章节</option>
          : chapters.map((item) => <option key={item.path} value={item.path}>{chapterText(item)}</option>)}
      </select>
      <span className="oh-consistency-chapter-meta">
        {chapter === null ? "尚未选择章节。" : `当前：${chapterLabel(chapter)}`}
      </span>
    </div>
    <div className="oh-diag-chips" role="group" aria-label="问题汇总">
      <span className="oh-diag-chip" data-kind="p1">P1 {String(counts.P1)}</span>
      <span className="oh-diag-chip" data-kind="p2">P2 {String(counts.P2)}</span>
      <span className="oh-diag-chip" data-kind="snoozed">已忽略 {String(counts.snoozed)}</span>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {notice !== undefined ? <p className="oh-diag-notice" role="status">{notice}</p> : null}
    {skipped.length === 0
      ? null
      : <details className="oh-consistency-skipped">
        <summary>降级说明（{String(skipped.length)}）</summary>
        <ul>{skipped.map((reason) => <li key={reason}>{reason}</li>)}</ul>
      </details>}
    <div className="oh-diag-groups">
      <section className="oh-diag-group">
        <h3 className="oh-diag-group-title">
          发现 {String(findings.length)} 条
          {counts.snoozed > 0 ? ` · 已忽略 ${String(counts.snoozed)} 条` : ""}
        </h3>
        {findings.length === 0
          ? <p className="oh-consistency-empty">
            {chapter === null ? "没有可检查的章节。" : "本章没有发现一致性问题。"}
          </p>
          : <div className="oh-consistency-findings">
            {findings.map((finding) => <article
              key={finding.id}
              className="oh-consistency-finding"
              data-level={finding.level}
            >
              <div className="oh-consistency-finding-head">
                <span className="oh-diag-severity" data-severity={finding.level}>{finding.level}</span>
                <span className="oh-consistency-rule">{RULE_LABELS[finding.rule]}</span>
                <span className="oh-consistency-subject">{finding.subject}</span>
              </div>
              <p className="oh-consistency-message">{finding.message}</p>
              <div className="oh-consistency-evidence">
                {finding.evidence.map((evidence) => <button
                  key={`${evidence.path}:${String(evidence.line)}`}
                  type="button"
                  className="oh-consistency-evidence-button"
                  title={evidence.text ?? evidence.path}
                  onClick={() => { onReveal?.(evidence.path, evidence.line, 0); }}
                >{evidence.path}:{String(evidence.line)}</button>)}
              </div>
              <div className="oh-consistency-actions">
                <button
                  type="button"
                  className="oh-consistency-snooze"
                  disabled={busy}
                  onClick={() => { onSnooze(finding); }}
                >忽略此条</button>
                {onException === undefined || finding.evidence[0]?.text === undefined ? null : <button
                  type="button"
                  className="oh-consistency-snooze"
                  disabled={busy}
                  onClick={() => { onException(finding); }}
                >登记例外</button>}
              </div>
            </article>)}
          </div>}
      </section>
    </div>
  </div>;
}

function ConsistencyPanel({ sessionId, onReveal }: WorkbenchFeatureProps): JSX.Element {
  const [report, setReport] = useState<ConsistencyReport | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState<string | undefined>(undefined);
  const requestId = useRef(0);
  // 当前“用户想看”的章节路径：切章时立刻更新，避免忽略请求结束时用旧章节覆盖新选择。
  const activeChapter = useRef<string | undefined>(undefined);
  const busy = pending !== undefined;

  const load = useCallback(async (chapterPath: string | undefined, signal?: AbortSignal): Promise<void> => {
    const id = ++requestId.current;
    setPending("check");
    setError(undefined);
    setNotice(undefined);
    try {
      const url = new URL(endpoint("consistency", sessionId));
      if (chapterPath !== undefined && chapterPath !== "") url.searchParams.set("chapter", chapterPath);
      const response = await fetch(url.toString(), signal === undefined ? undefined : { signal });
      const payload = await jsonOrThrow<ConsistencyReport>(response);
      if (id !== requestId.current) return;
      activeChapter.current = payload.chapter?.path;
      setReport(payload);
    } catch (failure) {
      if (id !== requestId.current) return;
      if (failure instanceof DOMException && failure.name === "AbortError") return;
      setError(failure instanceof Error ? failure.message : "读取一致性报告失败。");
    } finally {
      if (id === requestId.current) setPending(undefined);
    }
  }, [sessionId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(undefined, controller.signal);
    return () => { controller.abort(); };
  }, [load]);

  const refresh = useCallback((): void => {
    void load(report?.chapter?.path);
  }, [load, report]);

  const selectChapter = useCallback((path: string): void => {
    activeChapter.current = path;
    void load(path);
  }, [load]);

  const snooze = useCallback(async (finding: ConsistencyFinding): Promise<void> => {
    const current = report?.chapter;
    if (current === undefined || current === null) return;
    const confirmed = globalThis.confirm(
      `忽略本章的「${finding.message}」？\n`
      + "将把这条指纹写入 .oh-story/consistency-snooze.json，"
      + "之后同一章的同类提示不再显示。"
    );
    if (!confirmed) return;
    setPending("snooze");
    setError(undefined);
    setNotice(undefined);
    try {
      const response = await fetch(endpoint(CONSISTENCY_ROUTES.snooze.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          confirm: true,
          fingerprint: finding.id,
          chapterPath: current.path
        })
      });
      const result = await jsonOrThrow<ConsistencySnoozeResult>(response);
      // 忽略请求期间用户可能已切到别的章：只在仍停在被忽略的那一章时重载，
      // 否则不要用点击时的旧 path 覆盖用户刚切到的新章。
      if (activeChapter.current === current.path) {
        await load(current.path);
      }
      setNotice(result.added
        ? `已忽略：${RULE_LABELS[finding.rule]} · ${finding.subject}`
        : "这条已经在忽略列表中。");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "写入忽略记录失败。");
    } finally {
      setPending(undefined);
    }
  }, [load, report, sessionId]);

  const registerException = useCallback(async (finding: ConsistencyFinding) => {
    const evidence = finding.evidence[0];
    if (evidence === undefined || evidence.text === undefined) return;
    const reason = window.prompt("登记为作者确认的例外，写一句原因：", "作者确认这是设定内的例外");
    if (reason === null || reason.trim() === "") return;
    setPending("exception");
    setError(undefined);
    try {
      const response = await fetch(endpoint("consistency/exceptions", sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chapterPath: evidence.path, quote: evidence.text, reason: reason.trim(), confirm: true })
      });
      await jsonOrThrow(response);
      setNotice("已登记例外；重新检查后同类段落会被跳过。");
      await load(activeChapter.current);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "登记例外失败。");
    } finally {
      setPending(undefined);
    }
  }, [load, sessionId]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    {report === undefined
      ? <div className="oh-diag-state">
        {error !== undefined
          ? <>
            <p className="oh-diag-error" role="alert">{error}</p>
            <button type="button" className="oh-diag-action" disabled={busy} onClick={refresh}>重试</button>
          </>
          : <p className="oh-diag-meta">{busy ? "正在检查…" : "尚无报告，点「重新检查」重试。"}</p>}
      </div>
      : <ConsistencyView
        report={report}
        busy={busy}
        onRefresh={refresh}
        onSelectChapter={selectChapter}
        onException={(finding) => { void registerException(finding); }}
        onSnooze={(finding) => { void snooze(finding); }}
        onReveal={onReveal}
        notice={notice}
        error={error}
      />}
  </div>;
}

registerWorkbenchFeature({
  id: "consistency",
  label: "一致性",
  icon: "🔎",
  workbenches: ["story"],
  component: ConsistencyPanel
});
