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

const BLUEPRINT = "# 蓝图\n\n## 第2章 钥匙\n- 核心事件：拿到钥匙\n\n## 第3章 门后\n- 核心事件：门后有人\n- 爽点：第一次反杀\n";
const SEED = {
  "C:/book/长夜行/正文/第1章 雨夜.md": "第一章正文，林远拿到铜钥匙。".repeat(20),
  "C:/book/长夜行/正文/第2章 钥匙.md": "第二章正文。林远推开门，雨声更大。".repeat(20),
  "C:/book/长夜行/大纲/蓝图草案.md": BLUEPRINT,
  "C:/book/长夜行/设定/世界观.md": "# 世界观",
  "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [
    { id: "F1", book: "长夜行", title: "铜钥匙", status: "planted", evidence: [{ path: "长夜行/正文/第1章 雨夜.md", line: 2 }] },
    { id: "F2", book: "长夜行", title: "门后的脚步声", status: "planned", plannedPayoffChapter: "第3章" },
    { id: "F3", book: "长夜行", title: "旧王印", status: "resolved" }
  ] }),
  "C:/book/.oh-story/benchmark/新书/基准参数.json": JSON.stringify({ chapterChars: 3200, payoffEvery: 3, payoffRange: [3, 6], volumeChapters: 40, main: "参考书" }),
  "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json": JSON.stringify({
    target: "长夜行/正文/第1章 雨夜.md",
    findings: [
      { fingerprint: "open1", level: "P2", category: "时间线", message: "雨夜时间跳跃", evidence: "雨声更大", line: 3, status: "open", dismissed: false },
      { fingerprint: "fixed1", level: "P3", category: "措辞", message: "已经修过", evidence: "铜钥匙", line: 1, status: "fixed", dismissed: false }
    ]
  })
};

describe("chapter relation items", () => {
  it("turns the context packet into jumpable items", async () => {
    const { realm } = setup(SEED);
    const packet = await buildChapterContext(realm, "长夜行", 3);
    const blueprint = packet.items.find((item) => item.kind === "blueprint");
    expect(blueprint).toMatchObject({ path: "长夜行/大纲/蓝图草案.md", line: 6 });
    expect(blueprint?.title).toContain("第3章 门后");

    const previous = packet.items.find((item) => item.kind === "previous");
    expect(previous?.path).toBe("长夜行/正文/第2章 钥匙.md");

    const due = packet.items.find((item) => item.kind === "foreshadow" && item.title.includes("F2"));
    expect(due).toMatchObject({ due: true, status: "planned" });

    const planted = packet.items.find((item) => item.kind === "foreshadow" && item.title.includes("F1"));
    expect(planted).toMatchObject({ path: "长夜行/正文/第1章 雨夜.md", line: 2 });

    const open = packet.items.find((item) => item.kind === "finding" && item.fingerprint === "open1");
    expect(open).toMatchObject({ path: "长夜行/正文/第1章 雨夜.md", line: 3, status: "open" });
    expect(packet.items.some((item) => item.fingerprint === "fixed1")).toBe(false);

    expect(packet.items.some((item) => item.kind === "benchmark" && item.path === ".oh-story/benchmark/新书/基准参数.json")).toBe(true);
    expect(packet.items.some((item) => item.kind === "setting" && item.path === "长夜行/设定/世界观.md")).toBe(true);
  });

  it("keeps the text packet unchanged for the model tool", async () => {
    const { realm } = setup(SEED);
    const packet = await buildChapterContext(realm, "长夜行", 3);
    expect(packet.text).toContain("## 本章蓝图");
    expect(packet.text).toContain("【本章计划回收】F2 门后的脚步声");
    expect(packet.text).toContain("雨夜时间跳跃");
    expect(packet.text).not.toContain("已经修过");
  });
});

describe("blueprint findings in chapter relations", () => {
  it("includes open blueprint findings alongside consistency findings", async () => {
    const { realm } = setup({
      ...SEED,
      "C:/book/.oh-story/semantic-review/blueprint/长夜行/大纲/蓝图草案.json": JSON.stringify({
        schemaVersion: 3,
        kind: "blueprint",
        target: "长夜行/大纲/蓝图草案.md",
        submittedAt: "2026-12-08T12:00:00.000Z",
        findings: [{
          fingerprint: "bp-open", level: "P2", category: "动机", message: "门后动机不成立",
          evidence: "核心事件：门后有人", line: 7, dismissed: false, status: "open",
          firstSeenAt: "2026-12-08T12:00:00.000Z", lastSeenAt: "2026-12-08T12:00:00.000Z", occurrences: 1
        }]
      })
    });
    const packet = await buildChapterContext(realm, "长夜行", 3);
    const item = packet.items.find((entry) => entry.fingerprint === "bp-open");
    expect(item).toMatchObject({ kind: "finding", path: "长夜行/大纲/蓝图草案.md", status: "open" });
  });
});
