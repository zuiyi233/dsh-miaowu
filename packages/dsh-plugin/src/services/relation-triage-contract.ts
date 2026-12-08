export const RELATION_TRIAGE_SCHEMA_VERSION = 1;
export const RELATION_TRIAGE_ROUTES = { get: "/oh-story/relation-triage" } as const;

export const TRIAGE_SEVERITIES = ["P0", "P1", "P2", "P3"] as const;
export type TriageSeverity = (typeof TRIAGE_SEVERITIES)[number];

export const TRIAGE_KINDS = [
  "finding-open",
  "finding-regressed",
  "anchor-stale",
  "foreshadow-overdue",
  "thread-overdue",
  "benchmark-stale",
  "candidate-dangling",
  "pipeline-open"
] as const;
export type TriageKind = (typeof TRIAGE_KINDS)[number];

export interface RelationTriageItem {
  readonly id: string;
  readonly kind: TriageKind;
  readonly severity: TriageSeverity;
  readonly title: string;
  readonly detail: string;
  readonly book?: string | undefined;
  readonly path?: string | undefined;
  readonly line?: number | undefined;
  readonly at: string;
  readonly ageDays: number;
}

export interface RelationMetrics {
  readonly findings: {
    readonly total: number;
    readonly open: number;
    readonly regressed: number;
    readonly fixed: number;
    readonly verified: number;
    readonly dismissed: number;
  };
  readonly threads: {
    readonly open: number;
    readonly closed: number;
    readonly abandoned: number;
    readonly closedOnTime: number;
    readonly closedLate: number;
  };
  readonly candidates: {
    readonly semanticFixProposed: number;
    readonly semanticFixApplied: number;
  };
  readonly benchmarks: { readonly stale: number };
}

export interface RelationTriagePayload {
  readonly schemaVersion: number;
  readonly generatedAt: string;
  readonly items: readonly RelationTriageItem[];
  readonly totals: Readonly<Record<TriageSeverity, number>>;
  readonly metrics: RelationMetrics;
}
