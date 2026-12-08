import type { ChapterRelationItem } from "./chapter-context.js";
import type { ChapterGatePayload } from "./chapter-gate-contract.js";

export const CHAPTER_RELATIONS_SCHEMA_VERSION = 1;
export const CHAPTER_RELATIONS_ROUTES = { get: "/oh-story/chapter-relations" } as const;

export interface ChapterRelationsPayload {
  readonly schemaVersion: number;
  readonly builtAt: string;
  readonly book: string;
  readonly chapter: number;
  readonly items: readonly ChapterRelationItem[];
  readonly gate?: ChapterGatePayload | undefined;
}
