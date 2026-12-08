import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { refreshChapterPipeline, pipelinePathOf } from "../src/services/chapter-pipeline.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

const CHAPTER = "拆文库/长夜行/正文/第2章 钥匙.md";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; store: Map<string, string> } {
  const store = new Map(Object.entries(seed));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }): Promise<FsTarget> =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget) => store.has(target.displayPath)
      ? { version: "v" as unknown as FsVersion, type: "file", size: store.get(target.displayPath)!.length }
      : undefined,
    listDir: async (target: FsTarget) => {
      const dir = `${target.displayPath}/`;
      const names = new Set<string>();
      for (const path of store.keys()) if (path.startsWith(dir)) names.add(path.slice(dir.length).split("/")[0]!);
      return [...names].map((name) => ({ name, type: "file" }));
    },
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async (target: FsTarget, content: string) => { store.set(target.displayPath, content); }
  };
  return {
    store,
    realm: {
      cwd: "C:/book", root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

function seedBase(): Record<string, string> {
  return {
    "C:/book/.oh-story/auto-review/拆文库/长夜行/latest.json": JSON.stringify({
      chapterPath: CHAPTER, chars: 2400,
      foreshadowReview: { status: "pending", pendingItems: 2 },
      consistency: { findings: 1 }
    }),
    "C:/book/拆文库/长夜行/追踪/_tracking-state.json": JSON.stringify({ last_committed_chapter: 1 })
  };
}

describe("chapter pipeline", () => {
  it("marks pending steps and advances when tools submit", async () => {
    const { realm, store } = setup(seedBase());
    const first = await refreshChapterPipeline(realm, CHAPTER);
    const byId = Object.fromEntries(first.steps.map((step) => [step.id, step.status]));
    expect(byId).toEqual({
      metrics: "done", consistencyRules: "done", semanticConsistency: "pending",
      foreshadowReview: "pending", trackingCommit: "pending"
    });
    expect(store.has(`C:/book/${pipelinePathOf(CHAPTER)}`)).toBe(true);

    store.set(`C:/book/.oh-story/semantic-review/consistency/拆文库/长夜行/正文/第2章 钥匙.json`, JSON.stringify({ findings: [] }));
    store.set(`C:/book/.oh-story/auto-review/拆文库/长夜行/第2章 钥匙.json`, JSON.stringify({ accepted: [] }));
    store.set("C:/book/拆文库/长夜行/追踪/_tracking-state.json", JSON.stringify({ last_committed_chapter: 2 }));
    const second = await refreshChapterPipeline(realm, CHAPTER);
    expect(second.steps.every((step) => step.status === "done" || step.status === "skip")).toBe(true);
  });

  it("skips foreshadow review when nothing is pending", async () => {
    const base = seedBase();
    base["C:/book/.oh-story/auto-review/拆文库/长夜行/latest.json"] = JSON.stringify({
      chapterPath: CHAPTER, chars: 2400, foreshadowReview: { status: "pending", pendingItems: 0 }, consistency: { findings: 0 }
    });
    const { realm } = setup(base);
    const pipeline = await refreshChapterPipeline(realm, CHAPTER);
    expect(pipeline.steps.find((step) => step.id === "foreshadowReview")?.status).toBe("skip");
    expect(pipeline.steps.find((step) => step.id === "trackingCommit")?.status).toBe("pending");
  });

  it("blocks tracking when the book has no tracking state", async () => {
    const base = seedBase();
    delete base["C:/book/拆文库/长夜行/追踪/_tracking-state.json"];
    const { realm } = setup(base);
    const pipeline = await refreshChapterPipeline(realm, CHAPTER);
    expect(pipeline.steps.find((step) => step.id === "trackingCommit")?.status).toBe("blocked");
  });
});
