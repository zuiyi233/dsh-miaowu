export const RETENTION_SCHEMA_VERSION = 1;
export const RETENTION_ROUTE = "/oh-story/retention";

export type RetentionStatus = "pass" | "warn" | "fail";

export interface RetentionChapter {
  readonly chapter: number;
  readonly chapterPath: string;
  readonly chars: number;
  readonly paragraphs: number;
  readonly dialogueRatio: number;
  readonly averageParagraph: number;
  readonly hook: string;
  readonly ending: string;
  readonly score: number;
  readonly status: RetentionStatus;
  readonly reasons: readonly string[];
}

export interface RetentionPayload {
  readonly schemaVersion: number;
  readonly checkedAt: string;
  readonly book: string;
  readonly chapters: readonly RetentionChapter[];
  readonly counts: { readonly pass: number; readonly warn: number; readonly fail: number };
  readonly averageScore: number;
  readonly note: string;
}
