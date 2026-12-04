import { useLayoutEffect, useRef } from "react";
import { ohStoryEndpointUrl } from "./workbench-ui.js";

/**
 * 工作台样式表由服务端 `/api/oh-story/workbench.css` 统一提供(构建产出 lib/workbench.css),
 * 客户端只在 <head> 里挂一张 link:CSS 不再随 JS 内联,可命中浏览器缓存,也让样式与插件
 * 版本解耦。DSH 的 webserver/index-inject 会在首屏 HTML 里注入同一个 #oh-story-workbench-css,
 * 这里负责动态重载、非注入宿主与 401/503 抖动时的重建与重试。
 */
export const WORKBENCH_STYLESHEET_ID = "oh-story-workbench-css";
export const WORKBENCH_CSS_API_PATH = "/api/oh-story/workbench.css";
export const MAX_STYLESHEET_RETRIES = 3;

function scheduleWorkbenchStylesheetRetry(doc: Document, failedLink: HTMLLinkElement, attempt: number): void {
  if (attempt >= MAX_STYLESHEET_RETRIES || failedLink.dataset.ohStoryCssRetrying === "1") return;
  failedLink.dataset.ohStoryCssRetrying = "1";
  const baseUrl = ohStoryEndpointUrl("workbench.css");
  globalThis.setTimeout(() => {
    if (doc.head == null) return;
    const current = doc.getElementById(WORKBENCH_STYLESHEET_ID);
    if (current !== null && current !== failedLink) return;
    if (current !== null) current.remove();
    const nextAttempt = attempt + 1;
    const next = doc.createElement("link");
    next.id = WORKBENCH_STYLESHEET_ID;
    next.rel = "stylesheet";
    next.dataset.ohStoryCssRetries = String(nextAttempt);
    const retryUrl = `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}retry=${String(nextAttempt)}`;
    next.href = retryUrl;
    attachWorkbenchStylesheetListeners(doc, next, nextAttempt);
    doc.head.appendChild(next);
  }, 600 * (attempt + 1));
}

function attachWorkbenchStylesheetListeners(doc: Document, link: HTMLLinkElement, attempt: number): void {
  if (link.dataset.ohStoryCssObserved === "1") return;
  link.dataset.ohStoryCssObserved = "1";
  link.addEventListener("load", () => {
    link.dataset.ohStoryCssState = "loaded";
  }, { once: true });
  link.addEventListener("error", () => {
    link.dataset.ohStoryCssState = "error";
    scheduleWorkbenchStylesheetRetry(doc, link, attempt);
  }, { once: true });
}

/**
 * Ensure the shared external workbench stylesheet is linked once in `<head>`.
 * The host may already have injected it on first paint; this fallback covers dynamic
 * plugin reloads, non-injected hosts, and transient 401/503 retries without bundling CSS.
 */
export function ensureWorkbenchStylesheet(doc: Document | null | undefined): void {
  if (doc?.head == null || typeof doc.getElementById !== "function" || typeof doc.createElement !== "function") return;
  const existing = doc.getElementById(WORKBENCH_STYLESHEET_ID);
  if (existing !== null) {
    if (existing instanceof HTMLLinkElement) {
      if (existing.dataset.ohStoryCssState === "loaded" || existing.sheet !== null) {
        existing.dataset.ohStoryCssState = "loaded";
        return;
      }
      const retries = Number.parseInt(existing.dataset.ohStoryCssRetries ?? "0", 10) || 0;
      if (existing.dataset.ohStoryCssState === "error") {
        scheduleWorkbenchStylesheetRetry(doc, existing, retries);
        return;
      }
      attachWorkbenchStylesheetListeners(doc, existing, retries);
      const perf = typeof globalThis.performance === "object" && typeof globalThis.performance.getEntriesByName === "function"
        ? globalThis.performance.getEntriesByName(existing.href)
        : [];
      if (doc.readyState === "complete" && existing.sheet === null && perf.length > 0) {
        existing.dataset.ohStoryCssState = "error";
        scheduleWorkbenchStylesheetRetry(doc, existing, retries);
      }
    }
    return;
  }
  const link = doc.createElement("link");
  link.id = WORKBENCH_STYLESHEET_ID;
  link.rel = "stylesheet";
  link.dataset.ohStoryCssRetries = "0";
  link.href = ohStoryEndpointUrl("workbench.css");
  attachWorkbenchStylesheetListeners(doc, link, 0);
  doc.head.appendChild(link);
}

export function useWorkbenchStylesheet(doc?: Document | null): void {
  useLayoutEffect(() => {
    ensureWorkbenchStylesheet(doc ?? (typeof globalThis.document === "object" ? globalThis.document : undefined));
  }, [doc]);
}

/** Marker span that guarantees the stylesheet link exists wherever the workbench mounts. */
export function OnceWorkbenchStylesheet() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ensureWorkbenchStylesheet(ref.current?.ownerDocument ?? (typeof globalThis.document === "object" ? globalThis.document : undefined));
  }, []);
  return <span ref={ref} className="oh-story-bridge-marker" aria-hidden />;
}
