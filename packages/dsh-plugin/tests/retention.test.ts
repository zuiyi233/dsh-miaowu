import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildRetentionReport } from "../src/services/retention.js";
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

const GOOD = `第1章 雨夜

“钥匙的来历，你迟早要知道。”老人把铜钥匙按在桌上。

${"雨声压着屋檐。".repeat(120)}

门外的脚步停了。为什么偏偏是今晚？`;
const FLAT = `第1章 说明

${"世界观设定说明。".repeat(900)}

这就是本世界的全部规则。`;

describe("retention report", () => {
  it("scores an opening hook above a flat exposition chapter", async () => {
    const { realm } = setup({
      "C:/book/长夜行/正文/第1章 雨夜.md": GOOD,
      "C:/book/长夜行/正文/第2章 说明.md": FLAT
    });
    const report = await buildRetentionReport(realm, "长夜行");
    expect(report.chapters.map((chapter) => chapter.chapter)).toEqual([1, 2]);
    const first = report.chapters[0]!;
    expect(first.hook).toBe("dialogue");
    expect(first.ending).toBe("hook");
    expect(first.score).toBeGreaterThan(report.chapters[1]!.score);
    expect(report.counts.pass + report.counts.warn + report.counts.fail).toBe(2);
    expect(report.note).toContain("不代表真实读者留存");
  });

  it("rejects an empty book", async () => {
    await expect(buildRetentionReport(setup({}).realm, " ")).rejects.toThrow("book 必须非空");
  });
});
