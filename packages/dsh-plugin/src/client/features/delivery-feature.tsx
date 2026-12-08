import { useCallback, useEffect, useState } from "react";
import { CREATIVE_INDEX_ROUTES, type CreativeIndexPayload } from "../../services/creative-index-contract.js";
import {
  DELIVERY_FORMATS,
  DELIVERY_PLATFORMS,
  DELIVERY_ROUTES,
  PLATFORM_LABELS,
  type DeliveryExportResult,
  type DeliveryFormat,
  type DeliveryFormatCheck,
  type DeliveryPlatform
} from "../../services/delivery-contract.js";
import { endpoint } from "../workbench-ui.js";
import { registerWorkbenchFeature, type WorkbenchFeatureProps } from "./registry.js";
import diagStyles from "./diagnostics-feature.css?inline";
import deliveryStyles from "./delivery-feature.css?inline";

const STYLES = `${diagStyles}\n${deliveryStyles}`;

async function jsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${String(response.status)}`);
  return payload;
}

export interface DeliveryViewProps {
  readonly books: readonly string[];
  readonly book: string;
  readonly format: DeliveryFormat;
  readonly platform: DeliveryPlatform;
  readonly cover: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly exported?: DeliveryExportResult | undefined;
  readonly check?: DeliveryFormatCheck | undefined;
  readonly onBook: (book: string) => void;
  readonly onFormat: (format: DeliveryFormat) => void;
  readonly onPlatform: (platform: DeliveryPlatform) => void;
  readonly onCover: (cover: string) => void;
  readonly onCheck: () => void;
  readonly onExport: () => void;
}

const FORMAT_LABELS: Readonly<Record<DeliveryFormat, string>> = {
  epub: "EPUB 3",
  docx: "DOCX",
  txt: "TXT"
};

function statusLabel(status: string): string {
  return status === "fail" ? "失败" : status === "warn" ? "提醒" : "通过";
}

export function DeliveryView({
  books, book, format, platform, cover, busy, error, exported, check, onBook, onFormat, onPlatform, onCover, onCheck, onExport
}: DeliveryViewProps): JSX.Element {
  return <div className="oh-diag-body" aria-busy={busy}>
    <div className="oh-diag-bar">
      <span className="oh-diag-meta">发布交付</span>
      <div className="oh-diag-actions">
        <select className="oh-delivery-select" value={book} onChange={(event) => { onBook(event.target.value); }}>
          {books.length === 0 ? <option value="">（没有可导出的书）</option> : null}
          {books.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <select className="oh-delivery-format" value={format} onChange={(event) => { onFormat(event.target.value as DeliveryFormat); }}>
          {DELIVERY_FORMATS.map((item) => <option key={item} value={item}>{FORMAT_LABELS[item]}</option>)}
        </select>
        <select className="oh-delivery-platform" value={platform} onChange={(event) => { onPlatform(event.target.value as DeliveryPlatform); }}>
          {DELIVERY_PLATFORMS.map((item) => <option key={item} value={item}>{PLATFORM_LABELS[item]}</option>)}
        </select>
        {format !== "epub" ? null : <input
          className="oh-delivery-cover"
          placeholder="封面（可选，PNG/JPEG 工作区相对路径）"
          value={cover}
          onChange={(event) => { onCover(event.target.value); }}
        />}
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onCheck}>格式检查</button>
        <button type="button" className="oh-diag-action" disabled={busy || book === ""} onClick={onExport}>导出</button>
      </div>
    </div>
    {error !== undefined ? <p className="oh-diag-error" role="alert">{error}</p> : null}
    {exported === undefined ? null : <div className="oh-delivery-result">
      <p>已导出 <code>{exported.path}</code>（{String(exported.bytes)} 字节，{String(exported.chapters)} 章）。</p>
    </div>}
    {check === undefined
      ? <div className="oh-diag-empty">
        <p>选一本书和平台，先格式检查再导出。</p>
        <p className="oh-diag-meta">EPUB/DOCX 用 store-only ZIP 生成，产物写书目录的 `发布/`，不覆盖已有文件。</p>
      </div>
      : <section className="oh-delivery-check" data-status={check.status}>
        <h3>{check.platformLabel} · {statusLabel(check.status)} · {String(check.chapters)} 章 / {String(check.totalChars)} 字</h3>
        <ul>
          {check.items.map((item, index) => <li key={`${item.code}:${String(index)}`} data-status={item.status}>
            <span className="oh-relation-badge" data-tone={item.status === "fail" ? "due" : item.status === "warn" ? "open" : "pass"}>{statusLabel(item.status)}</span>
            <span>{item.chapter === undefined ? item.message : `${item.chapter}：${item.message}`}</span>
          </li>)}
        </ul>
      </section>}
  </div>;
}

function DeliveryPanel({ sessionId }: WorkbenchFeatureProps): JSX.Element {
  const [books, setBooks] = useState<string[]>([]);
  const [book, setBook] = useState("");
  const [format, setFormat] = useState<DeliveryFormat>("epub");
  const [platform, setPlatform] = useState<DeliveryPlatform>("qidian");
  const [cover, setCover] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [exported, setExported] = useState<DeliveryExportResult | undefined>(undefined);
  const [check, setCheck] = useState<DeliveryFormatCheck | undefined>(undefined);

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(endpoint(CREATIVE_INDEX_ROUTES.get.replace(/^\/oh-story\//u, ""), sessionId));
        const index = await jsonOrThrow<CreativeIndexPayload>(response);
        const names = index.books.filter((entry) => entry.chapters > 0).map((entry) => entry.layout === "library" ? `拆文库/${entry.name}` : entry.name);
        setBooks(names);
        setBook((current) => current === "" ? names[0] ?? "" : current);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : "读取书列表失败。");
      }
    })();
  }, [sessionId]);

  const inspect = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(DELIVERY_ROUTES.check.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, platform })
      });
      setCheck(await jsonOrThrow<DeliveryFormatCheck>(response));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "格式检查失败。");
    } finally {
      setBusy(false);
    }
  }, [book, platform, sessionId]);

  const runExport = useCallback(async () => {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint(DELIVERY_ROUTES.export.replace(/^\/oh-story\//u, ""), sessionId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, format, platform, cover: cover === "" ? undefined : cover, confirm: true })
      });
      const result = await jsonOrThrow<DeliveryExportResult>(response);
      setExported(result);
      if (result.check !== null) setCheck(result.check);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "导出失败。");
    } finally {
      setBusy(false);
    }
  }, [book, format, platform, cover, sessionId]);

  return <div className="oh-diag-panel">
    <style>{STYLES}</style>
    <DeliveryView
      books={books}
      book={book}
      format={format}
      platform={platform}
      cover={cover}
      busy={busy}
      error={error}
      exported={exported}
      check={check}
      onBook={setBook}
      onFormat={setFormat}
      onPlatform={setPlatform}
      onCover={setCover}
      onCheck={() => { void inspect(); }}
      onExport={() => { void runExport(); }}
    />
  </div>;
}

registerWorkbenchFeature({
  id: "delivery",
  label: "发布交付",
  icon: "📦",
  workbenches: ["story"],
  component: DeliveryPanel
});
