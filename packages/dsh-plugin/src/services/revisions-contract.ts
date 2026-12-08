export const REVISION_SCHEMA_VERSION = 1;
export const REVISION_ROUTE = "/oh-story/revisions";
export const REVISION_ROUTES = {
  list: "/oh-story/revisions",
  create: "/oh-story/revisions/branches",
  commit: "/oh-story/revisions/commit",
  preview: "/oh-story/revisions/merge/preview",
  apply: "/oh-story/revisions/merge/apply",
  abandon: "/oh-story/revisions/abandon"
} as const;

export type RevisionBranchStatus = "open" | "merged" | "abandoned";

export interface RevisionBranchFile {
  readonly path: string;
  readonly baseText: string;
  readonly baseAt: string;
  readonly text: string;
  readonly updatedAt: string;
}

export interface RevisionBranchSummary {
  readonly name: string;
  readonly status: RevisionBranchStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly files: number;
  readonly mergedAt?: string | undefined;
  readonly abandonedAt?: string | undefined;
}

export interface RevisionBranch {
  readonly schemaVersion: number;
  readonly book: string;
  readonly name: string;
  readonly status: RevisionBranchStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly baseHashes: Readonly<Record<string, string>>;
  readonly changes: readonly RevisionBranchFile[];
  readonly mergedAt?: string | undefined;
  readonly abandonedAt?: string | undefined;
}

export interface RevisionMergePreview {
  readonly book: string;
  readonly branch: string;
  readonly clean: readonly { readonly path: string; readonly base: string; readonly text: string }[];
  readonly unchanged: readonly string[];
  readonly conflicts: readonly {
    readonly path: string;
    readonly base: string;
    readonly main: string;
    readonly branch: string;
  }[];
  readonly result: "empty" | "clean" | "conflict";
}

export interface RevisionApplyResult {
  readonly book: string;
  readonly branch: string;
  readonly written: readonly string[];
  readonly kept: readonly string[];
}
