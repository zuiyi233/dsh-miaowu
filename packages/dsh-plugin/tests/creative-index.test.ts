import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildCreativeIndex } from "../src/services/creative-index.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function normalize(path: string): string {
  const parts: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm } {
  const files = new Map(Object.entries(seed).map(([path, content]) => [normalize(path), content]));
  const dirs = new Set<string>();
  for (const path of files.keys()) {
    const parts = path.split("/");
    for (let index = 0; index < parts.length; index += 1) dirs.add(parts.slice(0, index).join("/"));
  }
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }) => targetOf(normalize(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`)),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget) => {
      const path = normalize(target.displayPath);
      if (files.has(path)) return { version: "v" as unknown as FsVersion, type: "file", size: files.get(path)!.length };
      if (dirs.has(path)) return { version: "v" as unknown as FsVersion, type: "directory", size: 0 };
      return undefined;
    },
    listDir: async (target: FsTarget) => {
      const dir = normalize(target.displayPath);
      const names = new Map<string, "file" | "directory">();
      for (const path of files.keys()) {
        if (!path.startsWith(dir === "" ? "" : `${dir}/`)) continue;
        const rest = path.slice(dir === "" ? 0 : dir.length + 1);
        const [name, ...tail] = rest.split("/");
        if (name === undefined || name === "") continue;
        names.set(name, tail.length > 0 ? "directory" : "file");
      }
      for (const path of dirs) {
        if (!path.startsWith(dir === "" ? "" : `${dir}/`)) continue;
        const rest = path.slice(dir === "" ? 0 : dir.length + 1);
        if (rest === "" || rest.includes("/")) continue;
        names.set(rest, "directory");
      }
      return [...names.entries()].map(([name, type]) => ({ name, type }));
    },
    readBytes: async (target: FsTarget) => new TextEncoder().encode(files.get(normalize(target.displayPath)) ?? ""),
    writeText: async () => undefined
  };
  return {
    realm: {
      cwd: "C:/book",
      root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

const SEED = {
  "C:/book/拆文库/长夜行/_progress.md": "| stage1 | completed | x |\n| stage2 | completed | x |\n| stage3 | pending | x |\n",
  "C:/book/拆文库/长夜行/正文/第1章 雨夜.md": "第一章",
  "C:/book/拆文库/长夜行/正文/第2章 钥匙.md": "第二章",
  "C:/book/拆文库/长夜行/拆文报告.md": "# 报告",
  "C:/book/.oh-story/analysis-quality/质量分.json": JSON.stringify({
    schemaVersion: 1,
    books: [{ name: "长夜行", score: 92, structureScore: 100, modelScore: 80, scoreSource: "model" }]
  }),
  "C:/book/.oh-story/benchmark/新书/推荐.json": JSON.stringify({ pick: { main: "长夜行", secondary: [] }, books: [{ name: "长夜行", semanticBasis: "deadbeefdeadbeef" }] }),
  "C:/book/.oh-story/semantic-review/consistency/拆文库/长夜行/正文/第1章 雨夜.json": JSON.stringify({
    schemaVersion: 1, kind: "consistency", target: "拆文库/长夜行/正文/第1章 雨夜.md", submittedAt: "2026-12-08T10:00:00.000Z",
    findings: [{ fingerprint: "a", level: "P2", category: "时间线", message: "x", evidence: "第一章", line: 1, dismissed: false },
      { fingerprint: "b", level: "P3", category: "建议", message: "y", evidence: "第一章", line: 1, dismissed: true }]
  }),
  "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [
    { id: "F1", book: "长夜行", title: "铜钥匙", status: "planted" },
    { id: "F2", book: "长夜行", title: "半块玉", status: "planned" },
    { id: "F3", book: "长夜行", title: "旧王印", status: "resolved" }
  ] }),
  "C:/book/.oh-story/auto-review/拆文库/长夜行/第2章 钥匙.pipeline.json": JSON.stringify({
    schemaVersion: 1, chapterPath: "拆文库/长夜行/正文/第2章 钥匙.md", updatedAt: "x",
    steps: [{ id: "metrics", label: "指标", status: "done" }, { id: "semanticConsistency", label: "语义", status: "pending" }]
  }),
  "C:/book/.oh-story/auto-review/拆文库/长夜行/latest.json": JSON.stringify({
    chapterPath: "拆文库/长夜行/正文/第2章 钥匙.md", chars: 2421,
    foreshadowReview: { status: "pending", pendingItems: 2 }, consistency: { findings: 1 }
  }),
  "C:/book/新书样本/设定/题材定位.md": "# 定位",
  "C:/book/新书样本/大纲/蓝图.md": "# 蓝图"
};

describe("creative index", () => {
  it("summarizes library and workspace books from existing files", async () => {
    const { realm } = setup(SEED);
    const index = await buildCreativeIndex(realm);
    const library = index.books.find((book) => book.name === "长夜行");
    const workspaceBook = index.books.find((book) => book.name === "新书样本");
    expect(library).toMatchObject({
      layout: "library", chapters: 2, latestChapter: "第2章 钥匙.md", stagesCompleted: 2, stagesTotal: 6,
      quality: { score: 92, modelScore: 80, source: "model" },
      benchmark: { slug: "新书", role: "main", stale: true },
      foreshadows: { planned: 1, planted: 1, resolved: 1 },
      semanticOpen: 1,
      pipeline: { chapterPath: "拆文库/长夜行/正文/第2章 钥匙.md", open: 1, total: 2 },
      autoReview: { chapterPath: "拆文库/长夜行/正文/第2章 钥匙.md", chars: 2421, pendingForeshadows: 2, consistencyFindings: 1 }
    });
    expect(library?.gateStatus).toBe("unknown");
    expect(workspaceBook).toMatchObject({ layout: "workspace", chapters: 0, stagesTotal: 0, gateStatus: "unknown" });
    expect(index.totals).toEqual({ books: 2, chapters: 2, openReviews: 1 });
  });

  it("exposes the latest chapter gate status for tracked books", async () => {
    const { realm } = setup({
      "C:/book/新书样本/正文/第1章 开端.md": "第1章\n",
      "C:/book/新书样本/追踪/_tracking-state.json": JSON.stringify({ last_committed_chapter: 1 }),
      "C:/book/.oh-story/semantic-review/consistency/新书样本/正文/第1章 开端.json": JSON.stringify({
        schemaVersion: 1, kind: "consistency", target: "新书样本/正文/第1章 开端.md", submittedAt: "2026-12-08T10:00:00.000Z",
        findings: [{ fingerprint: "p1", level: "P1", category: "事实", message: "矛盾", evidence: "第1章", line: 1, dismissed: false, status: "open" }]
      })
    });
    const index = await buildCreativeIndex(realm);
    const book = index.books.find((item) => item.name === "新书样本");
    expect(book).toMatchObject({ gateStatus: "block", gateReasons: 1 });
  });

  it("degrades when an auxiliary file is corrupt", async () => {
    const { realm } = setup({ ...SEED, "C:/book/.oh-story/foreshadows.json": "{broken" });
    const index = await buildCreativeIndex(realm);
    expect(index.warnings.some((warning) => warning.includes("伏笔清单损坏"))).toBe(true);
    expect(index.books.find((book) => book.name === "长夜行")?.foreshadows).toEqual({ planned: 0, planted: 0, resolved: 0 });
  });
});
