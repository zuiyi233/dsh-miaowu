export const CHAPTER_GATE_SCHEMA_VERSION = 1;

export const CHAPTER_GATE_ROUTES = {
  get: "/oh-story/chapter-gate",
  override: "/oh-story/chapter-gate/override",
  book: "/oh-story/chapter-gate/book"
} as const;

export type ChapterGateStatus = "pass" | "warn" | "block";

export const CHAPTER_GATE_REASON_CODES = [
  "chapter-missing",
  "p1-open",
  "anchor-stale",
  "tracking-missing",
  "tracking-behind",
  "semantic-missing",
  "foreshadow-due",
  "foreshadow-overdue",
  "p2-open",
  "benchmark-stale",
  "author-override"
] as const;
export type ChapterGateReasonCode = (typeof CHAPTER_GATE_REASON_CODES)[number];

export interface ChapterGateReason {
  readonly code: ChapterGateReasonCode;
  readonly severity: "warn" | "block";
  readonly message: string;
  readonly path?: string | undefined;
  readonly line?: number | undefined;
}

export interface ChapterGateOverride {
  readonly reason: string;
  readonly at: string;
}

export interface ChapterGateBookChapter {
  readonly chapter: number;
  readonly chapterPath: string;
  readonly status: ChapterGateStatus;
  readonly reasons: number;
}

export interface ChapterGateBookPayload {
  readonly schemaVersion: number;
  readonly checkedAt: string;
  readonly book: string;
  readonly status: ChapterGateStatus;
  readonly chapters: readonly ChapterGateBookChapter[];
  readonly counts: { readonly pass: number; readonly warn: number; readonly block: number };
}

export interface ChapterGatePayload {
  readonly schemaVersion: number;
  readonly checkedAt: string;
  readonly book: string;
  readonly chapter: number;
  readonly chapterPath: string | null;
  readonly status: ChapterGateStatus;
  readonly overridden: boolean;
  readonly override?: ChapterGateOverride | undefined;
  readonly overrides: readonly ChapterGateOverride[];
  readonly reasons: readonly ChapterGateReason[];
}
