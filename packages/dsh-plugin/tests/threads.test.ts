import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { closeThread, listThreads, submitThreads } from "../src/services/threads.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n\n“钥匙的来历，你迟早要知道。”老人说完就咳嗽起来。";
const CHAPTER2 = "第2章 开门\n\n门后站着一个没有影子的人。";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; store: Map<string, string> } {
  const store = new Map(Object.entries(seed));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }): Promise<FsTarget> =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget) => store.has(target.displayPath)
      ? { version: "v" as unknown as FsVersion, type: "file", size: store.get(target.displayPath)!.length }
      : (target.displayPath.endsWith("/正文") || target.displayPath.endsWith("/.oh-story"))
        ? { version: "v" as unknown as FsVersion, type: "directory", size: 0 }
        : undefined,
    listDir: async (): Promise<[]> => [],
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async (target: FsTarget, content: string) => { store.set(target.displayPath, content); }
  };
  return {
    store,
    realm: {
      cwd: "C:/book", root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

const TARGET = "长夜行/正文/第1章 雨夜.md";
const SEED = {
  [`C:/book/${TARGET}`]: CHAPTER,
  "C:/book/长夜行/正文/第2章 开门.md": CHAPTER2,
  "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [
    { id: "F1", book: "长夜行", title: "铜钥匙", status: "planted", evidence: [{ path: TARGET, line: 3 }], updatedAt: 100 },
    { id: "F2", book: "长夜行", title: "门后的影子", status: "resolved", updatedAt: 200 }
  ] })
};

describe("thread ledger", () => {
  it("projects foreshadows as read-only threads without duplicating them", async () => {
    const { realm, store } = setup(SEED);
    const payload = await listThreads(realm);
    expect(payload.items.map((item) => item.id)).toEqual(["foreshadow:F1", "foreshadow:F2"]);
    expect(payload.items[0]).toMatchObject({ status: "open", readOnly: true, source: "foreshadow" });
    expect(payload.items[1]).toMatchObject({ status: "closed", readOnly: true });
    expect(payload.totals).toEqual({ open: 1, closed: 1, abandoned: 0 });
    expect(store.has("C:/book/.oh-story/threads.json")).toBe(false);
  });

  it("records a thread with verbatim evidence and rejects fabricated quotes", async () => {
    const { realm, store } = setup(SEED);
    const result = await submitThreads(realm, [{
      title: "钥匙的来历",
      type: "info",
      description: "老人知道钥匙的来历但没有说完",
      openedChapter: "第1章 雨夜",
      plannedCloseChapter: "第10章",
      importance: 4,
      evidence: [{ path: TARGET, quote: "钥匙的来历，你迟早要知道" }]
    }], "长夜行");
    expect(result.created).toBe(1);
    const saved = JSON.parse(store.get("C:/book/.oh-story/threads.json")!);
    expect(saved.items[0]).toMatchObject({ title: "钥匙的来历", type: "info", status: "open", book: "长夜行", importance: 4 });
    expect(saved.items[0].evidence[0]).toMatchObject({ path: TARGET, line: 5 });
    await expect(submitThreads(realm, [{
      title: "不存在",
      type: "suspense",
      evidence: [{ path: TARGET, quote: "这句原文里没有" }]
    }])).rejects.toThrow(/逐字引用/u);
  });

  it("updates by title+type and merges new evidence", async () => {
    const { realm, store } = setup(SEED);
    const input = {
      title: "钥匙的来历",
      type: "info" as const,
      evidence: [{ path: TARGET, quote: "钥匙的来历，你迟早要知道" }]
    };
    await submitThreads(realm, [input], "长夜行");
    const second = await submitThreads(realm, [{ ...input, evidence: [{ path: "长夜行/正文/第2章 开门.md", quote: "门后站着一个没有影子的人" }] }], "长夜行");
    expect(second).toMatchObject({ created: 0, updated: 1 });
    const saved = JSON.parse(store.get("C:/book/.oh-story/threads.json")!);
    expect(saved.items).toHaveLength(1);
    expect(saved.items[0].evidence).toHaveLength(2);
  });

  it("closes a persisted thread but refuses foreshadow projections", async () => {
    const { realm, store } = setup(SEED);
    const created = await submitThreads(realm, [{
      title: "钥匙的来历",
      type: "info",
      evidence: [{ path: TARGET, quote: "钥匙的来历，你迟早要知道" }]
    }]);
    const id = created.items.find((item) => item.source === "model")!.id;
    await closeThread(realm, { id, chapter: "第12章", confirm: true });
    const saved = JSON.parse(store.get("C:/book/.oh-story/threads.json")!);
    expect(saved.items[0]).toMatchObject({ status: "closed", closedChapter: "第12章" });
    await expect(closeThread(realm, { id: "foreshadow:F1", confirm: true })).rejects.toThrow(/只读投影/u);
    await expect(closeThread(realm, { id, confirm: false })).rejects.toThrow(/confirm/u);
  });
});

describe("thread evidence anchors", () => {
  it("relocates after edits and marks vanished quotes stale", async () => {
    const { realm, store } = setup(SEED);
    await submitThreads(realm, [{
      title: "钥匙的来历",
      type: "info",
      evidence: [{ path: TARGET, quote: "钥匙的来历，你迟早要知道" }]
    }], "长夜行");
    store.set(`C:/book/${TARGET}`, `新增开头\n${CHAPTER}`);
    let listed = await listThreads(realm, { status: "open" });
    const thread = listed.items.find((item) => item.source === "model")!;
    expect(thread.evidence[0]).toMatchObject({ line: 6, status: "moved" });
    store.set(`C:/book/${TARGET}`, "第1章 雨夜\n\n这一段完全换掉了。");
    listed = await listThreads(realm, { status: "open" });
    expect(listed.items.find((item) => item.source === "model")!.evidence[0]).toMatchObject({ status: "stale" });
  });
});
