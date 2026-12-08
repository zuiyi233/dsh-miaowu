export const BOOK_PLAN_SCHEMA_VERSION = 1;
export const BOOK_PLAN_ROUTE = "/oh-story/book-plan";
export const BOOK_PLAN_ROUTES = {
  get: "/oh-story/book-plan",
  impact: "/oh-story/book-plan/impact",
  export: "/oh-story/book-plan/export"
} as const;

export type BookPlanChapterStatus = "done" | "ready" | "blocked";
export type BookPlanTaskKind = "gate" | "foreshadow" | "thread" | "continuity";

export interface BookPlanTask {
  readonly id: string;
  readonly kind: BookPlanTaskKind;
  readonly title: string;
  readonly status: "open" | "blocked";
  readonly detail: string;
}

export interface BookPlanChapter {
  readonly chapter: number;
  readonly title: string;
  readonly chapterPath: string;
  readonly status: BookPlanChapterStatus;
  readonly gateStatus: "pass" | "warn" | "block";
  readonly tasks: readonly BookPlanTask[];
  readonly blockers: readonly string[];
}

export interface BookPlanImpactEntry {
  readonly chapter: number;
  readonly chapterPath: string;
  readonly reasons: readonly string[];
}

export interface BookPlanImpact {
  readonly book: string;
  readonly chapter: number;
  readonly affected: readonly BookPlanImpactEntry[];
  readonly note: string;
}

export interface BookPlanPayload {
  readonly schemaVersion: number;
  readonly builtAt: string;
  readonly book: string;
  readonly chapters: readonly BookPlanChapter[];
  readonly totals: { readonly chapters: number; readonly done: number; readonly ready: number; readonly blocked: number };
  readonly next: readonly BookPlanChapter[];
  readonly note: string;
}

export interface BookPlanExportResult {
  readonly path: string;
  readonly bytes: number;
  readonly chapters: number;
}
