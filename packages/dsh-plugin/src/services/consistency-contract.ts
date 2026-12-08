/**
 * Deterministic writing-time consistency check.
 *
 * The check reads the author's own `设定/` documents and `追踪/_tracking-state.json`.
 * v2 evidence sources: a 拆书 sidecar (`.oh-story/analysis/<书>.json`) is read ONLY when
 * its file name matches the current book and its `schemaVersion` matches the sidecar
 * contract; it extends the alias-ambiguity index (never the location index), and any
 * evidence it contributes is tagged `source: "sidecar"`. Sidecars of other books or
 * unreadable/mismatched sidecars degrade silently and never block the v1 rules.
 */

export interface ConsistencyException {
  readonly id: string;
  readonly chapterPath: string;
  readonly quote: string;
  readonly reason: string;
  readonly createdAt: string;
}

export const CONSISTENCY_ROUTES = {
  check: "/oh-story/consistency",
  snooze: "/oh-story/consistency/snooze",
  exceptions: "/oh-story/consistency/exceptions"
} as const;

export const CONSISTENCY_SCHEMA_VERSION = 1;
export const CONSISTENCY_RULESET_VERSION = 2;
export const CONSISTENCY_MAX_CHAPTERS = 2_000;
export const CONSISTENCY_MAX_SETTING_FILES = 500;
export const CONSISTENCY_MAX_FINDINGS_PER_RULE = 20;

export type ConsistencyLevel = "P1" | "P2";
export type ConsistencyRule =
  | "alias-ambiguity"
  | "relation-conflict"
  | "location-conflict"
  | "premature-reveal"
  | "character-state"
  | "character-location"
  | "ledger-relation"
  | "ledger-timeline"
  | "ledger-alias";

export interface ConsistencyEvidence {
  /** Workspace-relative path. */
  readonly path: string;
  /** 1-based line number. */
  readonly line: number;
  readonly text?: string;
  /**
   * 证据来源；缺省为作者自己的 设定/追踪/正文。`"sidecar"` 表示该证据来自拆书
   * sidecar（`.oh-story/analysis/<书>.json`）——第三证据源，只参与别名歧义扩展。
   */
  readonly source?: "sidecar";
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
  readonly rulesetVersion: number;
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
