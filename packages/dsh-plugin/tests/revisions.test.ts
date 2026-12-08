import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { abandonRevisionBranch, applyRevisionMerge, commitRevisionBranch, createRevisionBranch, listRevisionBranches, previewRevisionMerge } from "../src/services/revisions.js";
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

const PATH = "长夜行/正文/第1章 雨夜.md";
const BASE = "第1章\n\n林远推开门。\n";

function seed(): Record<string, string> {
  return { [`C:/book/${PATH}`]: BASE };
}

describe("prose revision branches", () => {
  it("creates a branch, commits a chapter and merges cleanly with policy", async () => {
    const { realm, store, policies } = setup(seed());
    await createRevisionBranch(realm, { book: "长夜行", name: "line-a" });
    await commitRevisionBranch(realm, { book: "长夜行", name: "line-a", changes: [{ path: PATH, content: "第1章\n\n林远推开门。\n\n雨更大了。\n" }] });
    const preview = await previewRevisionMerge(realm, { book: "长夜行", name: "line-a" });
    expect(preview.result).toBe("clean");
    expect(preview.clean).toHaveLength(1);
    const result = await applyRevisionMerge(realm, { book: "长夜行", name: "line-a", confirm: true });
    expect(result.written).toEqual([PATH]);
    expect(store.get(`C:/book/${PATH}`)).toContain("雨更大了");
    expect(policies.length).toBeGreaterThan(0);
    expect((await listRevisionBranches(realm, "长夜行")).branches[0]!.status).toBe("merged");
  });

  it("reports a conflict and requires an explicit choice", async () => {
    const { realm, store } = setup(seed());
    await createRevisionBranch(realm, { book: "长夜行", name: "line-b" });
    await commitRevisionBranch(realm, { book: "长夜行", name: "line-b", changes: [{ path: PATH, content: "第1章\n\n林远冲出门。\n" }] });
    store.set(`C:/book/${PATH}`, "第1章\n\n林远退回屋里。\n");
    const preview = await previewRevisionMerge(realm, { book: "长夜行", name: "line-b" });
    expect(preview.result).toBe("conflict");
    expect(preview.conflicts[0]!.main).toContain("退回屋里");
    await expect(applyRevisionMerge(realm, { book: "长夜行", name: "line-b", confirm: true })).rejects.toThrow("未选择方案");
    const result = await applyRevisionMerge(realm, { book: "长夜行", name: "line-b", confirm: true, choices: { [PATH]: "main" } });
    expect(result.kept).toEqual([PATH]);
    expect(store.get(`C:/book/${PATH}`)).toContain("退回屋里");
  });

  it("writes the branch side when the author chooses it", async () => {
    const { realm, store } = setup(seed());
    await createRevisionBranch(realm, { book: "长夜行", name: "line-c" });
    await commitRevisionBranch(realm, { book: "长夜行", name: "line-c", changes: [{ path: PATH, content: "第1章\n\n林远冲出门。\n" }] });
    store.set(`C:/book/${PATH}`, "第1章\n\n林远退回屋里。\n");
    const result = await applyRevisionMerge(realm, { book: "长夜行", name: "line-c", confirm: true, choices: { [PATH]: "branch" } });
    expect(result.written).toEqual([PATH]);
    expect(store.get(`C:/book/${PATH}`)).toContain("冲出门");
  });

  it("rejects paths outside the book's 正文 and abandons branches", async () => {
    const { realm } = setup(seed());
    await createRevisionBranch(realm, { book: "长夜行", name: "line-d" });
    await expect(commitRevisionBranch(realm, { book: "长夜行", name: "line-d", changes: [{ path: "长夜行/设定/角色.md", content: "x" }] })).rejects.toThrow("正文");
    const abandoned = await abandonRevisionBranch(realm, { book: "长夜行", name: "line-d", confirm: true });
    expect(abandoned.status).toBe("abandoned");
  });
});
