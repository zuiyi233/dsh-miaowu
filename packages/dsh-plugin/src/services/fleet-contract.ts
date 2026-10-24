/**
 * Cross-workspace bookshelf fleet view.
 *
 * The fleet reads the host workspace registry and only known metadata files
 * inside each registered root. It never writes a workspace, never accepts a
 * client-supplied path, and never persists its cache outside process memory.
 */

export const FLEET_ROUTES = {
  overview: "/oh-story/fleet",
  refresh: "/oh-story/fleet/refresh",
} as const;

export const FLEET_SCHEMA_VERSION = 1;
export const FLEET_MAX_WORKSPACES = 100;
export const FLEET_CACHE_TTL_MS = 10 * 60 * 1_000;
export const FLEET_REFRESH_INTERVAL_MS = 30 * 1_000;
export const FLEET_MAX_CONCURRENCY = 4;
export const FLEET_PER_WORKSPACE_TIMEOUT_MS = 2_000;
export const FLEET_TOTAL_TIMEOUT_MS = 20_000;
export const FLEET_ROOTS_ENV = "OH_STORY_FLEET_ROOTS";
export const FLEET_MAX_CHAPTERS = 2_000;
export const FLEET_BACKUP_STALE_DAYS = 7;

export type FleetIssueLevel = "P1" | "P2";
export type FleetWorkspaceStatus = "ok" | "partial" | "unreadable";
export type FleetSkipReason = "timeout" | "limit" | "unreadable" | "no-registry";

export interface FleetIssue {
  readonly id: string;
  readonly level: FleetIssueLevel;
  readonly title: string;
  readonly detail: string;
}

export interface FleetWorkspaceSummary {
  readonly id: string;
  readonly title: string;
  /** Basename or title only: the fleet must not leak absolute workspace paths. */
  readonly rootLabel: string;
  readonly status: FleetWorkspaceStatus;
  readonly books: number;
  readonly chapters: number;
  readonly backupCount: number;
  readonly lastBackupAt: number | null;
  readonly backupAgeDays: number | null;
  readonly activeRuns: number;
  readonly pausedRuns: number;
  readonly pendingCandidates: number;
  readonly searchIndex: boolean;
  readonly tracking: boolean;
  readonly issues: readonly FleetIssue[];
  readonly skipped: readonly string[];
}

export interface FleetWorkspaceSkip {
  readonly id: string;
  readonly title: string;
  readonly reason: FleetSkipReason;
}

export interface FleetTotals {
  readonly workspaces: number;
  readonly books: number;
  readonly chapters: number;
  readonly pausedRuns: number;
  readonly pendingCandidates: number;
  readonly issues: number;
}

export interface FleetOverview {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly stale: boolean;
  readonly supported: boolean;
  readonly reason?: string;
  readonly workspaces: readonly FleetWorkspaceSummary[];
  readonly totals: FleetTotals;
  readonly skipped: readonly FleetWorkspaceSkip[];
  readonly nextRefreshAt: number | null;
}
