import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildBookPlan, buildBookPlanImpact, exportBookPlan, renderBookPlanMarkdown } from "../src/services/book-plan.js";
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
      return [...names].map((name) => ({ name, type: [...store.keys()].some((path) => path.startsWith(`${dir}${name}/`)) ? "directory" as const : "file" as const }));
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

function review(findings: readonly unknown[], target = "长夜行/正文/第3章 门后.md"): string {
  return JSON.stringify({
    schemaVersion: 3,
    kind: "consistency",
    target,
    submittedAt: "2026-12-08T00:00:00.000Z",
    findings
  });
}

const OPEN_P1 = {
  fingerprint: "p1", level: "P1", category: "人物位置", message: "老人位置矛盾", evidence: "林远推开门", line: 3,
  dismissed: false, status: "open", firstSeenAt: "2026-12-08T00:00:00.000Z", lastSeenAt: "2026-12-08T00:00:00.000Z", occurrences: 1
};
const OPEN_P2 = {
  fingerprint: "p2", level: "P2", category: "时间线", message: "时间顺序可疑", evidence: "雨夜", line: 2,
  dismissed: false, status: "open", firstSeenAt: "2026-12-08T00:00:00.000Z", lastSeenAt: "2026-12-08T00:00:00.000Z", occurrences: 1
};

function seedBook(): Record<string, string> {
  return {
    "C:/book/长夜行/正文/第1章 雨夜.md": "第1章\n\n林远推开门。\n",
    "C:/book/长夜行/正文/第2章 钥匙.md": "第2章\n\n铜钥匙在桌上。\n",
    "C:/book/长夜行/正文/第3章 门后.md": "第3章\n\n老人站在门外。\n",
    "C:/book/长夜行/追踪/_tracking-state.json": JSON.stringify({ last_committed_chapter: 3 }),
    "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json": review([], "长夜行/正文/第1章 雨夜.md"),
    "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第2章 钥匙.json": review([OPEN_P2]),
    "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第3章 门后.json": review([OPEN_P1]),
    "C:/book/.oh-story/foreshadows.json": JSON.stringify({
      items: [{
        id: "f1", book: "长夜行", title: "铜钥匙的来历", status: "planted", importance: 3,
        plannedPayoffChapter: "2", source: "manual", createdAt: 1, updatedAt: 1
      }]
    }),
    "C:/book/.oh-story/threads.json": JSON.stringify({
      schemaVersion: 1,
      items: [{
        id: "t1", title: "老人是否说谎", type: "suspense", status: "open", book: "长夜行",
        openedChapter: "1", plannedCloseChapter: "3", evidence: [], importance: 3, source: "model", createdAt: 1, updatedAt: 1
      }]
    })
  };
}

describe("book plan", () => {
  it("compiles per-chapter tasks from gate, foreshadows and threads", async () => {
    const { realm } = setup(seedBook());
    const plan = await buildBookPlan(realm, "长夜行");
    expect(plan.totals.chapters).toBe(3);
    expect(plan.totals.blocked).toBeGreaterThanOrEqual(1);
    const byChapter = new Map(plan.chapters.map((chapter) => [chapter.chapter, chapter]));
    expect(byChapter.get(2)!.tasks.some((task) => task.kind === "foreshadow")).toBe(true);
    expect(byChapter.get(3)!.tasks.some((task) => task.kind === "thread")).toBe(true);
    expect(byChapter.get(1)!.status).toBe("ready");
    expect(plan.next.length).toBeGreaterThan(0);
    expect(plan.note).toContain("不自动改写");
  });

  it("marks later chapters affected by an edit and renders markdown", async () => {
    const { realm } = setup(seedBook());
    const plan = await buildBookPlan(realm, "长夜行");
    const impact = buildBookPlanImpact(plan, 1);
    expect(impact.affected.map((entry) => entry.chapter)).toEqual([2, 3]);
    expect(impact.affected[1]!.reasons).toContain("跨章线索关闭");
    expect(renderBookPlanMarkdown(plan)).toContain("## 逐章任务");
    expect(renderBookPlanMarkdown(plan)).toContain("铜钥匙的来历");
  });

  it("exports only with confirm and records the sandbox policy", async () => {
    const { realm, store, policies } = setup(seedBook());
    await expect(exportBookPlan(realm, "长夜行", false)).rejects.toThrow("confirm: true");
    const result = await exportBookPlan(realm, "长夜行", true);
    expect(result.path).toBe(".oh-story/book-plan/长夜行.md");
    expect(store.get("C:/book/.oh-story/book-plan/长夜行.md")).toContain("全书任务链");
    expect(policies).toHaveLength(1);
  });
});
