import { useCallback, useEffect, useMemo, useState } from "react";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import styles from "./analysis-feature.css?inline";

type PanelKind = "all" | "entity" | "relation" | "timeline" | "foreshadow" | "scene";

interface EvidenceRef {
  readonly path: string;
  readonly line: number;
}

interface QueryRecord {
  readonly evidence?: readonly EvidenceRef[] | undefined;
  readonly evidenceText?: string | undefined;
  readonly name?: string | undefined;
  readonly title?: string | undefined;
  readonly label?: string | undefined;
  readonly type?: string | undefined;
  readonly kind?: string | undefined;
  readonly status?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly at?: string | undefined;
}

interface QueryHit {
  readonly book: string;
  readonly kind: string;
  readonly record: QueryRecord;
  readonly via?: "text" | "pinyin";
}

interface ParseSummary {
  readonly book: string;
  readonly entityCount: number;
  readonly relationCount: number;
  readonly timelineCount: number;
  readonly foreshadowCount: number;
  readonly sceneCount: number;
  readonly changed: boolean;
  readonly skipped: boolean;
  readonly failureCount: number;
  /** 覆盖率概要:sections 为有明确 scope 的二级分节数,extracted 为其中产出过记录的分节数。 */
  readonly coverage?: CoverageSummary;
  /** 本次重算的 diff;首次解析缺省;skipped 的书如实携带上次落盘的旧 diff。 */
  readonly lastDiff?: SidecarDiffRef;
}

/** 覆盖率概要(对齐 analysis-extract.ts CoverageReport 的计数部分)。 */
interface CoverageSummary {
  readonly sections?: number;
  readonly extracted?: number;
}

/** 伏笔状态变化(重解析 diff 项,对齐 analysis-report.ts ForeshadowStatusChange)。 */
interface ForeshadowStatusChangeRef {
  readonly title?: string;
  readonly from?: string;
  readonly to?: string;
}

/** 重解析 diff(对齐 analysis-report.ts SidecarDiff;关系增删为计数,客户端提示不展示)。 */
interface SidecarDiffRef {
  readonly addedEntities?: readonly string[];
  readonly removedEntities?: readonly string[];
  readonly foreshadowStatusChanges?: readonly ForeshadowStatusChangeRef[];
}

/** sidecar.coverage 的未识别分节(export 响应按需读取)。 */
interface EmptySectionRef {
  readonly path: string;
  readonly line: number;
}

interface CoverageReportRef {
  readonly empty?: readonly EmptySectionRef[];
}

/** GET /oh-story/analysis/export 响应(本面板只按需读 coverage.empty)。 */
interface ExportSidecar {
  readonly coverage?: CoverageReportRef;
}

/** POST /oh-story/foreshadows/import 响应(只消费计数)。 */
interface ImportResult {
  readonly imported?: number;
  readonly skipped?: number;
}

/** POST /oh-story/analysis/parse 响应:orphans 为 sidecar 保留但拆文库目录已消失的书。 */
interface ParseResponse {
  readonly books?: readonly ParseSummary[];
  readonly orphans?: readonly string[];
}

/** GET /oh-story/analysis/query 响应:staleBooks 为解析结果已过期、需重新解析的书;total 为分页下的命中总数。 */
interface QueryResponse {
  readonly hits?: readonly QueryHit[];
  readonly staleBooks?: readonly string[];
  readonly total?: number;
}

// 分页页大小:初次查询与「加载更多」都按此步进。
const PAGE_SIZE = 200;
// 证据锚点折叠阈值:不超过该条数全部平铺,超出折叠为 3 条 + 展开。
const MAX_VISIBLE_EVIDENCE = 3;

const KIND_OPTIONS: readonly { readonly value: PanelKind; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "entity", label: "实体" },
  { value: "relation", label: "关系" },
  { value: "timeline", label: "时间线" },
  { value: "foreshadow", label: "伏笔" },
  { value: "scene", label: "场景" }
];

function displayName(record: QueryRecord): string {
  return record.name ?? record.title ?? record.label ?? "(未命名)";
}

function displayMeta(kind: string, record: QueryRecord): string {
  if (kind === "entity") return record.type ?? "";
  if (kind === "timeline") return record.at ?? "";
  if (kind === "foreshadow") return record.status ?? "";
  return "";
}

/** Blob 下载:与 backup/diagnostics 面板的导出下载同一写法。 */
function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const anchor = globalThis.document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  globalThis.document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function EvidenceAnchors(props: {
  readonly record: QueryRecord;
  readonly onReveal: (path: string, line: number, offset: number) => void;
}) {
  const evidence = props.record.evidence ?? [];
  const [expanded, setExpanded] = useState(false);
  if (evidence.length === 0) return null;
  const visible = expanded ? evidence : evidence.slice(0, MAX_VISIBLE_EVIDENCE);
  return (
    <div className="oh-analysis-evidences">
      {visible.map((ref, index) => (
        <button
          key={`${String(index)}/${ref.path}:${String(ref.line)}`}
          type="button"
          className="oh-analysis-evidence"
          onClick={() => { props.onReveal(ref.path, ref.line, 0); }}
          title="在编辑器中打开证据行"
        >{ref.path}:{String(ref.line)}</button>
      ))}
      {evidence.length > MAX_VISIBLE_EVIDENCE && (
        <button type="button" className="oh-analysis-evidence-toggle" onClick={() => { setExpanded(!expanded); }}>
          {expanded ? "收起" : `展开全部（${String(evidence.length)} 条）`}
        </button>
      )}
    </div>
  );
}

type RenderBlock =
  | { readonly type: "hit"; readonly hit: QueryHit }
  | { readonly type: "group"; readonly from: string; readonly items: readonly QueryHit[] };

/** 关系命中按 record.from 分组(组序=首次出现序,组内保持原序),其余命中原序;只影响渲染,不改 hits 数据。 */
function buildRenderBlocks(hits: readonly QueryHit[]): RenderBlock[] {
  const groups = new Map<string, QueryHit[]>();
  const blocks: RenderBlock[] = [];
  for (const hit of hits) {
    if (hit.kind !== "relation") {
      blocks.push({ type: "hit", hit });
      continue;
    }
    const from = hit.record.from ?? "(未指定)";
    let items = groups.get(from);
    if (items === undefined) {
      items = [];
      groups.set(from, items);
      blocks.push({ type: "group", from, items });
    }
    items.push(hit);
  }
  return blocks;
}

export function AnalysisFeature(props: WorkbenchFeatureProps) {
  const [summaries, setSummaries] = useState<readonly ParseSummary[]>([]);
  const [orphans, setOrphans] = useState<readonly string[]>([]);
  const [staleBooks, setStaleBooks] = useState<readonly string[]>([]);
  const [book, setBook] = useState<string>("");
  const [kind, setKind] = useState<PanelKind>("all");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly QueryHit[]>([]);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  // 双解析按钮共用 busy 态:"auto"=增量、"force"=强制全量,undefined=空闲。
  const [parsing, setParsing] = useState<"auto" | "force" | undefined>(undefined);
  // 最近一次 parse 成功但 books 为空:拆文库还没有任何书,显示空态引导。
  const [libraryEmpty, setLibraryEmpty] = useState(false);
  // 命中总数来自 query 响应;响应未带 total 时(无法确定总数)不渲染分页 UI。
  const [total, setTotal] = useState<number | undefined>(undefined);
  // 「导出 JSON」与「加载更多」各自的进行中标记。
  const [exporting, setExporting] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // 重解析 diff 汇总:只统计本次真正重算的书(skipped 书携带的是上次落盘的旧 diff,不算「本次」)。
  const [diffNotice, setDiffNotice] = useState<{ readonly added: number; readonly removed: number; readonly changes: number } | undefined>(undefined);
  // 「导出 Markdown 报告」「导入追踪」进行中标记。
  const [exportingReport, setExportingReport] = useState(false);
  const [importing, setImporting] = useState(false);
  // 未识别节折叠列表:展开时按需读取 sidecar.coverage.empty(按书缓存,切书重折叠)。
  const [emptySections, setEmptySections] = useState<{ readonly book: string; readonly items: readonly EmptySectionRef[] } | undefined>(undefined);
  const [showEmptySections, setShowEmptySections] = useState(false);
  const [loadingEmptySections, setLoadingEmptySections] = useState(false);
  const busy = parsing !== undefined;

  const activeBook = book === "" ? undefined : book;

  // 当前书摘要:导入按钮等回调的 deps 依赖它,必须先于各 useCallback 声明(否则渲染期 TDZ)。
  const activeSummary = useMemo(
    () => summaries.find((item) => item.book === activeBook),
    [activeBook, summaries]
  );

  const loadQuery = useCallback(async (
    targetBook: string | undefined,
    targetKind: PanelKind,
    targetQuery: string,
    options: { readonly offset?: number; readonly append?: boolean } = {}
  ): Promise<void> => {
    const url = new URL(endpoint("analysis/query", props.sessionId));
    if (targetBook !== undefined) url.searchParams.set("book", targetBook);
    url.searchParams.set("kind", targetKind);
    url.searchParams.set("q", targetQuery);
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("offset", String(options.offset ?? 0));
    const response = await fetch(url.toString());
    if (!response.ok) {
      setNotice("查询失败,请先点「解析（增量）」。");
      return;
    }
    const payload = (await response.json()) as QueryResponse;
    const page = payload.hits ?? [];
    // append 只用于「加载更多」:追加当前页;其余查询(切书/切类型/搜索/重解析)都是整表替换。
    setHits((previous) => (options.append === true ? [...previous, ...page] : page));
    setTotal(payload.total);
    setStaleBooks(payload.staleBooks ?? []);
  }, [props.sessionId]);

  const parse = useCallback(async (mode: "auto" | "force"): Promise<void> => {
    setParsing(mode);
    setNotice(undefined);
    setDiffNotice(undefined);
    try {
      const response = await fetch(endpoint("analysis/parse", props.sessionId), {
        method: "POST",
        // 增量解析发空 body(服务端默认 auto);强制全量显式携带 mode。
        ...(mode === "force"
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "force" }) }
          : {})
      });
      if (!response.ok) {
        setNotice("解析失败,拆文库可能不存在。");
        return;
      }
      const payload = (await response.json()) as ParseResponse;
      const books = payload.books ?? [];
      setSummaries(books);
      setOrphans(payload.orphans ?? []);
      setLibraryEmpty(books.length === 0);
      // diff 提示只统计本次真正重算的书;关系增删计数不在提示文案中,不参与门槛。
      let added = 0;
      let removed = 0;
      let changes = 0;
      for (const item of books) {
        if (item.skipped) continue;
        added += item.lastDiff?.addedEntities?.length ?? 0;
        removed += item.lastDiff?.removedEntities?.length ?? 0;
        changes += item.lastDiff?.foreshadowStatusChanges?.length ?? 0;
      }
      setDiffNotice(added + removed + changes > 0 ? { added, removed, changes } : undefined);
      // 书选择器默认选中第一本,保证面板开箱有内容。
      const nextBook = books[0]?.book;
      if (nextBook !== undefined) {
        setBook(nextBook);
        await loadQuery(nextBook, kind, query);
      } else {
        setHits([]);
      }
    } finally {
      setParsing(undefined);
    }
  }, [loadQuery, props.sessionId]);

  useEffect(() => {
    void parse("auto");
  }, [parse]);

  const exportJson = useCallback(async (): Promise<void> => {
    if (activeBook === undefined) return;
    setExporting(true);
    setNotice(undefined);
    try {
      const url = new URL(endpoint("analysis/export", props.sessionId), globalThis.location.origin);
      url.searchParams.set("book", activeBook);
      const response = await fetch(url.toString());
      if (!response.ok) {
        setNotice("导出失败,该书可能尚未解析。");
        return;
      }
      // 服务端已按缩进格式输出 sidecar,直接透传 Blob 保留原格式。
      downloadBlob(`${activeBook}.analysis.json`, await response.blob());
    } finally {
      setExporting(false);
    }
  }, [activeBook, props.sessionId]);

  const exportReport = useCallback(async (): Promise<void> => {
    if (activeBook === undefined) return;
    setExportingReport(true);
    setNotice(undefined);
    try {
      const url = new URL(endpoint("analysis/report", props.sessionId), globalThis.location.origin);
      url.searchParams.set("book", activeBook);
      const response = await fetch(url.toString());
      if (!response.ok) {
        setNotice("报告导出失败,该书可能尚未解析。");
        return;
      }
      downloadBlob(`${activeBook}.拆书报告.md`, await response.blob());
    } finally {
      setExportingReport(false);
    }
  }, [activeBook, props.sessionId]);

  const importForeshadows = useCallback(async (): Promise<void> => {
    if (activeBook === undefined) return;
    const count = activeSummary?.foreshadowCount ?? 0;
    const confirmed = globalThis.confirm(
      `确认把「${activeBook}」的 ${String(count)} 条伏笔导入追踪清单？已存在的同名伏笔会跳过。`
    );
    if (!confirmed) return;
    setImporting(true);
    setNotice(undefined);
    try {
      // 路由与服务端最终实现对齐:POST /oh-story/foreshadows/import,只读 book;
      // confirm 字段按约定随请求携带(jsonBody 宽松解析,服务端不校验)。
      const response = await fetch(endpoint("foreshadows/import", props.sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book: activeBook, confirm: true })
      });
      if (!response.ok) {
        setNotice("导入失败,该书可能尚未解析。");
        return;
      }
      const payload = (await response.json()) as ImportResult;
      setNotice(`已导入 ${String(payload.imported ?? 0)} 条,跳过 ${String(payload.skipped ?? 0)} 条。`);
    } finally {
      setImporting(false);
    }
  }, [activeBook, activeSummary, props.sessionId]);

  // 加载更多:offset 取已加载数,与按 PAGE_SIZE 步进等价,且页间结果变动时不会出现空洞/重复。
  const loadMore = useCallback(async (): Promise<void> => {
    setLoadingMore(true);
    try {
      await loadQuery(activeBook, kind, query, { offset: hits.length, append: true });
    } finally {
      setLoadingMore(false);
    }
  }, [activeBook, hits.length, kind, loadQuery, query]);

  const onSearch = useCallback(async (): Promise<void> => {
    setNotice(undefined);
    await loadQuery(activeBook, kind, query);
  }, [activeBook, kind, loadQuery, query]);

  // 未识别节列表按需读取:展开且缓存不是当前书时才发请求。
  const loadEmptySections = useCallback(async (targetBook: string): Promise<void> => {
    setLoadingEmptySections(true);
    try {
      const url = new URL(endpoint("analysis/export", props.sessionId), globalThis.location.origin);
      url.searchParams.set("book", targetBook);
      const response = await fetch(url.toString());
      if (!response.ok) {
        setNotice("读取未识别节失败,该书可能尚未解析。");
        return;
      }
      const sidecar = (await response.json()) as ExportSidecar;
      setEmptySections({ book: targetBook, items: sidecar.coverage?.empty ?? [] });
    } finally {
      setLoadingEmptySections(false);
    }
  }, [props.sessionId]);

  const onToggleEmptySections = useCallback((): void => {
    const next = !showEmptySections;
    setShowEmptySections(next);
    if (next && activeBook !== undefined && emptySections?.book !== activeBook) {
      void loadEmptySections(activeBook);
    }
  }, [activeBook, emptySections?.book, loadEmptySections, showEmptySections]);

  // 切书后折叠未识别节列表,避免展示上一本书的数据;再展开时按新书重新读取。
  useEffect(() => {
    setShowEmptySections(false);
  }, [activeBook]);

  const counts = useMemo(() => {
    const summary = activeSummary;
    if (summary === undefined) return undefined;
    // 覆盖率只在有分节文档(sections>0)时展示;服务端无分节文档时概要为 {0,0}。
    const coverage = summary.coverage;
    const coverageText = (coverage?.sections ?? 0) > 0
      ? ` · 覆盖 ${String(coverage?.extracted ?? 0)}/${String(coverage?.sections)} 节`
      : "";
    return `实体 ${String(summary.entityCount)} · 关系 ${String(summary.relationCount)} · 时间线 ${String(summary.timelineCount)} · 伏笔 ${String(summary.foreshadowCount)} · 场景 ${String(summary.sceneCount)}${coverageText}`;
  }, [activeSummary]);

  // 当前书尚无摘要(未选中/解析结果为空)时徽标与导入按钮不显示。
  const failureCount = activeSummary?.failureCount ?? 0;
  const foreshadowCount = activeSummary?.foreshadowCount ?? 0;

  const blocks = useMemo(() => buildRenderBlocks(hits), [hits]);

  return (
    <div className="oh-analysis">
      <style>{styles}</style>
      <div className="oh-analysis-row oh-analysis-actions">
        <select aria-label="选择书" value={book} onChange={(event) => { setBook(event.target.value); void loadQuery(event.target.value === "" ? undefined : event.target.value, kind, query); }}>
          {summaries.length === 0 && <option value="">（尚无解析结果）</option>}
          {summaries.map((summary) => <option key={summary.book} value={summary.book}>{summary.book}</option>)}
        </select>
        <button type="button" className="oh-analysis-primary" disabled={busy} onClick={() => { void parse("auto"); }}>{parsing === "auto" ? "解析中…" : "解析（增量）"}</button>
        <button type="button" disabled={busy} onClick={() => { void parse("force"); }}>{parsing === "force" ? "解析中…" : "强制全量"}</button>
        <button type="button" disabled={activeBook === undefined || exporting} onClick={() => { void exportJson(); }}>导出 JSON</button>
        <button type="button" disabled={activeBook === undefined || exportingReport} onClick={() => { void exportReport(); }}>导出 Markdown 报告</button>
        <button type="button" disabled={activeBook === undefined || foreshadowCount === 0 || importing} onClick={() => { void importForeshadows(); }}>{`把 ${String(foreshadowCount)} 条伏笔导入追踪`}</button>
        <button type="button" onClick={props.onClose} aria-label="关闭拆书结构化面板">×</button>
      </div>
      <div className="oh-analysis-row">
        <div className="oh-analysis-kinds" role="tablist" aria-label="类型筛选">
          {KIND_OPTIONS.map((option) => <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={kind === option.value}
            onClick={() => { setKind(option.value); void loadQuery(activeBook, option.value, query); }}
          >{option.label}</button>)}
        </div>
      </div>
      <div className="oh-analysis-row">
        <input
          aria-label="搜索结构化记录"
          placeholder="搜索名称/标题子串…"
          value={query}
          onChange={(event) => { setQuery(event.target.value); }}
          onKeyDown={(event) => { if (event.key === "Enter") void onSearch(); }}
        />
        <button type="button" onClick={() => { void onSearch(); }}>搜索</button>
      </div>
      {counts !== undefined && (
        <div className="oh-analysis-counts">
          {counts}
          {failureCount > 0 && <span className="oh-analysis-failures">{`${String(failureCount)} 个文件读取失败`}</span>}
          <button type="button" className="oh-analysis-link" onClick={onToggleEmptySections}>{showEmptySections ? "收起未识别节" : "查看未识别节"}</button>
        </div>
      )}
      {showEmptySections && (
        <div className="oh-analysis-empty-sections">
          {loadingEmptySections && <div className="oh-analysis-hint">读取中…</div>}
          {!loadingEmptySections && emptySections !== undefined && emptySections.book === activeBook && (
            emptySections.items.length === 0
              ? <div className="oh-analysis-hint">没有未识别的分节。</div>
              : emptySections.items.map((section, itemIndex) => (
                <button
                  key={`${String(itemIndex)}/${section.path}:${String(section.line)}`}
                  type="button"
                  className="oh-analysis-evidence"
                  onClick={() => { props.onReveal(section.path, section.line, 0); }}
                  title="在编辑器中打开分节起始行"
                >{section.path}:{String(section.line)}</button>
              ))
          )}
        </div>
      )}
      {orphans.length > 0 && (
        <div className="oh-analysis-notice oh-analysis-warn">{`${String(orphans.length)} 本书的拆文库目录已消失（解析结果保留，目录已不存在）`}</div>
      )}
      {staleBooks.length > 0 && (
        <div className="oh-analysis-notice oh-analysis-warn">{`以下书的解析结果已过期，请重新解析：${staleBooks.join("、")}`}</div>
      )}
      {diffNotice !== undefined && (
        <div className="oh-analysis-notice">{`本次新增 ${String(diffNotice.added)} 实体 / 移除 ${String(diffNotice.removed)} 实体 / 伏笔状态变化 ${String(diffNotice.changes)}`}</div>
      )}
      {notice !== undefined && <div className="oh-analysis-notice">{notice}</div>}
      {total !== undefined && hits.length > 0 && (
        <div className="oh-analysis-counts">{`共 ${String(total)} 条，当前 ${String(hits.length)} 条`}</div>
      )}
      <ul className="oh-analysis-hits">
        {blocks.map((block, index) => {
          if (block.type === "group") {
            return (
              <li key={`group:${block.from}`} className="oh-analysis-group">
                <div className="oh-analysis-group-head">{block.from}</div>
                <div className="oh-analysis-group-items">
                  {block.items.map((relHit, itemIndex) => (
                    <div key={`${String(itemIndex)}:${relHit.record.to ?? ""}`} className="oh-analysis-group-item">
                      <div className="oh-analysis-hit-head">
                        <strong>{relHit.record.to ?? "(未命名)"}</strong>
                        {relHit.record.kind !== undefined && <span className="oh-analysis-meta">{`· ${relHit.record.kind}`}</span>}
                        {relHit.via === "pinyin" && <span className="oh-analysis-via">拼音</span>}
                      </div>
                      <EvidenceAnchors record={relHit.record} onReveal={props.onReveal} />
                      {relHit.record.evidenceText !== undefined && relHit.record.evidenceText !== "" && (
                        <div className="oh-analysis-snippet">{relHit.record.evidenceText}</div>
                      )}
                    </div>
                  ))}
                </div>
              </li>
            );
          }
          const hit = block.hit;
          return (
            <li key={`${hit.book}/${hit.kind}/${displayName(hit.record)}/${String(index)}`}>
              <div className="oh-analysis-hit-head">
                <strong>{displayName(hit.record)}</strong>
                <span className="oh-analysis-tag">{hit.kind}</span>
                {hit.via === "pinyin" && <span className="oh-analysis-via">拼音</span>}
                {displayMeta(hit.kind, hit.record) !== "" && <span className="oh-analysis-meta">{displayMeta(hit.kind, hit.record)}</span>}
              </div>
              <EvidenceAnchors record={hit.record} onReveal={props.onReveal} />
              {hit.record.evidenceText !== undefined && hit.record.evidenceText !== "" && (
                <div className="oh-analysis-snippet">{hit.record.evidenceText}</div>
              )}
            </li>
          );
        })}
      </ul>
      {total !== undefined && hits.length > 0 && hits.length < total && (
        <div className="oh-analysis-row">
          <button type="button" disabled={loadingMore} onClick={() => { void loadMore(); }}>加载更多（共 {String(total)} 条）</button>
        </div>
      )}
      {hits.length === 0 && (libraryEmpty
        ? <div className="oh-analysis-empty">{"拆文库为空——先用拆书技能生成 拆文库/<书名>/ 再解析"}</div>
        : <div className="oh-analysis-empty">无命中。换个关键词,或点「解析（增量）」。</div>)}
    </div>
  );
}

registerWorkbenchFeature({ id: "analysis", label: "拆书结构化", icon: "◈", workbenches: ["story"], component: AnalysisFeature });