export const THREADS_SCHEMA_VERSION = 1;

export const THREADS_ROUTES = {
  list: "/oh-story/threads",
  close: "/oh-story/threads/close"
} as const;

export const THREAD_TYPES = ["suspense", "emotion", "info", "promise"] as const;
export type ThreadType = (typeof THREAD_TYPES)[number];

export const THREAD_STATUSES = ["open", "closed", "abandoned"] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export interface ThreadEvidence {
  readonly path: string;
  readonly line: number;
  readonly quote: string;
  readonly anchorHash?: string | undefined;
  readonly status?: "current" | "moved" | "stale" | undefined;
  readonly resolvedPath?: string | undefined;
}

export interface StoryThread {
  readonly id: string;
  readonly title: string;
  readonly type: ThreadType;
  readonly status: ThreadStatus;
  readonly book?: string | undefined;
  readonly openedChapter?: string | undefined;
  readonly plannedCloseChapter?: string | undefined;
  readonly closedChapter?: string | undefined;
  readonly description?: string | undefined;
  readonly evidence: readonly ThreadEvidence[];
  readonly importance: number;
  readonly source: "model" | "manual" | "foreshadow";
  readonly createdAt: number;
  readonly updatedAt: number;
  /** 伏笔投影是只读的：关闭/改状态要回伏笔面板，避免第二份事实。 */
  readonly readOnly?: boolean | undefined;
}

export interface ThreadsPayload {
  readonly schemaVersion: number;
  readonly directory: string;
  readonly items: readonly StoryThread[];
  readonly totals: { readonly open: number; readonly closed: number; readonly abandoned: number };
}
