import type { FileSystem, FsDirEntry, FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { listBenchmarkCards } from "../src/services/benchmark.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

const CWD = "E:\\work\\demo";
const DIR = `${CWD}/.oh-story/benchmark`;

type MemoryFs = Pick<FileSystem, "resolve" | "contains" | "stat" | "listDir" | "readBytes">;

function targetOf(displayPath: string): FsTarget {
  return { targetKey: displayPath as FsTarget["targetKey"], displayPath };
}

function keyOf(path: string, cwd = CWD): string {
  const absolute = path.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(path) ? path : `${cwd}/${path}`;
  return absolute.replace(/\/{2,}/gu, "/").replace(/\/+$/u, "");
}

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; fs: MemoryFs } {
  const store = new Map<string, { content: string; version: string }>();
  let clock = 0;
  const nextVersion = (): string => {
    clock += 1;
    return `v${String(clock)}`;
  };
  for (const [path, content] of Object.entries(seed)) store.set(keyOf(path), { content, version: nextVersion() });

  const infoOf = (path: string): FsInfo | undefined => {
    const file = store.get(path);
    if (file !== undefined) {
      return { version: file.version as unknown as FsVersion, type: "file", size: Buffer.byteLength(file.content) };
    }
    const prefix = `${path}/`;
    for (const key of store.keys()) {
      if (key.startsWith(prefix)) return { version: "dir" as unknown as FsVersion, type: "directory" };
    }
    return undefined;
  };

  const fs: MemoryFs = {
    resolve: async (path: string, options?: { readonly cwd?: string }): Promise<FsTarget> => targetOf(keyOf(path, options?.cwd)),
    contains: (parent: FsTarget, child: FsTarget): boolean =>
      child.displayPath === parent.displayPath || child.displayPath.startsWith(`${parent.displayPath}/`),
    stat: async (target: FsTarget): Promise<FsInfo | undefined> => infoOf(target.displayPath),
    listDir: async (target: FsTarget): Promise<FsDirEntry[]> => {
      const prefix = `${target.displayPath}/`;
      const seen = new Map<string, FsDirEntry>();
      for (const key of [...store.keys()].sort()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const [head, ...tail] = rest.split("/");
        if (head === undefined || head === "") continue;
        if (tail.length > 0) seen.set(head, { name: head, type: "directory" } as FsDirEntry);
        else seen.set(head, { name: head, type: "file" } as FsDirEntry);
      }
      return [...seen.values()];
    },
    readBytes: async (target: FsTarget, _signal?: AbortSignal, maxBytes?: number): Promise<Uint8Array> => {
      const file = store.get(target.displayPath);
      if (file === undefined) throw new Error("missing");
      const buffer = Buffer.from(file.content, "utf8");
      return maxBytes === undefined ? new Uint8Array(buffer) : new Uint8Array(buffer.subarray(0, maxBytes));
    }
  };

  return {
    fs,
    realm: {
      cwd: CWD,
      root: targetOf(CWD),
      fs: fs as unknown as FileSystem,
      agent: {} as WorkspaceRealm["agent"],
      sandboxPolicy: {} as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

function recommendJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    tool: "benchmark-recommend",
    profile: { preset: "balanced", weights: { genre: 30, framework: 25, rhythm: 20, style: 15, scale: 10 } },
    books: [
      { name: "参考书", status: "eligible", scores: { total: 81 }, genre: "都市异能", gates: [], complement: null },
      { name: "同质书", status: "eligible", scores: { total: 70 }, genre: "都市异能", gates: [], complement: 42 },
      { name: "半成品", status: "excluded", scores: { total: 0 }, genre: "都市异能", gates: [{ code: "incomplete", detail: "已完成 1 个阶段" }], complement: null }
    ],
    pick: { main: "参考书", secondary: ["同质书"], warnings: ["副对标只找到 1 本"] },
    cardPath: ".oh-story/benchmark/新书/基准卡.md",
    ...overrides
  });
}

describe("listBenchmarkCards", () => {
  it("returns an empty list when the directory is missing", async () => {
    const { realm } = setup({});
    await expect(listBenchmarkCards(realm)).resolves.toEqual({
      schemaVersion: 1,
      directory: ".oh-story/benchmark",
      cards: [],
      skipped: []
    });
  });

  it("reads cards, sorts books by eligibility then score, and keeps the card text", async () => {
    const { realm } = setup({
      [`${DIR}/新书/推荐.json`]: recommendJson(),
      [`${DIR}/新书/基准卡.md`]: "# 对标基准卡：新书\n"
    });
    const payload = await listBenchmarkCards(realm);
    expect(payload.cards).toHaveLength(1);
    const card = payload.cards[0]!;
    expect(card.slug).toBe("新书");
    expect(card.main).toBe("参考书");
    expect(card.secondary).toEqual(["同质书"]);
    expect(card.preset).toBe("balanced");
    expect(card.warnings).toEqual(["副对标只找到 1 本"]);
    expect(card.books.map((book) => book.name)).toEqual(["参考书", "同质书", "半成品"]);
    expect(card.cardText).toContain("对标基准卡");
    expect(card.cardPath).toBe(".oh-story/benchmark/新书/基准卡.md");
  });

  it("skips broken JSON and schema mismatches without failing the whole list", async () => {
    const { realm } = setup({
      [`${DIR}/坏JSON/推荐.json`]: "{ not json",
      [`${DIR}/旧版本/推荐.json`]: recommendJson({ schemaVersion: 2 }),
      [`${DIR}/好卡/推荐.json`]: recommendJson(),
      [`${DIR}/好卡/基准卡.md`]: "# 卡\n"
    });
    const payload = await listBenchmarkCards(realm);
    expect(payload.cards.map((card) => card.slug)).toEqual(["好卡"]);
    expect(payload.skipped.map((item) => item.slug)).toEqual(["坏JSON", "旧版本"]);
    expect(payload.skipped.every((item) => item.reason !== "")).toBe(true);
  });

  it("keeps the card when 基准卡.md is missing", async () => {
    const { realm } = setup({ [`${DIR}/新书/推荐.json`]: recommendJson() });
    const payload = await listBenchmarkCards(realm);
    expect(payload.cards[0]?.cardText).toBe("");
  });

  it("sorts cards by directory name", async () => {
    const { realm } = setup({
      [`${DIR}/乙/推荐.json`]: recommendJson(),
      [`${DIR}/甲/推荐.json`]: recommendJson(),
      [`${DIR}/甲/基准卡.md`]: "# 甲\n",
      [`${DIR}/乙/基准卡.md`]: "# 乙\n"
    });
    const payload = await listBenchmarkCards(realm);
    expect(payload.cards.map((card) => card.slug)).toEqual(["乙", "甲"]);
  });
});
