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

describe("auto-review v2", () => {
  it("summarizes consistency findings injected by the checker", async () => {
    const { realm } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [{ id: "F1", title: "铜钥匙" }] })
    });
    const record = await reviewChapter(realm, "长夜行/正文/第1章 雨夜.md", CHAPTER, {
      checkConsistencyFn: (async () => ({
        findings: [
          { id: "a", rule: "location-conflict", level: "P1", subject: "林远", message: "位置冲突", evidence: [] },
          { id: "b", rule: "premature-reveal", level: "P2", subject: "铜钥匙", message: "提前揭示", evidence: [] }
        ]
      })) as never
    });
    expect(record?.consistency?.findings).toBe(2);
    expect(record?.consistency?.byLevel).toEqual({ P1: 1, P2: 1 });
    expect(record?.consistency?.top).toHaveLength(2);
  });

  it("keeps the record when the consistency check throws", async () => {
    const { realm } = setupRealm({});
    const record = await reviewChapter(realm, "长夜行/正文/第1章 雨夜.md", CHAPTER, {
      checkConsistencyFn: (async () => { throw new Error("boom"); }) as never
    });
    expect(record).not.toBeNull();
    expect(record?.consistency).toBeNull();
  });

  it("confirms candidates into planted and skips resolved items", async () => {
    const { realm } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": JSON.stringify({
        schemaVersion: 1,
        items: [
          { id: "F1", title: "铜钥匙", status: "planned" },
          { id: "F2", title: "半块玉", status: "resolved" }
        ]
      })
    });
    const { confirmForeshadowCandidates } = await import("../src/services/auto-review.js");
    const result = await confirmForeshadowCandidates(realm, {
      book: "长夜行",
      chapter: "长夜行/正文/第1章 雨夜.md",
      candidates: [{ id: "F1", title: "铜钥匙" }, { id: "F2", title: "半块玉" }],
      confirm: true
    });
    expect(result.updated).toEqual(["F1"]);
    expect(result.skipped).toEqual(["F2"]);
    const savedBytes = await realm.fs.readBytes(await realm.fs.resolve(".oh-story/foreshadows.json", { cwd: realm.cwd }) as never, undefined, 512 * 1024);
    const saved = JSON.parse(new TextDecoder().decode(savedBytes));
    expect(saved.items[0]).toMatchObject({ status: "planted", chapter: "长夜行/正文/第1章 雨夜.md" });
    expect(saved.items[1]).toMatchObject({ status: "resolved" });
  });

  it("requires confirm: true before writing", async () => {
    const { realm } = setupRealm({});
    const { confirmForeshadowCandidates } = await import("../src/services/auto-review.js");
    await expect(confirmForeshadowCandidates(realm, {
      book: "长夜行", chapter: "长夜行/正文/第1章.md", candidates: [], confirm: false
    })).rejects.toThrow(/confirm/u);
  });
});
