import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildReviewPipeline, recordReviewFeedback } from "../src/services/review-pipeline.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

function targetOf(path: string): FsTarget { return { targetKey: path, displayPath: path } as FsTarget; }

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; store: Map<string, string>; policies: unknown[] } {
  const store = new Map(Object.entries(seed));
  const policies: unknown[] = [];
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }): Promise<FsTarget> =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/").replace(/\/\.$/u, "")),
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
      return [...names].map((name) => ({ name, type: [...store.keys()].some((path) => path.startsWith(`${dir}${name}/`)) ? "directory" as const : "file" as const, target: targetOf(`${dir}${name}`) }));
    },
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async (target: FsTarget, content: string, _expected?: unknown, _signal?: unknown, policy?: unknown) => {
      policies.push(policy);
      store.set(target.displayPath, content);
    }
  };
  return {
    store,
    policies,
    realm: {
      cwd: "C:/book", root: targetOf("C:/book"), fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({ allowed: true }) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

function seed(): Record<string, string> {
  return {
    "C:/book/设定/角色/江晨.md": "# 江晨\n",
    "C:/book/追踪/_tracking-state.json": JSON.stringify({
      book_title: "测试书", schema_version: 4, state_revision: 3, last_committed_chapter: 2,
      characters: { 江晨: { location: "文工团" } }, timeline: {}
    }),
    "C:/book/正文/第1章 开端.md": "第1章 开端\n\n江晨来到文工团。\n",
    "C:/book/正文/第2章 旧事.md": "第2章 旧事\n\n江晨想起往事。\n",
    "C:/book/正文/第3章 仓库.md": "第3章 仓库\n\n江晨在仓库找到线索。\n",
    "C:/book/.oh-story/state/book.json": JSON.stringify({
      schemaVersion: 1, book: "demo", updatedAt: "2026-12-08T00:00:00.000Z",
      entities: [{
        id: "char-jiangchen", type: "character", name: "江晨", aliases: [], status: "dead",
        lastChapter: 0, fields: {}, source: "model", updatedAt: 1,
        evidence: [{ path: "正文/第3章 仓库.md", line: 1, quote: "江晨在仓库找到线索" }]
      }],
      relations: [], rules: [], events: []
    }),
    "C:/book/.oh-story/semantic-review/consistency/正文/第3章 仓库.json": JSON.stringify({
      schemaVersion: 3, kind: "consistency", target: "正文/第3章 仓库.md", submittedAt: "2026-12-08T00:00:00.000Z",
      findings: [{
        fingerprint: "semantic-1", level: "P1", category: "人物状态", message: "已死亡角色仍在行动",
        evidence: "江晨在仓库找到线索", line: 1, dismissed: false, status: "open",
        firstSeenAt: "2026-12-08T00:00:00.000Z", lastSeenAt: "2026-12-08T00:00:00.000Z", occurrences: 2
      }]
    })
  };
}

describe("review pipeline", () => {
  it("merges rule and semantic findings with confidence and priority", async () => {
    const { realm } = setup(seed());
    const pipeline = await buildReviewPipeline(realm, { book: "demo", chapter: 3 });
    expect(pipeline.chapterPath).toBe("正文/第3章 仓库.md");
    expect(pipeline.stageCounts.rule).toBeGreaterThan(0);
    expect(pipeline.stageCounts.semantic).toBe(1);
    expect(pipeline.items[0]!.confidence).toBeGreaterThan(0.5);
    expect(pipeline.items.every((item) => item.priority > 0)).toBe(true);
  });

  it("records author feedback and down-ranks the repeated signature", async () => {
    const { realm, store, policies } = setup(seed());
    const first = await buildReviewPipeline(realm, { book: "demo", chapter: 3 });
    const target = first.items.find((item) => item.stage === "semantic")!;
    await expect(recordReviewFeedback(realm, { book: "demo", chapter: 3, key: target.key, reason: "false-positive", confirm: false })).rejects.toThrow("confirm: true");
    const record = await recordReviewFeedback(realm, { book: "demo", chapter: 3, key: target.key, reason: "false-positive", note: "设定里已复活", confirm: true });
    expect(record.reason).toBe("false-positive");
    expect(store.get("C:/book/.oh-story/review-feedback.json")).toContain("false-positive");
    expect(policies.length).toBe(1);
    const second = await buildReviewPipeline(realm, { book: "demo", chapter: 3 });
    const updated = second.items.find((item) => item.key === target.key)!;
    expect(updated.feedback?.reason).toBe("false-positive");
    expect(updated.priority).toBeLessThan(target.priority);
  });

  it("rejects an unknown reason or key", async () => {
    const { realm } = setup(seed());
    await expect(recordReviewFeedback(realm, { book: "demo", chapter: 3, key: "missing", reason: "false-positive", confirm: true })).rejects.toThrow("没有这个 finding");
    await expect(recordReviewFeedback(realm, { book: "demo", chapter: 3, key: "x", reason: "because", confirm: true })).rejects.toThrow("反馈原因");
  });
});
