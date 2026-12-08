export const CREATIVE_INDEX_SCHEMA_VERSION = 1;
export const CREATIVE_INDEX_ROUTES = { get: "/oh-story/creative-index" } as const;

export interface CreativeIndexQuality {
  readonly score: number;
  readonly modelScore: number | null;
  readonly source: string;
}

export interface CreativeIndexBenchmark {
  readonly slug: string;
  readonly role: "main" | "secondary" | "candidate";
  readonly stale: boolean;
}

export interface CreativeIndexBook {
  readonly name: string;
  readonly layout: "library" | "workspace";
  readonly chapters: number;
  readonly latestChapter: string | null;
  readonly stagesCompleted: number;
  readonly stagesTotal: number;
  readonly quality: CreativeIndexQuality | null;
  readonly benchmark: CreativeIndexBenchmark | null;
  readonly trackingLastCommitted: number | null;
  readonly foreshadows: { readonly planned: number; readonly planted: number; readonly resolved: number };
  readonly semanticOpen: number;
  readonly pipeline: { readonly chapterPath: string; readonly open: number; readonly total: number } | null;
  /** 最新一章的收尾门禁状态；没有可判定章节时为 unknown。 */
  readonly gateStatus: "pass" | "warn" | "block" | "unknown";
  readonly gateReasons: number;
  readonly autoReview: {
    readonly chapterPath: string;
    readonly chars: number;
    readonly pendingForeshadows: number;
    readonly consistencyFindings: number;
  } | null;
}

export interface CreativeIndexPayload {
  readonly schemaVersion: number;
  readonly builtAt: string;
  readonly books: readonly CreativeIndexBook[];
  readonly totals: { readonly books: number; readonly chapters: number; readonly openReviews: number };
  readonly warnings: readonly string[];
}
