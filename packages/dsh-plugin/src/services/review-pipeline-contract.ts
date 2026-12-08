export const REVIEW_PIPELINE_SCHEMA_VERSION = 1;
export const REVIEW_FEEDBACK_FILE = ".oh-story/review-feedback.json";
export const REVIEW_PIPELINE_ROUTES = {
  get: "/oh-story/review-pipeline",
  feedback: "/oh-story/review-pipeline/feedback"
} as const;

export type ReviewStage = "rule" | "semantic";
export type ReviewFeedbackReason = "false-positive" | "wont-fix" | "style" | "deferred";
export const REVIEW_FEEDBACK_REASONS = ["false-positive", "wont-fix", "style", "deferred"] as const;

export interface ReviewQueueItem {
  readonly key: string;
  readonly stage: ReviewStage;
  readonly level: "P1" | "P2" | "P3";
  readonly category: string;
  readonly message: string;
  readonly evidence: readonly { readonly path: string; readonly line: number; readonly text?: string | undefined }[];
  readonly confidence: number;
  readonly priority: number;
  readonly occurrences: number;
  readonly anchorStatus?: string | undefined;
  readonly feedback?: { readonly reason: ReviewFeedbackReason; readonly note?: string | undefined; readonly at: string } | undefined;
}

export interface ReviewPipelinePayload {
  readonly schemaVersion: number;
  readonly builtAt: string;
  readonly book: string;
  readonly chapterPath: string | null;
  readonly stageCounts: { readonly rule: number; readonly semantic: number };
  readonly items: readonly ReviewQueueItem[];
  readonly feedbackCount: number;
  readonly skipped: readonly string[];
  readonly note: string;
}

export interface ReviewFeedbackRecord {
  readonly key: string;
  readonly book: string;
  readonly chapterPath: string | null;
  readonly stage: ReviewStage;
  readonly category: string;
  readonly reason: ReviewFeedbackReason;
  readonly note?: string | undefined;
  readonly at: string;
}
