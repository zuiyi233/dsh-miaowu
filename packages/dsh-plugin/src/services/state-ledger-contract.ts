export const STATE_LEDGER_SCHEMA_VERSION = 1;

export const STATE_LEDGER_ROUTES = {
  get: "/oh-story/state-ledger",
  entity: "/oh-story/state-ledger/entity",
  draft: "/oh-story/state-ledger/draft",
  draftApply: "/oh-story/state-ledger/draft/apply",
  draftReject: "/oh-story/state-ledger/draft/reject",
  history: "/oh-story/state-ledger/history",
  rollback: "/oh-story/state-ledger/rollback"
} as const;

export const STATE_ENTITY_TYPES = ["character", "location", "faction", "rule", "item", "concept"] as const;
export type StateEntityType = (typeof STATE_ENTITY_TYPES)[number];

export const STATE_ENTITY_STATUSES = ["active", "dead", "missing", "sealed", "archived"] as const;
export type StateEntityStatus = (typeof STATE_ENTITY_STATUSES)[number];

export const STATE_RELATION_STATUSES = ["active", "broken", "secret"] as const;
export type StateRelationStatus = (typeof STATE_RELATION_STATUSES)[number];

export const STATE_RULE_STATUSES = ["active", "broken", "retired"] as const;
export type StateRuleStatus = (typeof STATE_RULE_STATUSES)[number];

export const STATE_RULE_SCOPES = ["world", "faction", "character"] as const;
export type StateRuleScope = (typeof STATE_RULE_SCOPES)[number];

export interface StateEvidence {
  readonly path: string;
  readonly line: number;
  readonly quote: string;
  readonly anchorHash?: string | undefined;
  readonly status?: "current" | "moved" | "stale" | undefined;
  readonly resolvedPath?: string | undefined;
}

export interface StateEntity {
  readonly id: string;
  readonly type: StateEntityType;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly status: StateEntityStatus;
  readonly firstChapter?: number | undefined;
  readonly lastChapter?: number | undefined;
  readonly fields: Readonly<Record<string, string>>;
  readonly evidence: readonly StateEvidence[];
  readonly source: "model" | "manual" | "draft";
  readonly updatedAt: number;
}

export interface StateRelation {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly sinceChapter?: number | undefined;
  readonly status: StateRelationStatus;
  readonly evidence: readonly StateEvidence[];
  readonly source: "model" | "manual";
  readonly updatedAt: number;
}

export interface StateRule {
  readonly id: string;
  readonly title: string;
  readonly scope: StateRuleScope;
  readonly status: StateRuleStatus;
  readonly evidence: readonly StateEvidence[];
  readonly source: "model" | "manual";
  readonly updatedAt: number;
}

export interface StateEvent {
  readonly id: string;
  readonly chapter: number;
  readonly storyTime?: string | undefined;
  readonly participants: readonly string[];
  readonly location?: string | undefined;
  readonly summary: string;
  readonly evidence: readonly StateEvidence[];
  readonly source: "model" | "manual";
  readonly updatedAt: number;
}

export interface StateLedger {
  readonly schemaVersion: number;
  readonly book: string;
  readonly entities: readonly StateEntity[];
  readonly relations: readonly StateRelation[];
  readonly rules: readonly StateRule[];
  readonly events: readonly StateEvent[];
  readonly updatedAt: string;
}

export type StateLedgerDraftStatus = "pending" | "applied" | "rejected";

export interface StateLedgerDraftEntity {
  readonly id: string;
  readonly type: StateEntityType;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly evidence: readonly StateEvidence[];
}

export interface StateLedgerDraftRelation {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly evidence: readonly StateEvidence[];
}

export interface StateLedgerDraft {
  readonly schemaVersion: number;
  readonly book: string;
  readonly createdAt: string;
  readonly status: StateLedgerDraftStatus;
  readonly entities: readonly StateLedgerDraftEntity[];
  readonly relations: readonly StateLedgerDraftRelation[];
  readonly appliedAt?: string | undefined;
  readonly rejectedAt?: string | undefined;
  readonly reason?: string | undefined;
}

export interface StateLedgerVersion {
  readonly id: string;
  readonly at: string;
  readonly entities: number;
  readonly relations: number;
  readonly rules: number;
  readonly events: number;
}

export interface StateLedgerPayload extends StateLedger {
  readonly directory: string;
  readonly totals: {
    readonly entities: number;
    readonly activeEntities: number;
    readonly relations: number;
    readonly rules: number;
    readonly events: number;
    readonly staleEvidence: number;
  };
}
