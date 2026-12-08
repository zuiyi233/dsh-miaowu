import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildRelationTriage } from "../src/services/relation-triage.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>, cwd = "C:/book"): { realm: WorkspaceRealm } {
  const store = new Map(Object.entries(seed));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }): Promise<FsTarget> =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? cwd}/${path}`.replace(/\/{2,}/gu, "/").replace(/\/\.$/u, "")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget) => {
      if (store.has(target.displayPath)) return { version: "v" as unknown as FsVersion, type: "file", size: store.get(target.displayPath)!.length };
      const dir = `${target.displayPath}/`;
      if ([...store.keys()].some((path) => path.startsWith(dir))) return { version: "v" as unknown as FsVersion, type: "directory", size: 0 };
      return undefined;
    },
    listDir: async (target: FsTarget) => {
      const dir = `${target.displayPath}/`;
      const names = new Set<string>();
      for (const path of store.keys()) if (path.startsWith(dir)) names.add(path.slice(dir.length).split("/")[0]!);
      return [...names].map((name) => ({
        name,
        type: [...store.keys()].some((path) => path.startsWith(`${dir}${name}/`)) ? "directory" as const : "file" as const
      }));
    },
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async () => undefined
  };
  return {
    realm: {
      cwd, root: targetOf(cwd),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n";
const SEED: Record<string, string> = {
  "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER,
  "C:/book/长夜行/正文/第2章 开门.md": "第2章\n",
  "C:/book/长夜行/正文/第3章 门后.md": "第3章\n",
  "C:/book/长夜行/正文/第4章 追踪.md": "第4章\n",
  "C:/book/长夜行/正文/第5章 收网.md": "第5章\n",
  "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [
    { id: "F1", book: "长夜行", title: "铜钥匙", status: "planted", plannedPayoffChapter: "第3章", evidence: [{ path: "长夜行/正文/第1章 雨夜.md", line: 3 }], importance: 5, createdAt: 1, updatedAt: 1_700_000_000_000 },
    { id: "F2", book: "长夜行", title: "后面才收", status: "planned", plannedPayoffChapter: "第9章", importance: 3, createdAt: 1, updatedAt: 1_700_000_000_000 }
  ] }),
  "C:/book/.oh-story/threads.json": JSON.stringify({ schemaVersion: 1, items: [
    {
      id: "thread-a", title: "钥匙的来历", type: "info", status: "open", book: "长夜行",
      plannedCloseChapter: "第2章", description: "还没交代",
      evidence: [{ path: "长夜行/正文/第1章 雨夜.md", line: 3, quote: "林远把铜钥匙按在桌上" }],
      importance: 4, source: "model", createdAt: 1, updatedAt: 1_700_000_000_000
    }
  ] }),
  "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json": JSON.stringify({
    schemaVersion: 3,
    kind: "consistency",
    target: "长夜行/正文/第1章 雨夜.md",
    submittedAt: "2026-12-01T00:00:00.000Z",
    findings: [{
      fingerprint: "open0001", level: "P1", category: "人物位置", message: "老人位置矛盾",
      evidence: "这句原文里已经不存在", line: 2, dismissed: false, status: "open",
      firstSeenAt: "2026-12-01T00:00:00.000Z", lastSeenAt: "2026-12-01T00:00:00.000Z", occurrences: 1
    }]
  }),
  "C:/book/.oh-story/tasks/candidates.json": JSON.stringify([{
    id: "cand-1", kind: "semantic-fix", title: "修老人位置", payload: {
      kind: "consistency", target: "长夜行/正文/第1章 雨夜.md", findingFingerprint: "gone"
    }, target: "长夜行/正文/第1章 雨夜.md", status: "proposed", createdAt: 1_700_000_000_000
  }])
};

describe("relation triage", () => {
  it("prioritizes findings, stale anchors, overdue promises and dangling candidates", async () => {
    const { realm } = setup(SEED);
    const payload = await buildRelationTriage(realm);
    const kinds = payload.items.map((item) => item.kind);
    expect(kinds).toContain("finding-open");
    expect(kinds).toContain("anchor-stale");
    expect(kinds).toContain("foreshadow-overdue");
    expect(kinds).toContain("thread-overdue");
    expect(kinds).toContain("candidate-dangling");
    expect(payload.items.find((item) => item.kind === "foreshadow-overdue")?.title).toContain("F1");
    expect(payload.items.some((item) => item.title.includes("F2"))).toBe(false);
    expect(payload.items[0]?.severity).toBe("P0");
    expect(payload.metrics.findings).toMatchObject({ total: 1, open: 1 });
    expect(payload.metrics.threads).toMatchObject({ open: 3, closedOnTime: 0, closedLate: 0 });
    expect(payload.metrics.candidates).toEqual({ semanticFixProposed: 1, semanticFixApplied: 0 });
  });

  it("returns a deterministic empty shape for a clean workspace", async () => {
    const { realm } = setup({ "C:/clean/空书/正文/第1章.md": "第1章\n" }, "C:/clean");
    const payload = await buildRelationTriage(realm);
    expect(payload.items).toEqual([]);
    expect(payload.totals).toEqual({ P0: 0, P1: 0, P2: 0, P3: 0 });
  });
});
