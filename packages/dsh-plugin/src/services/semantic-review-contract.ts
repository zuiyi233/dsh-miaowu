import type { AnchorStatus } from "./evidence-anchor.js";

export const SEMANTIC_REVIEW_SCHEMA_VERSION = 3;

export const SEMANTIC_REVIEW_KINDS = ["consistency", "blueprint"] as const;
export type SemanticReviewKind = (typeof SEMANTIC_REVIEW_KINDS)[number];

export type SemanticReviewLevel = "P1" | "P2" | "P3";

export const SEMANTIC_REVIEW_STATUSES = ["open", "fixed", "regressed", "verified", "dismissed"] as const;
export type SemanticReviewStatus = (typeof SEMANTIC_REVIEW_STATUSES)[number];

export interface SemanticReviewFinding {
  readonly fingerprint: string;
  readonly level: SemanticReviewLevel;
  readonly category: string;
  readonly message: string;
  readonly evidence: string;
  readonly line: number;
  readonly suggestion?: string | undefined;
  readonly dismissed: boolean;
  readonly status: SemanticReviewStatus;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly occurrences: number;
  readonly candidateId?: string | undefined;
  readonly resolvedAt?: string | undefined;
  readonly anchorHash?: string | undefined;
  readonly anchorPath?: string | undefined;
  readonly anchorStatus?: AnchorStatus | undefined;
}

export interface SemanticReviewRecord {
  readonly schemaVersion: number;
  readonly kind: SemanticReviewKind;
  readonly target: string;
  readonly submittedAt: string;
  readonly findings: readonly SemanticReviewFinding[];
}

export interface SemanticReviewListPayload {
  readonly directory: string;
  readonly records: readonly SemanticReviewRecord[];
}

export interface SemanticReviewDismissInput {
  readonly kind: SemanticReviewKind;
  readonly target: string;
  readonly fingerprint: string;
  readonly confirm: boolean;
}

export type SemanticReviewFilter = "active" | "fixed" | "verified" | "dismissed" | "all";

export const SEMANTIC_REVIEW_ROUTES = {
  list: "/oh-story/semantic-review/list",
  dismiss: "/oh-story/semantic-review/dismiss",
  restore: "/oh-story/semantic-review/restore",
  task: "/oh-story/semantic-review/task"
} as const;

export const SEMANTIC_REVIEW_LEVELS: readonly SemanticReviewLevel[] = ["P1", "P2", "P3"];
