import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildBookGate } from "../src/services/chapter-gate.js";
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

describe("book gate performance", () => {
  it("checks 200 chapters in one batch under a generous budget", async () => {
    const seed: Record<string, string> = {};
    for (let chapter = 1; chapter <= 200; chapter += 1) {
      seed[`C:/book/长夜行/正文/第${String(chapter)}章 雨夜.md`] = `第${String(chapter)}章\n\n林远推开门。\n\n“你来了。”老人说。\n`;
    }
    const { realm } = setup(seed);
    const started = performance.now();
    const summary = await buildBookGate(realm, "长夜行");
    const elapsed = performance.now() - started;
    expect(summary.chapters).toHaveLength(200);
    expect(elapsed).toBeLessThan(4000);
    expect(summary.counts.pass + summary.counts.warn + summary.counts.block).toBe(200);
  });
});
