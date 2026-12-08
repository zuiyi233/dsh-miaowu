import { describe, expect, it } from "vitest";
import { buildAutoReview, reviewChapter } from "../src/services/auto-review.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";
import type { FileSystem, FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";

const CHAPTER = [
  "第1章 雨夜",
  "",
  "“你终于来了。”林远把铜钥匙按在桌上。",
  "",
  "窗外的雨一直没停，巷口那盏灯忽明忽暗，像有人在外面等着。林远没有回头，只把手伸进怀里，摸到那半块玉。",
  "",
  "“钥匙的来历，你迟早要知道。”老人说完就咳嗽起来。"
].join("\n");

function targetOf(displayPath: string): FsTarget {
  return { targetKey: displayPath, displayPath } as FsTarget;
}

function setupRealm(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; writes: string[] } {
  const store = new Map(Object.entries(seed));
  const writes: string[] = [];
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }) => targetOf(`${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget): Promise<FsInfo | undefined> =>
      store.has(target.displayPath)
        ? { version: "v" as unknown as FsVersion, type: "file", size: store.get(target.displayPath)!.length }
        : undefined,
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async (target: FsTarget, content: string) => {
      writes.push(target.displayPath);
      store.set(target.displayPath, content);
    }
  };
  return {
    writes,
    realm: {
      cwd: "C:/book",
      root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

describe("buildAutoReview", () => {
  it("measures the chapter and finds foreshadow candidates by title", () => {
    const record = buildAutoReview("长夜行/正文/第1章 雨夜.md", CHAPTER, [
      { id: "F1", title: "铜钥匙" },
      { id: "F2", title: "半块玉" },
      { id: "F3", title: "不存在的伏笔" }
    ]);
    expect(record.chars).toBeGreaterThan(50);
    expect(record.paragraphMedian).toBeGreaterThan(0);
    expect(record.dialogueRatio).toBeGreaterThan(0);
    expect(record.foreshadowCandidates.map((item) => item.id)).toEqual(["F1", "F2"]);
    expect(record.warnings.some((warning) => warning.includes("明显短于"))).toBe(true);
  });

  it("warns on short chapters and skips blank text", () => {
    expect(buildAutoReview("长夜行/正文/第1章.md", "短。", [])).toMatchObject({ chars: 1 });
    expect(buildAutoReview("长夜行/正文/第1章.md", "短。", []).warnings.some((warning) => warning.includes("明显短于"))).toBe(true);
    expect(buildAutoReview("长夜行/正文/第1章.md", "", []).warnings.some((warning) => warning.includes("没有中文字符"))).toBe(true);
  });
});

describe("reviewChapter", () => {
  it("writes only under .oh-story/auto-review for 正文 saves", async () => {
    const { realm, writes } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [{ id: "F1", title: "铜钥匙" }] })
    });
    const record = await reviewChapter(realm, "长夜行/正文/第1章 雨夜.md", CHAPTER);
    expect(record?.foreshadowCandidates.map((item) => item.id)).toEqual(["F1"]);
    expect(writes).toEqual(["C:/book/.oh-story/auto-review/长夜行/latest.json"]);
  });

  it("ignores non-chapter writes", async () => {
    const { realm, writes } = setupRealm({});
    await expect(reviewChapter(realm, "长夜行/设定/题材定位.md", CHAPTER)).resolves.toBeNull();
    expect(writes).toEqual([]);
  });
});
