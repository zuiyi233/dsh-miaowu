import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { buildChapterContext } from "../src/services/chapter-context.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm } {
  const store = new Map(Object.entries(seed));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }): Promise<FsTarget> =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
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
      return [...names].map((name) => ({ name, type: "file" }));
    },
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async () => undefined
  };
  return {
    realm: {
      cwd: "C:/book", root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

const SEED = {
  "C:/book/长夜行/正文/第1章 雨夜.md": "第一章正文，林远拿到铜钥匙。".repeat(20),
  "C:/book/长夜行/正文/第2章 钥匙.md": "第二章正文。林远推开门，雨声更大。".repeat(20),
  "C:/book/长夜行/大纲/蓝图草案-第1-5章.md": "# 蓝图\n\n## 第2章 钥匙\n- 核心事件：拿到钥匙\n\n## 第3章 门后\n- 核心事件：门后有人\n- 爽点：第一次反杀\n\n## 第4章 追踪\n- 核心事件：追踪\n",
  "C:/book/长夜行/设定/世界观.md": "# 世界观",
  "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [
    { id: "F1", book: "长夜行", title: "铜钥匙", status: "planted" },
    { id: "F2", book: "长夜行", title: "门后的脚步声", status: "planned", plannedPayoffChapter: "第3章" },
    { id: "F3", book: "长夜行", title: "旧王印", status: "resolved" }
  ] }),
  "C:/book/.oh-story/benchmark/新书/基准参数.json": JSON.stringify({ chapterChars: 3200, payoffEvery: 3, payoffRange: [3, 6], volumeChapters: 40, main: "参考书" }),
  "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json": JSON.stringify({
    target: "长夜行/正文/第1章 雨夜.md",
    findings: [{ fingerprint: "a", level: "P2", category: "时间线", message: "雨夜时间跳跃", evidence: "雨声更大", dismissed: false }]
  })
};

describe("chapter context packet", () => {
  it("assembles blueprint, previous tail, due foreshadow, baseline and open findings", async () => {
    const { realm } = setup(SEED);
    const packet = await buildChapterContext(realm, "长夜行", 3);
    expect(packet.text).toContain("## 本章蓝图");
    expect(packet.text).toContain("门后有人");
    expect(packet.text).toContain("上一章结尾");
    expect(packet.text).toContain("雨声更大");
    expect(packet.text).toContain("【本章计划回收】F2 门后的脚步声");
    expect(packet.text).toContain("章长约 3200 字");
    expect(packet.text).toContain("雨夜时间跳跃");
    expect(packet.text).toContain("长夜行/设定/世界观.md");
    expect(packet.text).not.toContain("旧王印");
  });

  it("reports missing blueprint and settings without failing", async () => {
    const { realm } = setup({ "C:/book/新书/正文/第1章.md": "第一章" });
    const packet = await buildChapterContext(realm, "新书", 1);
    expect(packet.text).toContain("没有找到本章蓝图");
    expect(packet.text).toContain("这是第一章");
    expect(packet.text).toContain("没有 .oh-story/benchmark");
  });
});
