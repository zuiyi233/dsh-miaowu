import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/** Roving-focus keyboard contract shared by every workbench tablist. */
export function handleTabKey<T extends string>(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  values: readonly T[],
  current: T,
  select: (value: T) => void
): void {
  const currentIndex = values.indexOf(current);
  if (currentIndex < 0) return;
  let index: number | undefined;
  if (event.key === "Home") index = 0;
  else if (event.key === "End") index = values.length - 1;
  else if (event.key === "ArrowRight") index = (currentIndex + 1) % values.length;
  else if (event.key === "ArrowLeft") index = (currentIndex - 1 + values.length) % values.length;
  if (index === undefined) return;
  event.preventDefault();
  const value = values[index];
  if (value === undefined) return;
  select(value);
  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role='tab']")[index]?.focus();
}

/**
 * Resolve a canonical `/api/oh-story/*` endpoint relative to `document.baseURI` when running on
 * HTTP(S) so mount-prefix proxies, Electron IPC, and Web Workers work natively, falling back
 * cleanly to a root-relative path in non-HTTP / jsdom environments.
 */
export function ohStoryEndpointUrl(path: string): string {
  const relative = `api/oh-story/${path.replace(/^\/+/u, "")}`;
  const baseUri = typeof document === "object" && document !== null && typeof document.baseURI === "string"
    ? document.baseURI
    : undefined;
  if (baseUri !== undefined) {
    try {
      const parsedBase = new URL(baseUri);
      if (parsedBase.protocol === "http:" || parsedBase.protocol === "https:") {
        return new URL(relative, parsedBase).toString();
      }
    } catch {
      // Fall back below when document.baseURI is unavailable or non-HTTP.
    }
  }
  const origin = typeof globalThis.location === "object" && globalThis.location !== null && typeof globalThis.location.origin === "string"
    ? globalThis.location.origin
    : undefined;
  if (origin !== undefined && origin !== "null") {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.protocol === "http:" || parsedOrigin.protocol === "https:") {
        return new URL(`/${relative}`, parsedOrigin).toString();
      }
    } catch {
      // Fall back to root-relative path string below.
    }
  }
  return `/${relative}`;
}

export function endpoint(path: string, sessionId: string, file?: string, version?: string): string {
  const base = ohStoryEndpointUrl(path);
  const params = new URLSearchParams();
  params.set("sessionId", sessionId);
  if (file !== undefined) params.set("path", file);
  if (version !== undefined && version !== "") params.set("version", version);
  const query = params.toString();
  return query === "" ? base : `${base}${base.includes("?") ? "&" : "?"}${query}`;
}

/** localStorage key for one feature panel's enabled switch (settings UI only). */
export function featureToggleKey(featureId: string): string {
  return `oh-story.feature.${featureId}`;
}

/**
 * Read one feature toggle. Absent keys mean enabled; only an explicit
 * "0"/"false"/"off" disables. Storage failures keep the panel enabled.
 */
export function readFeatureEnabled(
  storage: { getItem: (key: string) => string | null } | undefined,
  featureId: string
): boolean {
  if (storage === undefined) return true;
  let value: string | null;
  try { value = storage.getItem(featureToggleKey(featureId)); }
  catch { return true; }
  if (value === null) return true;
  return value !== "0" && value !== "false" && value !== "off";
}

export function writeFeatureEnabled(
  storage: { setItem: (key: string, value: string) => void } | undefined,
  featureId: string,
  enabled: boolean
): void {
  if (storage === undefined) return;
  try { storage.setItem(featureToggleKey(featureId), enabled ? "1" : "0"); }
  catch { /* the Session keeps the choice */ }
}

/** Plain-object guard for persisted layout payloads; malformed entries drop. */
export function isLayoutRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
