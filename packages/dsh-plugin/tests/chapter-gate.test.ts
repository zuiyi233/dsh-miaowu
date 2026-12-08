import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildBookGate, buildChapterGate, recordGateOverride } from "../src/services/chapter-gate.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>, cwd = "C:/book"): { realm: WorkspaceRealm; store: Map<string, string> } {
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
    writeText: async (target: FsTarget, content: string) => { store.set(target.displayPath, content); }
  };
  return {
    store,
    realm: {
      cwd, root: targetOf(cwd),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

const CHAPTER = "C:/book/长夜行/正文/第3章 门后.md";
const REVIEW = "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第3章 门后.json";

function review(findings: readonly unknown[]): string {
  return JSON.stringify({
    schemaVersion: 3,
    kind: "consistency",
    target: "长夜行/正文/第3章 门后.md",
    submittedAt: "2026-12-08T00:00:00.000Z",
    findings
  });
}

const OPEN_P1 = {
  fingerprint: "p1", level: "P1", category: "人物位置", message: "老人位置矛盾", evidence: "林远推开门", line: 3,
  dismissed: false, status: "open", firstSeenAt: "2026-12-08T00:00:00.000Z", lastSeenAt: "2026-12-08T00:00:00.000Z", occurrences: 1
};

describe("chapter gate", () => {
  it("blocks on open P1 and tracking behind", async () => {
    const { realm } = setup({
      [CHAPTER]: "第3章\n\n林远推开门。\n",
      "C:/book/长夜行/追踪/_tracking-state.json": JSON.stringify({ last_committed_chapter: 2 }),
      [REVIEW]: review([OPEN_P1])
    });
    const gate = await buildChapterGate(realm, { book: "长夜行", chapter: 3 });
    expect(gate.status).toBe("block");
    expect(gate.reasons.map((reason) => reason.code)).toEqual(expect.arrayContaining(["p1-open", "tracking-behind"]));
    expect(gate.chapterPath).toBe("长夜行/正文/第3章 门后.md");
  });

  it("downgrades a block after an explicit author override", async () => {
    const { realm, store } = setup({
      [CHAPTER]: "第3章\n\n林远推开门。\n",
      "C:/book/长夜行/追踪/_tracking-state.json": JSON.stringify({ last_committed_chapter: 2 }),
      [REVIEW]: review([OPEN_P1])
    });
    const gate = await recordGateOverride(realm, { book: "长夜行", chapter: 3, reason: "作者确认这是回忆", confirm: true });
    expect(gate.status).toBe("warn");
    expect(gate.overridden).toBe(true);
    expect(gate.override?.reason).toBe("作者确认这是回忆");
    expect(gate.overrides).toHaveLength(1);
    expect(store.get("C:/book/.oh-story/gates/overrides.jsonl")).toContain("回忆");
    await expect(recordGateOverride(realm, { book: "长夜行", chapter: 3, reason: "", confirm: true })).rejects.toThrow(/原因/u);
  });

  it("summarizes a whole book", async () => {
    const { realm } = setup({
      [CHAPTER]: "第3章\n\n林远推开门。\n",
      "C:/book/长夜行/正文/第2章 钥匙.md": "第2章\n\n老人站在门外。\n",
      "C:/book/长夜行/追踪/_tracking-state.json": JSON.stringify({ last_committed_chapter: 3 }),
      [REVIEW]: review([OPEN_P1])
    });
    const summary = await buildBookGate(realm, "长夜行");
    expect(summary.book).toBe("长夜行");
    expect(summary.chapters).toHaveLength(2);
    expect(summary.status).toBe("block");
    expect(summary.counts.block).toBeGreaterThan(0);
  });

  it("passes a clean chapter and blocks a missing one", async () => {
    const clean = await buildChapterGate(setup({
      [CHAPTER]: "第3章\n",
      "C:/book/长夜行/追踪/_tracking-state.json": JSON.stringify({ last_committed_chapter: 3 }),
      [REVIEW]: review([{
        ...OPEN_P1,
        fingerprint: "fixed", level: "P2", category: "措辞", message: "已修", status: "fixed"
      }])
    }).realm, { book: "长夜行", chapter: 3 });
    expect(clean.reasons).toEqual([]);
    expect(clean.status).toBe("pass");
    const missing = await buildChapterGate(setup({}).realm, { book: "长夜行", chapter: 9 });
    expect(missing).toMatchObject({ status: "block", chapterPath: null });
    expect(missing.reasons[0]?.code).toBe("chapter-missing");
  });
});
