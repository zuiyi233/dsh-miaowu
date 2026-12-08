export const SEMANTIC_REVIEW_SCHEMA_VERSION = 1;

export const SEMANTIC_REVIEW_KINDS = ["consistency", "blueprint"] as const;
export type SemanticReviewKind = (typeof SEMANTIC_REVIEW_KINDS)[number];

export type SemanticReviewLevel = "P1" | "P2" | "P3";

export interface SemanticReviewFinding {
  readonly fingerprint: string;
  readonly level: SemanticReviewLevel;
  readonly category: string;
  readonly message: string;
  readonly evidence: string;
  readonly line: number;
  readonly suggestion?: string | undefined;
  readonly dismissed: boolean;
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

export const SEMANTIC_REVIEW_ROUTES = {
  list: "/oh-story/semantic-review/list",
  dismiss: "/oh-story/semantic-review/dismiss",
  task: "/oh-story/semantic-review/task"
} as const;

export const SEMANTIC_REVIEW_LEVELS: readonly SemanticReviewLevel[] = ["P1", "P2", "P3"];
