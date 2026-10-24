/**
 * Deterministic writing-time consistency check.
 *
 * The check reads the author's own `设定/` documents and `追踪/_tracking-state.json`.
 * It deliberately does not treat a 拆文库 sidecar as the current book's world
 * bible: those sidecars describe other books and would produce cross-book noise.
 */

export const CONSISTENCY_ROUTES = {
  check: "/oh-story/consistency",
  snooze: "/oh-story/consistency/snooze",
} as const;

export const CONSISTENCY_SCHEMA_VERSION = 1;
export const CONSISTENCY_RULESET_VERSION = 1;
export const CONSISTENCY_MAX_CHAPTERS = 2_000;
export const CONSISTENCY_MAX_SETTING_FILES = 500;
export const CONSISTENCY_MAX_FINDINGS_PER_RULE = 20;

export type ConsistencyLevel = "P1" | "P2";
export type ConsistencyRule =
  | "alias-ambiguity"
  | "relation-conflict"
  | "location-conflict"
  | "premature-reveal";

export interface ConsistencyEvidence {
  /** Workspace-relative path. */
  readonly path: string;
  /** 1-based line number. */
  readonly line: number;
  readonly text?: string;
}

export interface ConsistencyFinding {
  readonly id: string;
  readonly rule: ConsistencyRule;
  readonly level: ConsistencyLevel;
  readonly subject: string;
  readonly message: string;
  readonly evidence: readonly ConsistencyEvidence[];
}

export interface ConsistencyChapter {
  /** Workspace-relative path. */
  readonly path: string;
  readonly ordinal: number | null;
  readonly title: string;
}

export interface ConsistencyBook {
  readonly title: string;
  /** Workspace-relative project root; "" means the workspace root. */
  readonly root: string;
  readonly settingFiles: number;
  readonly entities: number;
  readonly relations: number;
  readonly timeline: number;
  readonly trackingStateRevision: number | null;
  readonly trackingLastChapter: number | null;
}

export interface ConsistencyReport {
  readonly schemaVersion: 1;
  readonly rulesetVersion: 1;
  readonly generatedAt: string;
  readonly readOnly: true;
  readonly book: ConsistencyBook;
  readonly chapter: ConsistencyChapter | null;
  readonly chapters: readonly ConsistencyChapter[];
  readonly findings: readonly ConsistencyFinding[];
  readonly counts: {
    readonly P1: number;
    readonly P2: number;
    readonly snoozed: number;
  };
  readonly skipped: readonly string[];
}

export interface ConsistencyCheckOptions {
  readonly chapter?: string;
  readonly maxBytes?: number;
}

export interface ConsistencySnoozeInput {
  readonly fingerprint: string;
  readonly chapterPath: string;
  readonly untilChapter?: number;
  readonly untilMs?: number;
}

export interface ConsistencySnoozeResult {
  readonly path: string;
  readonly added: boolean;
  readonly total: number;
}
