import { describe, expect, it } from "vitest";
import { buildAutoReview, pendingForeshadowItems, reviewChapter, submitForeshadowJudgments } from "../src/services/auto-review.js";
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

function setupRealm(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; writes: string[]; store: Map<string, string> } {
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
    store,
    realm: {
      cwd: "C:/book",
      root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

const FORESHADOWS = JSON.stringify({
  schemaVersion: 1,
  items: [
    { id: "F1", title: "铜钥匙", status: "planned" },
    { id: "F2", title: "半块玉", status: "planted" },
    { id: "F3", title: "北境雪原", status: "planned" },
    { id: "F4", title: "旧王印", status: "resolved" }
  ]
});

describe("buildAutoReview", () => {
  it("只记录模型提交的候选，不按标题猜命中", () => {
    const record = buildAutoReview("长夜行/正文/第1章 雨夜.md", CHAPTER, {
      candidates: [],
      foreshadowReview: { status: "pending", pendingItems: 3 }
    });
    expect(record.chars).toBeGreaterThan(50);
    expect(record.paragraphMedian).toBeGreaterThan(0);
    expect(record.dialogueRatio).toBeGreaterThan(0);
    expect(record.foreshadowCandidates).toEqual([]);
    expect(record.foreshadowReview).toEqual({ status: "pending", pendingItems: 3 });
    expect(record.warnings.some((warning) => warning.includes("明显短于"))).toBe(true);
  });

  it("warns on short chapters and skips blank text", () => {
    expect(buildAutoReview("长夜行/正文/第1章.md", "短。")).toMatchObject({ chars: 1 });
    expect(buildAutoReview("长夜行/正文/第1章.md", "短。").warnings.some((warning) => warning.includes("明显短于"))).toBe(true);
    expect(buildAutoReview("长夜行/正文/第1章.md", "").warnings.some((warning) => warning.includes("没有中文字符"))).toBe(true);
  });
});

describe("reviewChapter", () => {
  it("正文保存后只写 auto-review，并挂起语义核对", async () => {
    const { realm, writes, store } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": FORESHADOWS,
      "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER
    });
    const record = await reviewChapter(realm, "长夜行/正文/第1章 雨夜.md", CHAPTER);
    expect(record?.foreshadowCandidates).toEqual([]);
    expect(record?.foreshadowReview).toMatchObject({ status: "pending", pendingItems: 3 });
    expect(writes).toEqual([
      "C:/book/.oh-story/auto-review/长夜行/latest.json",
      "C:/book/.oh-story/auto-review/长夜行/第1章 雨夜.pipeline.json"
    ]);
    expect(store.get("C:/book/.oh-story/foreshadows.json")).toBe(FORESHADOWS);
  });

  it("keeps the book directory when the book sits under 拆文库", async () => {
    const { realm, writes } = setupRealm({ "C:/book/.oh-story/foreshadows.json": FORESHADOWS });
    await reviewChapter(realm, "拆文库/长夜行/正文/第1章 雨夜.md", CHAPTER, {
      checkConsistencyFn: (async () => { throw new Error("skip"); }) as never
    });
    expect(writes).toEqual([
      "C:/book/.oh-story/auto-review/拆文库/长夜行/latest.json",
      "C:/book/.oh-story/auto-review/拆文库/长夜行/第1章 雨夜.pipeline.json"
    ]);
  });

  it("ignores non-chapter writes", async () => {
    const { realm, writes } = setupRealm({});
    await expect(reviewChapter(realm, "长夜行/设定/题材定位.md", CHAPTER)).resolves.toBeNull();
    expect(writes).toEqual([]);
  });

  it("lists only planned/planted items of the same book", async () => {
    const { realm } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": JSON.stringify({
        schemaVersion: 1,
        items: [
          { id: "F1", title: "铜钥匙", status: "planned", book: "长夜行" },
          { id: "F9", title: "别书的伏笔", status: "planned", book: "另一本" },
          { id: "F4", title: "旧王印", status: "resolved", book: "长夜行" }
        ]
      })
    });
    const items = await pendingForeshadowItems(realm, "长夜行/正文/第1章 雨夜.md");
    expect(items.map((item) => item.id)).toEqual(["F1"]);
  });
});

describe("semantic foreshadow review", () => {
  it("接受原文逐字引用，字幕空白差异也能定位", async () => {
    const { realm, store } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": FORESHADOWS,
      "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER
    });
    const result = await submitForeshadowJudgments(realm, "长夜行/正文/第1章 雨夜.md", [
      { id: "F1", kind: "planted", evidence: "林远把铜钥匙按在桌上", confidence: "high" },
      { id: "F2", kind: "echoed", evidence: "摸到那半块玉" },
      { id: "F3", kind: "absent", note: "本章没有北境" }
    ]);
    expect(result.accepted.map((item) => [item.id, item.kind, item.line])).toEqual([["F1", "planted", 3], ["F2", "echoed", 5]]);
    expect(result.absent).toBe(1);
    expect(result.rejected).toEqual([]);
    const latest = JSON.parse(store.get("C:/book/.oh-story/auto-review/长夜行/latest.json")!);
    expect(latest.foreshadowReview).toMatchObject({ status: "submitted", absent: 1 });
    expect(latest.foreshadowCandidates).toHaveLength(2);
    const submission = JSON.parse(store.get(`C:/book/${result.submittedPath}`)!);
    expect(submission.chapterPath).toBe("长夜行/正文/第1章 雨夜.md");
  });

  it("拒绝原文里不存在的证据与未知条目", async () => {
    const { realm } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": FORESHADOWS,
      "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER
    });
    const result = await submitForeshadowJudgments(realm, "长夜行/正文/第1章 雨夜.md", [
      { id: "F1", kind: "planted", evidence: "林远掏出一把枪" },
      { id: "F9", kind: "planted", evidence: "铜钥匙" },
      { id: "F2", kind: "echoed", evidence: "摸到那半块玉" }
    ]);
    expect(result.accepted.map((item) => item.id)).toEqual(["F2"]);
    expect(result.rejected.map((item) => item.id)).toEqual(["F1", "F9"]);
  });

  it("全部无效时抛错，避免空提交写文件", async () => {
    const { realm, writes } = setupRealm({
      "C:/book/.oh-story/foreshadows.json": FORESHADOWS,
      "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER
    });
    await expect(submitForeshadowJudgments(realm, "长夜行/正文/第1章 雨夜.md", [
      { id: "F1", kind: "planted", evidence: "不存在的句子" }
    ])).rejects.toThrow(/没有可接受的判断/u);
    expect(writes).toEqual([]);
  });
});

describe("auto-review v2", () => {
  it("summarizes consistency findings injected by the checker", async () => {
    const { realm } = setupRealm({ "C:/book/.oh-story/foreshadows.json": FORESHADOWS });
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
      "C:/book/.oh-story/foreshadows.json": FORESHADOWS
    });
    const { confirmForeshadowCandidates } = await import("../src/services/auto-review.js");
    const result = await confirmForeshadowCandidates(realm, {
      book: "长夜行",
      chapter: "长夜行/正文/第1章 雨夜.md",
      candidates: [{ id: "F1", title: "铜钥匙" }, { id: "F2", title: "半块玉" }],
      confirm: true
    });
    expect(result.updated).toEqual(["F1", "F2"]);
    expect(result.skipped).toEqual([]);
    const savedBytes = await realm.fs.readBytes(await realm.fs.resolve(".oh-story/foreshadows.json", { cwd: realm.cwd }) as never, undefined, 512 * 1024);
    const saved = JSON.parse(new TextDecoder().decode(savedBytes));
    expect(saved.items[0]).toMatchObject({ status: "planted", chapter: "长夜行/正文/第1章 雨夜.md" });
  });

  it("requires confirm: true before writing", async () => {
    const { realm } = setupRealm({});
    const { confirmForeshadowCandidates } = await import("../src/services/auto-review.js");
    await expect(confirmForeshadowCandidates(realm, {
      book: "长夜行", chapter: "长夜行/正文/第1章.md", candidates: [], confirm: false
    })).rejects.toThrow(/confirm/u);
  });
});
