import { basename, delimiter, isAbsolute, resolve } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import type { WorkspaceRealm } from "../workspace-route.js";
import {
  FLEET_CACHE_TTL_MS,
  FLEET_MAX_CONCURRENCY,
  FLEET_MAX_WORKSPACES,
  FLEET_PER_WORKSPACE_TIMEOUT_MS,
  FLEET_REFRESH_INTERVAL_MS,
  FLEET_ROOTS_ENV,
  FLEET_SCHEMA_VERSION,
  FLEET_TOTAL_TIMEOUT_MS,
  type FleetOverview,
  type FleetTotals,
  type FleetWorkspaceSkip,
  type FleetWorkspaceSummary,
} from "./fleet-contract.js";
import {
  FleetWorkspaceUnreadableError,
  scanFleetWorkspace,
  type FleetFileSystem,
  type FleetWorkspaceRoot,
} from "./fleet-scanner.js";

/**
 * Cross-workspace fleet assembly.
 *
 * Roots come from the host registry (`ctx.workspaceRegistry.list()`); when the
 * registry is unavailable, `OH_STORY_FLEET_ROOTS` supplies explicit absolute
 * roots. Scans fan out read-only over Node `fs/promises`, never the sandboxed
 * `ctx.fs`, because a fleet deliberately crosses workspace fences. Results sit
 * in one in-process SWR entry (TTL 10 minutes, refresh no more than every 30
 * seconds) and are never persisted.
 */

export interface WorkspaceRecordLike {
  readonly id?: unknown;
  readonly path?: unknown;
  readonly title?: unknown;
}

/** Structural probe only: the plugin never imports `@deepseek-ai/dsh-workspace`. */
export interface WorkspaceRegistryLike {
  list(): readonly WorkspaceRecordLike[];
}

export interface FleetBuildOptions {
  readonly refresh?: boolean;
  /** Clock override for deterministic tests; defaults to `Date.now()`. */
  readonly now?: number;
  /** `null` forces the registry-unavailable path (used by tests). */
  readonly registry?: WorkspaceRegistryLike | null;
  readonly fileSystem?: FleetFileSystem;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly perWorkspaceTimeoutMs?: number;
  readonly totalTimeoutMs?: number;
  readonly maxWorkspaces?: number;
  readonly concurrency?: number;
}

const UNSUPPORTED_REASON =
  "当前宿主没有提供工作区注册表，也没有配置 OH_STORY_FLEET_ROOTS。"
  + "请把 OH_STORY_FLEET_ROOTS 设为以系统路径分隔符分隔的绝对工作区根目录，"
  + "或使用提供 workspaceRegistry 的宿主。";
const INVALID_ENV_REASON =
  "OH_STORY_FLEET_ROOTS 中没有有效的绝对路径。请写入以系统路径分隔符分隔的绝对工作区根目录。";
const REGISTRY_FAILED_REASON =
  "宿主工作区注册表读取失败，且没有可用的 OH_STORY_FLEET_ROOTS。";
const FALLBACK_REASON =
  "宿主未提供工作区注册表，当前使用 OH_STORY_FLEET_ROOTS 中的只读根目录。";

const TIMEOUT = Symbol("fleet-scan-timeout");

interface FleetCacheEntry {
  readonly signature: string;
  readonly overview: FleetOverview;
  readonly expiresAt: number;
  readonly nextRefreshAt: number | null;
}

let fleetCache: FleetCacheEntry | undefined;

/** Test hook: drop the in-process SWR entry. */
export function clearFleetCache(): void {
  fleetCache = undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function warn(context: Context, message: string, error: unknown): void {
  try {
    context.logger("oh-story").warn(message, error);
  } catch {
    // Logging must never fail the fleet response.
  }
}

function sanitizeLabel(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "" || trimmed.length > 120) return undefined;
  if (isAbsolute(trimmed) || /[\\/]/u.test(trimmed) || /^[A-Za-z]:/u.test(trimmed)) return undefined;
  return trimmed;
}

/** A title or basename, never an absolute path. */
function labelOf(title: string | undefined, path: string): string {
  return sanitizeLabel(title) ?? sanitizeLabel(basename(path)) ?? "工作区";
}

function safeId(value: unknown, index: number): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw === "" || raw.length > 200 || isAbsolute(raw) || /[\\/]/u.test(raw)) {
    return `workspace-${String(index + 1)}`;
  }
  return raw;
}

interface RootResolution {
  readonly supported: boolean;
  readonly reason?: string;
  readonly roots: readonly FleetWorkspaceRoot[];
  readonly skipped: readonly FleetWorkspaceSkip[];
}

interface RegistryProbe {
  readonly registry?: WorkspaceRegistryLike;
  readonly failed: boolean;
}

/**
 * `Context.get(name)` reads a service without declaring it in `inject`, which
 * keeps the fleet optional on hosts that do not compose `dsh-workspace`.
 * Cordis only exposes injected services as properties, so the property read is
 * a fallback for unit-test contexts, not the production path.
 */
function readRegistryService(context: Context): unknown {
  try {
    const value: unknown = (context as unknown as { get(name: string): unknown }).get("workspaceRegistry");
    if (value !== undefined) return value;
  } catch {
    // Fall through to the property form used by unit-test contexts.
  }
  // 真宿主里未 inject 的服务属性 getter 会抛 “cannot get property ... without inject”；
  // 这等同于“宿主未提供注册表”，不能让它冒泡成“读取失败”。
  try {
    return (context as unknown as { readonly workspaceRegistry?: unknown }).workspaceRegistry;
  } catch {
    return undefined;
  }
}

function probeRegistry(context: Context): RegistryProbe {
  try {
    const value = readRegistryService(context);
    if (value === undefined) return { failed: false };
    if (!isRecord(value) || typeof value["list"] !== "function") return { failed: true };
    return { registry: value as unknown as WorkspaceRegistryLike, failed: false };
  } catch {
    return { failed: true };
  }
}

function registryRoots(
  records: readonly WorkspaceRecordLike[],
  skipped: FleetWorkspaceSkip[]
): FleetWorkspaceRoot[] {
  const roots: FleetWorkspaceRoot[] = [];
  records.forEach((record, index) => {
    const path = record.path;
    const id = safeId(record.id, index);
    if (typeof path !== "string" || !isAbsolute(path)) {
      skipped.push({
        id,
        title: labelOf(typeof record.title === "string" ? record.title : undefined, typeof path === "string" ? path : ""),
        reason: "unreadable",
      });
      return;
    }
    const label = labelOf(typeof record.title === "string" ? record.title : undefined, path);
    roots.push({ id, title: label, rootLabel: label, path });
  });
  return roots;
}

interface EnvRoots {
  readonly roots: readonly FleetWorkspaceRoot[];
  readonly hadValue: boolean;
}

function readEnvRoots(env: Readonly<Record<string, string | undefined>>): EnvRoots {
  const raw = env[FLEET_ROOTS_ENV];
  if (typeof raw !== "string" || raw.trim() === "") return { roots: [], hadValue: false };
  const roots: FleetWorkspaceRoot[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(delimiter)) {
    const trimmed = part.trim();
    if (trimmed === "" || !isAbsolute(trimmed)) continue;
    const absolute = resolve(trimmed);
    const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
    if (seen.has(key)) continue;
    seen.add(key);
    const label = labelOf(undefined, absolute);
    roots.push({ id: `env-${String(roots.length + 1)}`, title: label, rootLabel: label, path: absolute });
  }
  return { roots, hadValue: true };
}

function envFallback(env: Readonly<Record<string, string | undefined>>, registryFailed: boolean): RootResolution {
  const fallback = readEnvRoots(env);
  if (fallback.roots.length > 0) {
    return { supported: true, reason: FALLBACK_REASON, roots: fallback.roots, skipped: [] };
  }
  const reason = registryFailed
    ? REGISTRY_FAILED_REASON
    : fallback.hadValue
      ? INVALID_ENV_REASON
      : UNSUPPORTED_REASON;
  return { supported: false, reason, roots: [], skipped: [] };
}

function resolveRoots(context: Context, options: FleetBuildOptions): RootResolution {
  const env = options.env ?? process.env;
  const probe = options.registry !== undefined
    ? { registry: options.registry ?? undefined, failed: false }
    : probeRegistry(context);
  if (probe.registry !== undefined) {
    try {
      const listed: unknown = probe.registry.list();
      if (!Array.isArray(listed)) throw new Error("workspaceRegistry.list() did not return an array");
      const skipped: FleetWorkspaceSkip[] = [];
      const roots = registryRoots(listed as readonly WorkspaceRecordLike[], skipped);
      return { supported: true, roots, skipped };
    } catch (error) {
      warn(context, "fleet workspace registry read failed", error);
      return envFallback(env, true);
    }
  }
  return envFallback(env, probe.failed);
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R | undefined>(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await worker(item, index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => run())
  );
  // 过滤 undefined 缺口：即使入参含 undefined 洞也不把空洞带进调用方。
  return results.filter((value): value is R => value !== undefined);
}

interface ScanLimits {
  readonly perWorkspace: number;
  readonly total: number;
  readonly concurrency: number;
}

/** 扫描预算集中归一化，缓存签名与实际执行共用同一份数值。 */
function scanLimits(options: FleetBuildOptions): ScanLimits {
  return {
    perWorkspace: Math.max(1, options.perWorkspaceTimeoutMs ?? FLEET_PER_WORKSPACE_TIMEOUT_MS),
    total: Math.max(1, options.totalTimeoutMs ?? FLEET_TOTAL_TIMEOUT_MS),
    concurrency: Math.max(
      1,
      Math.min(FLEET_MAX_CONCURRENCY, options.concurrency ?? FLEET_MAX_CONCURRENCY)
    )
  };
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<typeof TIMEOUT>((settle) => {
        timer = setTimeout(() => { settle(TIMEOUT); }, Math.max(1, timeoutMs));
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface ScanOutcome {
  readonly summary?: FleetWorkspaceSummary;
  readonly skip?: FleetWorkspaceSkip;
}

async function scanRoots(
  context: Context,
  roots: readonly FleetWorkspaceRoot[],
  options: FleetBuildOptions,
  now: number
): Promise<{ readonly summaries: FleetWorkspaceSummary[]; readonly skipped: FleetWorkspaceSkip[] }> {
  const limits = scanLimits(options);
  const deadline = Date.now() + limits.total;
  const outcomes = await mapLimit(roots, limits.concurrency, async (root): Promise<ScanOutcome> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { skip: { id: root.id, title: root.title, reason: "timeout" } };
    const budget = Math.min(limits.perWorkspace, remaining);
    try {
      const result = await withTimeout(
        scanFleetWorkspace(root, {
          now,
          ...(options.fileSystem === undefined ? {} : { fileSystem: options.fileSystem }),
        }),
        budget
      );
      if (result === TIMEOUT) {
        return { skip: { id: root.id, title: root.title, reason: "timeout" } };
      }
      return { summary: result };
    } catch (error) {
      if (!(error instanceof FleetWorkspaceUnreadableError)) {
        warn(context, `fleet scan failed: ${root.id}`, error);
      }
      return { skip: { id: root.id, title: root.title, reason: "unreadable" } };
    }
  });
  const summaries: FleetWorkspaceSummary[] = [];
  const skipped: FleetWorkspaceSkip[] = [];
  for (const outcome of outcomes) {
    if (outcome.summary !== undefined) summaries.push(outcome.summary);
    if (outcome.skip !== undefined) skipped.push(outcome.skip);
  }
  return { summaries, skipped };
}

function totalsOf(summaries: readonly FleetWorkspaceSummary[]): FleetTotals {
  return summaries.reduce<FleetTotals>(
    (totals, summary) => ({
      workspaces: totals.workspaces + 1,
      books: totals.books + summary.books,
      chapters: totals.chapters + summary.chapters,
      pausedRuns: totals.pausedRuns + summary.pausedRuns,
      pendingCandidates: totals.pendingCandidates + summary.pendingCandidates,
      issues: totals.issues + summary.issues.length,
    }),
    { workspaces: 0, books: 0, chapters: 0, pausedRuns: 0, pendingCandidates: 0, issues: 0 }
  );
}

function emptyOverview(now: number, reason: string | undefined): FleetOverview {
  return {
    schemaVersion: FLEET_SCHEMA_VERSION,
    generatedAt: new Date(now).toISOString(),
    stale: false,
    supported: false,
    ...(reason === undefined ? {} : { reason }),
    workspaces: [],
    totals: { workspaces: 0, books: 0, chapters: 0, pausedRuns: 0, pendingCandidates: 0, issues: 0 },
    skipped: [],
    nextRefreshAt: null,
  };
}

function readCache(signature: string, now: number): FleetCacheEntry | undefined {
  const cached = fleetCache;
  if (cached === undefined || cached.signature !== signature) return undefined;
  if (now >= cached.expiresAt) return undefined;
  return cached;
}

/** Build the cross-workspace overview; the caller has already validated `sessionId`. */
export async function buildFleetOverview(
  context: Context,
  realm: WorkspaceRealm,
  options: FleetBuildOptions = {}
): Promise<FleetOverview> {
  // The realm only proves the caller's session trust boundary; fleet roots come
  // from the registry, not from the session cwd.
  void realm;
  const now = options.now ?? Date.now();
  const resolution = resolveRoots(context, options);
  if (!resolution.supported) return emptyOverview(now, resolution.reason);

  const max = Math.max(0, options.maxWorkspaces ?? FLEET_MAX_WORKSPACES);
  const roots = resolution.roots.slice(0, max);
  const overflow: FleetWorkspaceSkip[] = resolution.roots.slice(max).map((root) => ({
    id: root.id,
    title: root.title,
    reason: "limit",
  }));
  const skipped = [...resolution.skipped, ...overflow];
  const limits = scanLimits(options);
  const signature = JSON.stringify({
    max,
    limits: [limits.perWorkspace, limits.total, limits.concurrency],
    reason: resolution.reason ?? null,
    roots: roots.map((root) => [root.id, root.path, root.title, root.rootLabel]),
    overflow: overflow.map((entry) => [entry.id, entry.title]),
    invalid: resolution.skipped.map((entry) => [entry.id, entry.title]),
  });
  const cached = readCache(signature, now);
  if (cached !== undefined) {
    if (options.refresh !== true) return { ...cached.overview, stale: false };
    if (cached.nextRefreshAt !== null && now < cached.nextRefreshAt) {
      return { ...cached.overview, stale: true };
    }
  }

  const scanned = await scanRoots(context, roots, options, now);
  const nextRefreshAt = now + FLEET_REFRESH_INTERVAL_MS;
  const overview: FleetOverview = {
    schemaVersion: FLEET_SCHEMA_VERSION,
    generatedAt: new Date(now).toISOString(),
    stale: false,
    supported: true,
    ...(resolution.reason === undefined ? {} : { reason: resolution.reason }),
    workspaces: scanned.summaries,
    totals: totalsOf(scanned.summaries),
    skipped: [...skipped, ...scanned.skipped],
    nextRefreshAt,
  };
  fleetCache = { signature, overview, expiresAt: now + FLEET_CACHE_TTL_MS, nextRefreshAt };
  return overview;
}
