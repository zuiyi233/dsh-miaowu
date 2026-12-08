import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildCrossBookOverview } from "../src/services/cross-book.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

function targetOf(path: string): FsTarget { return { targetKey: path, displayPath: path } as FsTarget; }

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm } {
  const store = new Map(Object.entries(seed));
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
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? "")
  };
  return {
    realm: {
      cwd: "C:/book", root: targetOf("C:/book"), fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

function ledger(book: string, entities: Array<{ id: string; name: string; status: string }>): string {
  return JSON.stringify({ schemaVersion: 1, book, entities: entities.map((entity) => ({ ...entity, type: "character", aliases: [], evidence: [] })), relations: [], events: [] });
}

describe("cross book overview", () => {
  it("finds shared names across books and flags status conflicts", async () => {
    const { realm } = setup({
      "C:/book/.oh-story/state/长夜行.json": ledger("长夜行", [{ id: "e1", name: "林远", status: "active" }, { id: "e2", name: "铜钥匙", status: "active" }]),
      "C:/book/.oh-story/state/白昼行.json": ledger("白昼行", [{ id: "e3", name: "林 远", status: "dead" }])
    });
    const overview = await buildCrossBookOverview(realm);
    expect(overview.books.map((book) => book.book)).toEqual(["白昼行", "长夜行"]);
    expect(overview.shared).toHaveLength(1);
    expect(overview.shared[0]).toMatchObject({ name: "林 远", conflict: true });
    expect(overview.shared[0]!.books.map((book) => book.book)).toEqual(["白昼行", "长夜行"]);
  });

  it("returns an empty overview without a state directory", async () => {
    const overview = await buildCrossBookOverview(setup({}).realm);
    expect(overview.books).toEqual([]);
    expect(overview.shared).toEqual([]);
  });
});
