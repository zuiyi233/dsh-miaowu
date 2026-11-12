import { describe, expect, it, vi } from "vitest";
import type { FileSystem, FsDirEntry, FsInfo, FsTarget } from "@deepseek-ai/dsh-fs";
import {
  extractEntities,
  extractForeshadows,
  extractRelations,
  extractScenes,
  extractTimeline,
  listAnalysisBooks,
  listSidecarBooks,
  parseAllBooks,
  parseBookTree,
  parseQueryPaging,
  queryAnalysis,
  querySidecar,
  readSidecar,
  writeSidecar,
  type AnalysisEntity,
  type AnalysisFs,
  type BookDocInput,
  type BookSidecar
} from "../src/services/analysis.js";
import { renderBookReport } from "../src/services/analysis-report.js";

function target(displayPath: string): FsTarget {
  return { targetKey: displayPath as FsTarget["targetKey"], displayPath };
}

function version(value: string): FsInfo["version"] {
  return value as FsInfo["version"];
}

/**
 * 轻量内存 FileSystem:路径即 key,测试只用 resolve/contains/stat/listDir/readBytes/writeText。
 * versions 按路径记录文件版本,构造后仍可原地修改(测 version 变更触发增量解析)。
 */
function memoryFs(
  files: Record<string, string>,
  versions: Record<string, string> = {}
): { fs: AnalysisFs; written: Map<string, string> } {
  const store = new Map<string, string>(Object.entries(files));
  const written = new Map<string, string>();
  const fs = {
    resolve: vi.fn(async (path: string, options?: { readonly cwd?: string }): Promise<FsTarget> =>
      target(path.startsWith("/") ? path : `${options?.cwd ?? ""}/${path}`)),
    contains: vi.fn((parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath)),
    stat: vi.fn(async (entry: FsTarget): Promise<FsInfo | undefined> => {
      if (store.has(entry.displayPath)) {
        const size = store.get(entry.displayPath)?.length;
        const fileVersion = version(versions[entry.displayPath] ?? "v1");
        return size === undefined ? { type: "file", version: fileVersion } : { type: "file", version: fileVersion, size };
      }
      const prefix = `${entry.displayPath}/`;
      for (const key of store.keys()) {
        if (key.startsWith(prefix)) return { type: "directory", version: version("v1") };
      }
      return undefined;
    }),
    listDir: vi.fn(async (entry: FsTarget): Promise<FsDirEntry[]> => {
      const prefix = `${entry.displayPath}/`;
      const children = new Map<string, "file" | "directory">();
      for (const key of store.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash === -1) children.set(rest, "file");
        else children.set(rest.slice(0, slash), "directory");
      }
      return [...children.entries()]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([name, type]) => ({ name, type, target: target(`${entry.displayPath}/${name}`) }));
    }),
    readBytes: vi.fn(async (entry: FsTarget): Promise<Uint8Array> => {
      const content = store.get(entry.displayPath);
      if (content === undefined) throw new Error("missing");
      return new TextEncoder().encode(content);
    }),
    writeText: vi.fn(async (entry: FsTarget, content: string): Promise<{ operation: "create" | "update"; version: FsInfo["version"] }> => {
      store.set(entry.displayPath, content);
      written.set(entry.displayPath, content);
      // 模拟真实 fs:写入后版本推进(sidecar 文件与源文件一致),重解析 diff 测试依赖此语义。
      versions[entry.displayPath] = "v2";
      return { operation: "update", version: version("v2") };
    })
  } as unknown as AnalysisFs;
  // FileSystem 抽象类无运行期依赖,此处仅复用其方法签名做类型兼容断言。
  void (null as unknown as FileSystem | null);
  return { fs, written };
}

/** 让 readBytes 按需抛错或返回替换字节,其余走原实现——模拟磁盘与解码故障。 */
function stubReadBytes(
  fs: AnalysisFs,
  stub: (entry: FsTarget, original: (target: FsTarget) => Promise<Uint8Array>) => Promise<Uint8Array>
): void {
  const mock = fs.readBytes as unknown as (entry: FsTarget) => Promise<Uint8Array>;
  (fs as unknown as { readBytes: unknown }).readBytes = vi.fn(
    async (entry: FsTarget): Promise<Uint8Array> => stub(entry, mock)
  );
}

const CWD = "/books/demo";
const MB = 1_048_576;

const CHARACTERS = [
  "# 角色档案与关系",
  "",
  "## 角色档案",
  "",
  "## 萧炎",
  "",
  "别名：炎帝、萧三少",
  "",
  "- **药尘**：师父，灵魂体",
  "",
  "## 关系",
  "",
  "- 萧炎 — 药尘（师徒）",
  "- 萧炎 与 纳兰嫣然 是 退婚对手"
].join("\n");

const PLOT = [
  "# 剧情与伏笔",
  "",
  "## 时间线",
  "",
  "- 萧炎三岁练气（时间：幼年）",
  "- 纳兰嫣然上门退婚",
  "",
  "## 伏笔地图",
  "",
  "- 戒指里的老爷爷（埋设）",
  "- 退婚之耻已回收",
  "",
  "### 神秘戒指",
  "",
  "## 第一幕·乌坦城",
  "",
  "正文段落。"
].join("\n");

// 第 1 行是 H1,世界观节从第 3 行开始;两个实体标题行号用于断言证据准确。
const WORLD = ["# 世界观", "", "## 势力", "", "## 云岚宗", "", "- **纳兰嫣然**：少宗主", "", "## 地理", "", "### 加玛圣城"].join("\n");

function docs(): BookDocInput[] {
  return [
    { path: "拆文库/斗破/角色档案与关系.md", content: CHARACTERS, bytes: CHARACTERS.length, version: "v1" },
    { path: "拆文库/斗破/剧情与伏笔.md", content: PLOT, bytes: PLOT.length, version: "v1" },
    { path: "拆文库/斗破/世界观.md", content: WORLD, bytes: WORLD.length, version: "v1" }
  ];
}

function asInput(path: string, content: string): BookDocInput {
  return { path, content, bytes: content.length, version: "v1" };
}

describe("拆书解析器", () => {
  it("抽取实体/关系/时间线/伏笔/场景的数量与字段", () => {
    const inputs = docs();
    expect(extractEntities(inputs).map((entity) => entity.name)).toEqual(["萧炎", "药尘", "云岚宗", "纳兰嫣然", "加玛圣城"]);

    const relations = extractRelations(inputs);
    expect(relations).toHaveLength(2);
    expect(relations[0]).toMatchObject({ from: "萧炎", to: "药尘", kind: "师徒" });
    expect(relations[1]).toMatchObject({ from: "萧炎", to: "纳兰嫣然", kind: "退婚对手" });

    const timeline = extractTimeline(inputs);
    expect(timeline).toHaveLength(2);
    expect(timeline[0]).toMatchObject({ label: "萧炎三岁练气", at: "幼年" });
    expect(timeline[1]).toMatchObject({ label: "纳兰嫣然上门退婚" });

    const foreshadows = extractForeshadows(inputs);
    expect(foreshadows.map((item) => item.title)).toEqual(["戒指里的老爷爷", "退婚之耻", "神秘戒指"]);
    expect(foreshadows[0]?.status).toBe("planted");
    expect(foreshadows[1]?.status).toBe("resolved");
    expect(foreshadows[2]?.status).toBe("open");

    const scenes = extractScenes(inputs);
    expect(scenes.map((scene) => scene.title)).toEqual(["第一幕·乌坦城"]);
  });

  it("实体别名合并且类型由所在节推断", () => {
    const entities = extractEntities(docs());
    expect(entities.find((entity) => entity.name === "萧炎")).toMatchObject({ type: "character", aliases: ["炎帝", "萧三少"] });
    expect(entities.find((entity) => entity.name === "云岚宗")?.type).toBe("faction");
    expect(entities.find((entity) => entity.name === "加玛圣城")?.type).toBe("location");
  });

  it("证据行号等于标题与内容的实际 1-based 行号", () => {
    const entities = extractEntities(docs());
    // CHARACTERS: "## 萧炎" 在第 5 行,"- **药尘**" 在第 9 行;"## 关系" 是关系节,不产实体。
    expect(entities.find((entity) => entity.name === "萧炎")?.evidence).toEqual([{ path: "拆文库/斗破/角色档案与关系.md", line: 5 }]);
    expect(entities.find((entity) => entity.name === "药尘")?.evidence).toEqual([{ path: "拆文库/斗破/角色档案与关系.md", line: 9 }]);

    // WORLD: "## 云岚宗" 第 5 行,"- **纳兰嫣然**" 第 7 行,"### 加玛圣城" 第 11 行。
    expect(entities.find((entity) => entity.name === "云岚宗")?.evidence).toEqual([{ path: "拆文库/斗破/世界观.md", line: 5 }]);
    expect(entities.find((entity) => entity.name === "纳兰嫣然")?.evidence).toEqual([{ path: "拆文库/斗破/世界观.md", line: 7 }]);
    expect(entities.find((entity) => entity.name === "加玛圣城")?.evidence).toEqual([{ path: "拆文库/斗破/世界观.md", line: 11 }]);

    // PLOT: "## 伏笔地图" 第 8 行,伏笔列表第 10/11 行;"### 神秘戒指" 第 13 行;"## 第一幕" 第 15 行。
    const foreshadows = extractForeshadows(docs());
    expect(foreshadows[0]?.evidence).toEqual([{ path: "拆文库/斗破/剧情与伏笔.md", line: 10 }]);
    expect(foreshadows[1]?.evidence).toEqual([{ path: "拆文库/斗破/剧情与伏笔.md", line: 11 }]);
    expect(foreshadows[2]?.evidence).toEqual([{ path: "拆文库/斗破/剧情与伏笔.md", line: 13 }]);
    expect(extractScenes(docs())[0]?.evidence).toEqual([{ path: "拆文库/斗破/剧情与伏笔.md", line: 15 }]);
    expect(extractScenes(docs())[0]?.evidence).toEqual([{ path: "拆文库/斗破/剧情与伏笔.md", line: 15 }]);

    const relations = extractRelations(docs());
    expect(relations[0]?.evidence).toEqual([{ path: "拆文库/斗破/角色档案与关系.md", line: 13 }]);
    expect(relations[1]?.evidence).toEqual([{ path: "拆文库/斗破/角色档案与关系.md", line: 14 }]);

    const timeline = extractTimeline(docs());
    expect(timeline[0]?.evidence).toEqual([{ path: "拆文库/斗破/剧情与伏笔.md", line: 5 }]);
  });

  it("对缺节与未知结构不抛错", () => {
    const empty: BookDocInput[] = [asInput("拆文库/空书/随笔.md", "# 随笔\n\n今天天气不错,写点散文。\n\n- 买菜\n- 做饭\n")];
    expect(parseBookTree("空书", empty)).toMatchObject({
      book: "空书",
      entities: [],
      relations: [],
      timeline: [],
      foreshadows: [],
      scenes: []
    });
    expect(parseBookTree("无书", [])).toMatchObject({ book: "无书", entities: [] });
    // _progress.md 只作参考,不产记录。
    const progress = [asInput("拆文库/斗破/_progress.md", "## 萧炎\n\n- 萧炎 — 药尘（师徒）\n")];
    expect(parseBookTree("斗破", progress)).toMatchObject({ entities: [], relations: [] });
  });
});

describe("sidecar 与查询", () => {
  it("parse 逐书落盘并返回计数,query 按 kind 过滤与子串匹配", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/斗破/剧情与伏笔.md": PLOT,
      "/books/demo/拆文库/斗破/世界观.md": WORLD
    });
    const root = await fs.resolve(CWD);
    const result = await parseAllBooks(fs, CWD, root, MB);
    expect(result.books).toEqual([{
      book: "斗破",
      entityCount: 5,
      relationCount: 2,
      timelineCount: 2,
      foreshadowCount: 3,
      sceneCount: 1,
      changed: true,
      skipped: false,
      failureCount: 0,
      // 纵深:二级分节(萧炎/时间线/伏笔地图/第一幕·乌坦城/云岚宗/地理)全部有证据命中;容器节(角色档案/关系/势力)不统计。
      coverage: { sections: 6, extracted: 6 }
    }]);
    expect(result.orphans).toEqual([]);

    const sidecar = await readSidecar(fs, CWD, root, "斗破", MB);
    expect(sidecar?.book).toBe("斗破");
    expect(sidecar?.sourceFiles.map((file) => file.path)).toEqual([
      "拆文库/斗破/世界观.md",
      "拆文库/斗破/剧情与伏笔.md",
      "拆文库/斗破/角色档案与关系.md"
    ]);

    // 子串匹配大小写不敏感,空 q 全量返回。
    const { hits } = await queryAnalysis(fs, CWD, root, "斗破", "entity", "萧炎", MB);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ book: "斗破", kind: "entity" });
    expect((await queryAnalysis(fs, CWD, root, "斗破", "relation", "萧炎", MB)).hits).toHaveLength(2);
    expect((await queryAnalysis(fs, CWD, root, "斗破", "entity", "", MB)).hits).toHaveLength(5);
    expect((await queryAnalysis(fs, CWD, root, "斗破", "all", "退婚", MB)).hits).toHaveLength(3);
  });

  it("export 可 roundtrip 且字段齐全", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/斗破/剧情与伏笔.md": PLOT,
      "/books/demo/拆文库/斗破/世界观.md": WORLD
    });
    const root = await fs.resolve(CWD);
    await parseAllBooks(fs, CWD, root, MB);
    const sidecar = await readSidecar(fs, CWD, root, "斗破", MB);
    const roundtrip = JSON.parse(JSON.stringify(sidecar)) as BookSidecar;
    expect(roundtrip.book).toBe("斗破");
    expect(typeof roundtrip.parsedAt).toBe("string");
    expect(roundtrip.entities.length).toBeGreaterThan(0);
    expect(roundtrip.relations.length).toBeGreaterThan(0);
    expect(roundtrip.timeline.length).toBeGreaterThan(0);
    expect(roundtrip.foreshadows.length).toBeGreaterThan(0);
    expect(roundtrip.scenes.length).toBeGreaterThan(0);
    for (const entity of roundtrip.entities) {
      expect(entity.evidence.length).toBeGreaterThan(0);
      expect(entity.evidence[0]?.line).toBeGreaterThan(0);
      expect(typeof entity.evidenceText).toBe("string");
    }
  });

  it("parse 幂等:同内容二次 parse 自动跳过,force 才重写", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/斗破/剧情与伏笔.md": PLOT
    });
    const root = await fs.resolve(CWD);
    const firstRun = await parseAllBooks(fs, CWD, root, MB);
    expect(firstRun.books[0]).toMatchObject({ changed: true, skipped: false });
    const first = await readSidecar(fs, CWD, root, "斗破", MB);
    expect(first).toBeDefined();

    // auto:文件集合与 bytes+version 全等 → skipped,sidecar 一个字节都不动(含 parsedAt)。
    const secondRun = await parseAllBooks(fs, CWD, root, MB);
    expect(secondRun.books[0]).toMatchObject({ changed: false, skipped: true, failureCount: 0 });
    expect(await readSidecar(fs, CWD, root, "斗破", MB)).toEqual(first);

    // force:无条件重解析,除 parsedAt 外内容一致。
    const forcedRun = await parseAllBooks(fs, CWD, root, MB, { mode: "force" });
    expect(forcedRun.books[0]).toMatchObject({ changed: true, skipped: false });
    const forced = await readSidecar(fs, CWD, root, "斗破", MB);
    expect({ ...forced, parsedAt: "" }).toEqual({ ...first, parsedAt: "" });

    // 单书 parse 只回报一本书。
    const single = await parseAllBooks(fs, CWD, root, MB, { book: "斗破" });
    expect(single.books).toHaveLength(1);
    expect(single.books[0]).toMatchObject({ book: "斗破", changed: false, skipped: true });
  });

  it("损坏的 sidecar 降级为空并允许重建", async () => {
    const { fs, written } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/.oh-story/analysis/斗破.json": "NOT-JSON{{{"
    });
    const root = await fs.resolve(CWD);
    expect(await readSidecar(fs, CWD, root, "斗破", MB)).toBeUndefined();
    const query = await queryAnalysis(fs, CWD, root, "斗破", "all", "", MB);
    expect(query.hits).toEqual([]);
    // 彻底损坏不属于 schema 过期,不进 staleBooks。
    expect(query.staleBooks).toEqual([]);
    // 重建覆盖损坏文件。
    await parseAllBooks(fs, CWD, root, MB);
    expect(written.get("/books/demo/.oh-story/analysis/斗破.json")).toContain("萧炎");
    expect((await readSidecar(fs, CWD, root, "斗破", MB))?.entities.length).toBeGreaterThan(0);
  });

  it("book 省略时查全部书,结果带 book 字段", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/凡人/世界观.md": WORLD
    });
    const root = await fs.resolve(CWD);
    await parseAllBooks(fs, CWD, root, MB);
    expect(await listAnalysisBooks(fs, CWD, root)).toEqual(["凡人", "斗破"]);
    expect(await listSidecarBooks(fs, CWD, root)).toEqual(["凡人", "斗破"]);
    const { hits } = await queryAnalysis(fs, CWD, root, undefined, "all", "纳兰", MB);
    expect(hits.map((hit) => hit.book).sort()).toEqual(["凡人", "斗破"]);
    expect(hits.find((hit) => hit.book === "斗破")?.kind).toBe("relation");
    expect(hits.find((hit) => hit.book === "凡人")?.kind).toBe("entity");
  });

  it("querySidecar 支持纯函数单测", () => {
    const sidecar = parseBookTree("斗破", docs());
    expect(querySidecar(sidecar, "scene", "乌坦")).toHaveLength(1);
    expect(querySidecar(sidecar, "foreshadow", "戒指")).toHaveLength(2);
    expect(querySidecar(sidecar, "timeline", "退婚")).toHaveLength(1);
    expect(querySidecar(sidecar, "all", "不存在的名字")).toEqual([]);
  });

  it("writeSidecar 直接落盘可读回", async () => {
    const { fs } = memoryFs({ "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS });
    const root = await fs.resolve(CWD);
    const sidecar = parseBookTree("斗破", [asInput("拆文库/斗破/角色档案与关系.md", CHARACTERS)]);
    const path = await writeSidecar(fs, CWD, root, sidecar);
    expect(path).toBe(".oh-story/analysis/斗破.json");
    expect(await readSidecar(fs, CWD, root, "斗破", MB)).toMatchObject({ book: "斗破", schemaVersion: 1 });
  });
});

describe("批次 A:数据可信度", () => {
  it("A1 单文件读取失败记入 failures,其余照常解析", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/斗破/剧情与伏笔.md": PLOT,
      "/books/demo/拆文库/斗破/世界观.md": WORLD
    });
    const root = await fs.resolve(CWD);
    stubReadBytes(fs, (entry, original) => {
      if (entry.displayPath.endsWith("/世界观.md")) throw new Error("模拟磁盘故障");
      return original(entry);
    });

    const result = await parseAllBooks(fs, CWD, root, MB);
    expect(result.books[0]).toMatchObject({ book: "斗破", changed: true, skipped: false, failureCount: 1 });

    const sidecar = await readSidecar(fs, CWD, root, "斗破", MB);
    expect(sidecar?.failures).toEqual([{ path: "拆文库/斗破/世界观.md", reason: "read-error", message: "模拟磁盘故障" }]);
    // 失败文件不进 sourceFiles,其余两个文件照常解析。
    expect(sidecar?.sourceFiles.map((file) => file.path)).toEqual([
      "拆文库/斗破/剧情与伏笔.md",
      "拆文库/斗破/角色档案与关系.md"
    ]);
    expect(sidecar?.entities.map((entity) => entity.name)).toEqual(["萧炎", "药尘"]);
    expect(sidecar?.relations).toHaveLength(2);
    expect(sidecar?.timeline).toHaveLength(2);
  });

  it("A1 失败原因按状态码归因:too-large 与 not-utf8", async () => {
    // stat.size 超过 maxBytes → 413 → too-large。
    const big = memoryFs({ "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS });
    const bigRoot = await big.fs.resolve(CWD);
    const bigResult = await parseAllBooks(big.fs, CWD, bigRoot, 16);
    const bigSidecar = await readSidecar(big.fs, CWD, bigRoot, "斗破", MB);
    expect(bigResult.books[0]?.failureCount).toBe(1);
    expect(bigSidecar?.failures?.[0]).toMatchObject({ path: "拆文库/斗破/角色档案与关系.md", reason: "too-large" });

    // 解码失败的字节 → 415 → not-utf8(只污染源 md,sidecar 读取保持正常)。
    const binary = memoryFs({ "/books/demo/拆文库/斗破/角色档案与关系.md": "占位" });
    stubReadBytes(binary.fs, (entry, original) => {
      if (entry.displayPath.endsWith("/角色档案与关系.md")) return Promise.resolve(new Uint8Array([0xff, 0xfe, 0xfd]));
      return original(entry);
    });
    const binaryRoot = await binary.fs.resolve(CWD);
    await parseAllBooks(binary.fs, CWD, binaryRoot, MB);
    const binarySidecar = await readSidecar(binary.fs, CWD, binaryRoot, "斗破", MB);
    expect(binarySidecar?.failures?.[0]).toMatchObject({ path: "拆文库/斗破/角色档案与关系.md", reason: "not-utf8" });
  });

  it("A2 version 变更使该书 changed,他书 skipped", async () => {
    const versions: Record<string, string> = {};
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/凡人/世界观.md": WORLD
    }, versions);
    const root = await fs.resolve(CWD);
    await parseAllBooks(fs, CWD, root, MB);

    // 只改 version 不改内容:斗破 changed,凡人 skipped。
    versions["/books/demo/拆文库/斗破/角色档案与关系.md"] = "v2";
    const second = await parseAllBooks(fs, CWD, root, MB);
    expect(second.books.find((book) => book.book === "斗破")).toMatchObject({ changed: true, skipped: false });
    expect(second.books.find((book) => book.book === "凡人")).toMatchObject({ changed: false, skipped: true });
  });

  it("A2 failures 非空的书强制视为 changed(失败重试语义)", async () => {
    const { fs } = memoryFs({ "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS });
    const root = await fs.resolve(CWD);
    // 只让源 md 持续读取失败,sidecar 读取正常——隔离出「failures 强制 changed」这条规则。
    stubReadBytes(fs, (entry, original) => {
      if (entry.displayPath.endsWith("/角色档案与关系.md")) throw new Error("持续故障");
      return original(entry);
    });

    const first = await parseAllBooks(fs, CWD, root, MB);
    expect(first.books[0]).toMatchObject({ changed: true, skipped: false, failureCount: 1 });
    // 即便文件集合相对上次 sidecar 一致,只要本次扫描有失败就必须重试,不许 skip。
    const second = await parseAllBooks(fs, CWD, root, MB);
    expect(second.books[0]).toMatchObject({ changed: true, skipped: false, failureCount: 1 });
  });

  it("A2 orphans:sidecar 在而书目录消失,只报告不删除", async () => {
    const { fs } = memoryFs({ "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS });
    const root = await fs.resolve(CWD);
    // 凡人只有 sidecar,没有「拆文库/凡人/」目录。
    await writeSidecar(fs, CWD, root, parseBookTree("凡人", []));

    const result = await parseAllBooks(fs, CWD, root, MB);
    expect(result.orphans).toEqual(["凡人"]);
    expect(result.books.map((book) => book.book)).toEqual(["斗破"]);
    // 只报告不删除:sidecar 仍在盘上。
    expect(await listSidecarBooks(fs, CWD, root)).toEqual(["凡人", "斗破"]);
    expect(await readSidecar(fs, CWD, root, "凡人", MB)).toBeDefined();
  });

  it("A2 单书 parse 校验 book 参数:未知书 404,非法名 400", async () => {
    const { fs } = memoryFs({ "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS });
    const root = await fs.resolve(CWD);
    await expect(parseAllBooks(fs, CWD, root, MB, { book: "凡人" })).rejects.toThrow("拆文库下没有这本书");
    await expect(parseAllBooks(fs, CWD, root, MB, { book: "../逃逸" })).rejects.toThrow("book 参数非法");
  });

  it("A3 schemaVersion 不匹配视为损坏:readSidecar undefined 且 staleBooks 收录", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS
    });
    const root = await fs.resolve(CWD);
    await parseAllBooks(fs, CWD, root, MB);
    const sidecar = await readSidecar(fs, CWD, root, "斗破", MB);
    expect(sidecar).toBeDefined();
    const sidecarTarget = await fs.resolve("/books/demo/.oh-story/analysis/斗破.json");

    // 模拟未来版本(schemaVersion 2):查询跳过并报告 stale。
    await fs.writeText(sidecarTarget, `${JSON.stringify({ ...sidecar, schemaVersion: 2 }, null, 2)}\n`);
    expect(await readSidecar(fs, CWD, root, "斗破", MB)).toBeUndefined();
    const stale = await queryAnalysis(fs, CWD, root, undefined, "all", "", MB);
    expect(stale.hits).toEqual([]);
    expect(stale.staleBooks).toEqual(["斗破"]);

    // legacy(缺 schemaVersion,即版本 0)同样算 schema 过期。
    const legacy = JSON.parse(JSON.stringify(sidecar)) as Record<string, unknown>;
    delete legacy.schemaVersion;
    await fs.writeText(sidecarTarget, `${JSON.stringify(legacy, null, 2)}\n`);
    expect(await readSidecar(fs, CWD, root, "斗破", MB)).toBeUndefined();
    expect((await queryAnalysis(fs, CWD, root, "斗破", "all", "", MB)).staleBooks).toEqual(["斗破"]);

    // auto parse 把过期书 drop-and-rebuild 回当前版本。
    const rebuilt = await parseAllBooks(fs, CWD, root, MB);
    expect(rebuilt.books[0]).toMatchObject({ changed: true, skipped: false });
    expect(await readSidecar(fs, CWD, root, "斗破", MB)).toMatchObject({ book: "斗破", schemaVersion: 1 });
    expect((await queryAnalysis(fs, CWD, root, undefined, "all", "", MB)).staleBooks).toEqual([]);
  });
});

describe("批次 B:查询与展示", () => {
  it("B1 分页:hits 为截断窗口,total 为分页前总数", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/斗破/剧情与伏笔.md": PLOT,
      "/books/demo/拆文库/斗破/世界观.md": WORLD
    });
    const root = await fs.resolve(CWD);
    await parseAllBooks(fs, CWD, root, MB);

    // 斗破 all = 5 实体 + 2 关系 + 2 时间线 + 3 伏笔 + 1 场景 = 13 条。
    const full = await queryAnalysis(fs, CWD, root, "斗破", "all", "", MB);
    expect(full.total).toBe(13);
    expect(full.hits).toHaveLength(13);

    const page = await queryAnalysis(fs, CWD, root, "斗破", "all", "", MB, 5, 3);
    expect(page.total).toBe(13);
    expect(page.hits).toHaveLength(5);
    expect(page.hits).toEqual(full.hits.slice(3, 8));

    // offset 越过总数:空窗口,total 照实返回。
    const tail = await queryAnalysis(fs, CWD, root, "斗破", "all", "", MB, 5, 20);
    expect(tail.hits).toEqual([]);
    expect(tail.total).toBe(13);

    // limit 上限 clamp 到 1000(对齐 search.ts MAX_LIMIT 口径)。
    expect(parseQueryPaging("5000", null)).toEqual({ limit: 1000, offset: 0 });
  });

  it("B1 分页:非法值 400,缺省/空串回落默认", () => {
    expect(parseQueryPaging(null, null)).toEqual({ limit: 200, offset: 0 });
    expect(parseQueryPaging("", "")).toEqual({ limit: 200, offset: 0 });
    expect(() => parseQueryPaging("0", null)).toThrow("limit 必须是正整数");
    expect(() => parseQueryPaging("abc", null)).toThrow("limit 必须是正整数");
    expect(() => parseQueryPaging("1.5", null)).toThrow("limit 必须是正整数");
    expect(() => parseQueryPaging(null, "-1")).toThrow("offset 必须是非负整数");
    expect(() => parseQueryPaging(null, "xyz")).toThrow("offset 必须是非负整数");
  });

  it("B1 分页:queryAnalysis 服务层对非法值同样拒绝", async () => {
    const { fs } = memoryFs({ "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS });
    const root = await fs.resolve(CWD);
    await expect(queryAnalysis(fs, CWD, root, undefined, "all", "", MB, 0)).rejects.toThrow("limit 必须是正整数");
    await expect(queryAnalysis(fs, CWD, root, undefined, "all", "", MB, 200, -3)).rejects.toThrow("offset 必须是非负整数");
    await expect(queryAnalysis(fs, CWD, root, undefined, "all", "", MB, Number.NaN)).rejects.toThrow("limit 必须是正整数");
  });

  it("B2 拼音双通道:xy/xiaoyan 命中萧炎,via 标注正确", () => {
    const sidecar = parseBookTree("斗破", docs());

    // 首字母通道:xy → 萧炎(xiaoyan→xy);药尘(yc)/云岚宗(ylz)/纳兰嫣然(nlyr)/加玛圣城(jmsc)不蹭中。
    const xy = querySidecar(sidecar, "entity", "xy");
    expect(xy.map((hit) => (hit.record as AnalysisEntity).name)).toEqual(["萧炎"]);
    expect(xy.every((hit) => hit.via === "pinyin")).toBe(true);

    // 全拼通道:xiaoyan → pinyinize(萧炎)="xiaoyan" 子串命中。
    const full = querySidecar(sidecar, "entity", "xiaoyan");
    expect(full.map((hit) => (hit.record as AnalysisEntity).name)).toEqual(["萧炎"]);
    expect(full.every((hit) => hit.via === "pinyin")).toBe(true);

    // 文本通道优先:中文查询命中为 text。
    expect(querySidecar(sidecar, "entity", "萧炎").map((hit) => hit.via)).toEqual(["text"]);
    // 别名拼音:yd → 炎帝(萧炎的别名)。
    expect(querySidecar(sidecar, "entity", "yd").map((hit) => (hit.record as AnalysisEntity).name)).toEqual(["萧炎"]);
    // 混合中文 query 不走拼音通道:"萧 x" 文本不命中 → 0 命中。
    expect(querySidecar(sidecar, "entity", "萧 x")).toEqual([]);
    // 空 query=全量返回,恒标 text。
    expect(querySidecar(sidecar, "entity", "").every((hit) => hit.via === "text")).toBe(true);

    // 其他 kind 抽查:relation「师徒」首字母 st。
    const st = querySidecar(sidecar, "relation", "st");
    expect(st).toHaveLength(1);
    expect(st[0]?.via).toBe("pinyin");
    expect((st[0]?.record as { readonly kind?: string }).kind).toBe("师徒");
  });

  it("B3 时间线:章序升序在前,同序数保持文档序,无序数殿后", () => {
    const text = [
      "# 剧情与时间线",
      "",
      "## 时间线",
      "",
      "- 第十二章：云岚宗大战",
      "- 第三章：退婚之辱",
      "- 萧炎三岁练气（时间：幼年）",
      "- 第二章：集市风波",
      "- 第十二章：决战落幕",
      "- 决战爆发（时间：第四章）",
      "- 第5幕：收网"
    ].join("\n");
    const timeline = extractTimeline([asInput("拆文库/斗破/剧情与时间线.md", text)]);
    expect(timeline.map((item) => item.label)).toEqual([
      "第二章：集市风波", // 2(中文数字)
      "第三章：退婚之辱", // 3
      "决战爆发", // 4(序数来自 at「第四章」,label 已剥离括号注记)
      "第5幕：收网", // 5(阿拉伯数字)
      "第十二章：云岚宗大战", // 12(同序数保持文档相对顺序)
      "第十二章：决战落幕", // 12
      "萧炎三岁练气" // 无序数(幼年无自然序)殿后
    ]);
  });
});

describe("批次 C:实体合并质量", () => {
  it("C1 跨文档别名互指归并:药尘/药老 合一,mergedFrom 记录被并入方", () => {
    const docA = ["# 角色档案", "", "## 药尘", "", "别名：药老"].join("\n");
    const docB = ["# 人物志", "", "## 药老", "", "别名：药尘"].join("\n");
    const sidecar = parseBookTree("斗破", [
      asInput("拆文库/斗破/角色档案.md", docA),
      asInput("拆文库/斗破/人物志.md", docB)
    ]);

    // 互指(双向都满足字面条件)保留先出现的「药尘」;「药老」实体被并入移除。
    expect(sidecar.entities).toHaveLength(1);
    const merged = sidecar.entities[0];
    expect(merged?.name).toBe("药尘");
    expect(merged?.mergedFrom).toEqual(["药老"]);
    // Y 的 aliases 吸收被并入方 name 与其别名,去重后两者互列。
    expect(merged?.aliases).toEqual(["药老", "药尘"]);
    // evidence 双节累加,正名证据在前。
    expect(merged?.evidence.map((item) => item.path)).toEqual([
      "拆文库/斗破/角色档案.md",
      "拆文库/斗破/人物志.md"
    ]);
    // 归并后仅一实体,无疑似对字段。
    expect(sidecar.suspicions).toBeUndefined();
  });

  it("C2 未互指的别名不触发误归并,同 type 名长门槛外的实体不进疑似清单", () => {
    // 「萧炎」的别名「炎帝」没有同名实体 → 不归并(既有 5 实体结构保持)。
    const sidecar = parseBookTree("斗破", docs());
    expect(sidecar.entities.map((entity) => entity.name)).toEqual(["萧炎", "药尘", "云岚宗", "纳兰嫣然", "加玛圣城"]);
    expect(sidecar.entities.every((entity) => entity.mergedFrom === undefined)).toBe(true);
    // 「萧炎」名长 2,低于 ≥3 门槛,不产生疑似对。
    expect(sidecar.suspicions).toBeUndefined();
  });

  it("C2 suspicions 生成但只提示不合并:同 type 编辑距离 ≤1 的近名对", () => {
    // 「云岚宗/云岚宋」同 faction、名长 3、距离 1 → 疑似对;「萧炎」长 2 不参与。
    const doc = ["# 势力设定", "", "## 势力", "", "## 云岚宗", "", "## 云岚宋", "", "## 萧炎"].join("\n");
    const sidecar = parseBookTree("斗破", [asInput("拆文库/斗破/势力.md", doc)]);
    // 不自动合并:三个实体都保留。
    expect(sidecar.entities.map((entity) => entity.name)).toEqual(["云岚宗", "云岚宋", "萧炎"]);
    expect(sidecar.suspicions).toEqual([{
      a: "云岚宗",
      b: "云岚宋",
      type: "faction",
      evidence: [
        { path: "拆文库/斗破/势力.md", line: 5 },
        { path: "拆文库/斗破/势力.md", line: 7 }
      ]
    }]);
  });

  it("C1 环路防护:别名环形互指收敛为单实体,不死循环不重复并入", () => {
    // 甲→乙→丙→甲 的别名环,链式收敛到末端单实体;测试完成本身证明无死循环。
    const doc = [
      "# 角色档案", "", "## 甲", "", "别名：乙", "",
      "## 乙", "", "别名：丙", "",
      "## 丙", "", "别名：甲"
    ].join("\n");
    const sidecar = parseBookTree("斗破", [asInput("拆文库/斗破/环.md", doc)]);
    expect(sidecar.entities).toHaveLength(1);
    const ring = sidecar.entities[0];
    expect(ring?.aliases).toEqual(["甲", "乙", "丙"]);
    // 链式吸收:每个节点的证据都保留。
    expect(ring?.evidence).toHaveLength(3);
  });

  it("C2 suspicions 随 parse/export 自然携带且通过 schema 校验读回", async () => {
    const { fs } = memoryFs({ "/books/demo/拆文库/斗破/势力.md": ["# 势力设定", "", "## 势力", "", "## 云岚宗", "", "## 云岚宋"].join("\n") });
    const root = await fs.resolve(CWD);
    await parseAllBooks(fs, CWD, root, MB);
    const sidecar = await readSidecar(fs, CWD, root, "斗破", MB);
    expect(sidecar?.suspicions).toHaveLength(1);
    expect(sidecar?.suspicions?.[0]).toMatchObject({ a: "云岚宗", b: "云岚宋", type: "faction" });
    // schemaVersion 未升,写回仍为 1(字段可选、旧消费方零扰动)。
    expect(sidecar).toMatchObject({ schemaVersion: 1 });
  });
});

describe("纵深:覆盖率/重解析 diff/报告导出", () => {
  it("D1 覆盖率:有明确 scope 的空节进入 empty,分组容器与无分节文档不计", () => {
    // 「## 地理」有 scope 但区间内无记录证据 → empty;「## 势力」是分组容器(GROUP_TITLES)不统计;
    // 「## 云岚宗」节内证据命中 → extracted。
    const doc = ["# 世界观", "", "## 地理", "", "这片大陆广阔无垠。", "", "## 势力", "", "## 云岚宗", "", "- **纳兰嫣然**：少宗主"].join("\n");
    const sidecar = parseBookTree("斗破", [asInput("拆文库/斗破/世界观.md", doc)]);
    expect(sidecar.coverage).toEqual({
      sections: 2,
      extracted: 1,
      empty: [{ path: "拆文库/斗破/世界观.md", line: 3, title: "地理" }]
    });
    // 无二级分节的文档没有指标意义,不落 coverage 字段。
    const plain = parseBookTree("斗破", [asInput("拆文库/斗破/随笔.md", "# 随笔\n\n散文一段。")]);
    expect(plain.coverage).toBeUndefined();
  });

  it("D2 重解析 diff:改 fixture 后 auto 重算产出 lastDiff,skipped 保持旧 diff", async () => {
    const { fs } = memoryFs({
      "/books/demo/拆文库/斗破/角色档案与关系.md": CHARACTERS,
      "/books/demo/拆文库/斗破/剧情与伏笔.md": PLOT
    });
    const root = await fs.resolve(CWD);
    const first = await parseAllBooks(fs, CWD, root, MB);
    // 首次解析缺省 lastDiff。
    expect(first.books[0]?.lastDiff).toBeUndefined();
    expect((await readSidecar(fs, CWD, root, "斗破", MB))?.lastDiff).toBeUndefined();

    // 改 fixture:新增实体、删一条关系、伏笔状态翻转;writeText 推进版本 → auto 判 changed 重算。
    const characters2 = [
      "# 角色档案与关系", "", "## 角色档案", "", "## 小医仙", "", "## 萧炎", "",
      "别名：炎帝、萧三少", "", "- **药尘**：师父，灵魂体", "",
      "## 关系", "", "- 萧炎 与 纳兰嫣然 是 退婚对手"
    ].join("\n");
    const plot2 = PLOT.replace("- 戒指里的老爷爷（埋设）", "- 戒指里的老爷爷（已回收）");
    await fs.writeText(await fs.resolve("/books/demo/拆文库/斗破/角色档案与关系.md"), characters2);
    await fs.writeText(await fs.resolve("/books/demo/拆文库/斗破/剧情与伏笔.md"), plot2);

    const second = await parseAllBooks(fs, CWD, root, MB);
    expect(second.books[0]).toMatchObject({
      changed: true,
      skipped: false,
      lastDiff: {
        addedEntities: ["小医仙"],
        removedEntities: [],
        foreshadowStatusChanges: [{ title: "戒指里的老爷爷", from: "planted", to: "resolved" }],
        addedRelations: 0,
        removedRelations: 1
      }
    });
    // 落盘 sidecar 同步携带 diff。
    expect((await readSidecar(fs, CWD, root, "斗破", MB))?.lastDiff).toEqual(second.books[0]?.lastDiff);

    // 未再改动 → skipped:sidecar 不动,摘要如实带上次落盘 diff。
    const third = await parseAllBooks(fs, CWD, root, MB);
    expect(third.books[0]).toMatchObject({ changed: false, skipped: true, lastDiff: second.books[0]?.lastDiff });
    expect(third.books[0]?.coverage).toBeDefined();
  });

  it("D3 报告渲染:四节结构与关键行、证据锚点", () => {
    const report = renderBookReport(parseBookTree("斗破", docs()));
    expect(report).toContain("# 《斗破》拆书报告");
    expect(report).toContain("## 人物卡");
    expect(report).toContain("- **萧炎**（character）别名：炎帝、萧三少 — 拆文库/斗破/角色档案与关系.md:5");
    expect(report).toContain("- **加玛圣城**（location） — 拆文库/斗破/世界观.md:11");
    expect(report).toContain("## 关系表");
    expect(report).toContain("| 萧炎 | 药尘 | 师徒 | 拆文库/斗破/角色档案与关系.md:13 |");
    expect(report).toContain("## 时间线");
    expect(report).toContain("- 萧炎三岁练气（幼年） — 拆文库/斗破/剧情与伏笔.md:5");
    expect(report).toContain("- 纳兰嫣然上门退婚 — 拆文库/斗破/剧情与伏笔.md:6");
    expect(report).toContain("## 伏笔清单");
    expect(report).toContain("- 戒指里的老爷爷（planted） — 拆文库/斗破/剧情与伏笔.md:10");
    expect(report).toContain("- 神秘戒指（open） — 拆文库/斗破/剧情与伏笔.md:13");
    expect(report).toContain("备注：");
    // 尾部恰好单个换行(结构稳定,便于下游按标题解析)。
    expect(report.endsWith("\n")).toBe(true);
    expect(report.endsWith("\n\n")).toBe(false);
  });

  it("D3 报告渲染:空书四节占位", () => {
    const report = renderBookReport(parseBookTree("空书", []));
    expect(report).toContain("## 人物卡\n\n（无记录）");
    expect(report).toContain("## 关系表\n\n（无记录）");
    expect(report).toContain("## 时间线\n\n（无记录）");
    expect(report).toContain("## 伏笔清单\n\n（无记录）");
  });
});
