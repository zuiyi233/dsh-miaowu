import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { listStateLedger, prepareStateLedger, setStateEntityStatus, submitStateLedger } from "../src/services/state-ledger.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n\n“钥匙的来历，你迟早要知道。”老人说完就咳嗽起来。";
const TARGET = "长夜行/正文/第1章 雨夜.md";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; store: Map<string, string> } {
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
      return [...names].map((name) => ({
        name,
        type: [...store.keys()].some((path) => path.startsWith(`${dir}${name}/`)) ? "directory" as const : "file" as const
      }));
    },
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

const SEED = {
  [`C:/book/${TARGET}`]: CHAPTER,
  "C:/book/长夜行/设定/角色.md": "# 角色\n\n## 林远\n- 目标：找回妹妹\n",
  "C:/book/长夜行/设定/世界观.md": "# 世界观\n\n## 铜钥匙\n- 只能开门一次\n"
};

describe("state ledger", () => {
  it("walks nested 设定 subdirectories for candidates", async () => {
    const { realm } = setup({
      "C:/book/长夜行/设定/角色/主角.md": "# 角色\n\n## 林远\n- 目标：找回妹妹\n"
    });
    const prepared = await prepareStateLedger(realm, { book: "长夜行" });
    expect(prepared.message).toContain("林远");
  });

  it("prepares candidates from 设定 and the requested chapter", async () => {
    const { realm } = setup(SEED);
    const prepared = await prepareStateLedger(realm, { book: "长夜行", chapterPath: TARGET });
    expect(prepared.message).toContain("设定台账");
    expect(prepared.message).toContain("林远");
    expect(prepared.message).toContain("钥匙的来历");
  });

  it("records entities, relations, rules and events with evidence", async () => {
    const { realm, store } = setup(SEED);
    const result = await submitStateLedger(realm, {
      book: "长夜行",
      entities: [
        { type: "character", name: "林远", aliases: ["小远"], evidence: [{ path: TARGET, quote: "林远把铜钥匙按在桌上" }] },
        { type: "character", name: "老人", evidence: [{ path: TARGET, quote: "老人说完就咳嗽起来" }] }
      ]
    });
    expect(result.entities).toBe(2);
    const ledger = JSON.parse(store.get("C:/book/.oh-story/state/长夜行.json")!);
    expect(ledger.entities).toHaveLength(2);
    expect(ledger.entities[0]).toMatchObject({ name: "林远", aliases: ["小远"], status: "active", source: "model" });
    expect(ledger.entities[0].evidence[0]).toMatchObject({ path: TARGET, line: 3, status: "current" });

    const lin = ledger.entities.find((entity: { name: string }) => entity.name === "林远");
    const old = ledger.entities.find((entity: { name: string }) => entity.name === "老人");
    await submitStateLedger(realm, {
      book: "长夜行",
      relations: [{ from: lin.id, to: old.id, kind: "师徒", evidence: [{ path: TARGET, quote: "钥匙的来历，你迟早要知道" }] }],
      rules: [{ title: "铜钥匙只能开门一次", evidence: [{ path: "长夜行/设定/世界观.md", quote: "只能开门一次" }] }],
      events: [{ chapter: 1, storyTime: "雨夜", participants: [lin.id], summary: "林远拿到铜钥匙", evidence: [{ path: TARGET, quote: "林远把铜钥匙按在桌上" }] }]
    });
    const saved = JSON.parse(store.get("C:/book/.oh-story/state/长夜行.json")!);
    expect(saved.relations).toHaveLength(1);
    expect(saved.rules).toHaveLength(1);
    expect(saved.events).toHaveLength(1);
  });

  it("rejects fabricated evidence and dangling relation endpoints", async () => {
    const { realm } = setup(SEED);
    await expect(submitStateLedger(realm, {
      book: "长夜行",
      entities: [{ type: "character", name: "林远", evidence: [{ path: TARGET, quote: "这句原文里没有" }] }]
    })).rejects.toThrow(/逐字引用/u);
    await expect(submitStateLedger(realm, {
      book: "长夜行",
      relations: [{ from: "char-nope", to: "char-nope2", kind: "师徒", evidence: [{ path: TARGET, quote: "林远把铜钥匙按在桌上" }] }]
    })).rejects.toThrow(/不存在的实体/u);
  });

  it("resolves moved evidence and archives an entity", async () => {
    const { realm, store } = setup(SEED);
    await submitStateLedger(realm, {
      book: "长夜行",
      entities: [{ type: "character", name: "林远", evidence: [{ path: TARGET, quote: "林远把铜钥匙按在桌上" }] }]
    });
    store.set(`C:/book/${TARGET}`, `新增开头\n${CHAPTER}`);
    let payload = await listStateLedger(realm, "长夜行");
    expect(payload.entities[0]!.evidence[0]).toMatchObject({ line: 4, status: "moved" });
    await setStateEntityStatus(realm, { book: "长夜行", id: payload.entities[0]!.id, action: "archive", confirm: true });
    payload = await listStateLedger(realm, "长夜行");
    expect(payload.entities[0]!.status).toBe("archived");
    await expect(setStateEntityStatus(realm, { book: "长夜行", id: payload.entities[0]!.id, action: "archive", confirm: false })).rejects.toThrow(/confirm/u);
  });
});
