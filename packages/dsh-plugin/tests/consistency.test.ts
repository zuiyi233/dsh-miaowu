import type {
  FileSystem,
  FsDirEntry,
  FsInfo,
  FsTarget,
  FsVersion,
  FsWriteIntent,
  FsWriteOutcome
} from "@deepseek-ai/dsh-fs";
import { FsError } from "@deepseek-ai/dsh-fs";
import { beforeEach, describe, expect, it } from "vitest";
import type { WorkspaceRealm } from "../src/workspace-route.js";
import { WorkspaceHttpError } from "../src/workspace-route.js";
import { checkConsistency, snoozeConsistencyFinding } from "../src/services/consistency.js";
import { loadConsistencyIndex } from "../src/services/consistency-index.js";
import type { ConsistencyReport } from "../src/services/consistency-contract.js";

const CWD = "/books/demo";
const WS = "books/demo";

type MemoryFs = Pick<FileSystem, "resolve" | "contains" | "stat" | "listDir" | "readBytes" | "writeText">;

interface MemoryWorkspace {
  readonly realm: WorkspaceRealm;
  readonly writes: { readonly path: string; readonly content: string }[];
  readonly read: (path: string) => string | undefined;
}

function versionOf(raw: string): FsVersion {
  return raw as unknown as FsVersion;
}

function targetOf(path: string): FsTarget {
  return { targetKey: path as FsTarget["targetKey"], displayPath: path };
}

let clock = 0;

/** 内存 FileSystem：工作区相对坐标，写入逐条记录，便于断言 GET 零写入。 */
function memoryFs(
  seed: Readonly<Record<string, string>> = {},
  options: { readonly writeFailure?: unknown } = {}
): MemoryWorkspace {
  const files = new Map<string, { content: string; version: string }>();
  const writes: { readonly path: string; readonly content: string }[] = [];
  const nextVersion = (): string => {
    clock += 1;
    return `v${String(clock)}`;
  };

  const normalize = (path: string, cwd?: string): string => {
    const base = path.startsWith("/") ? [] : (cwd ?? "").replace(/^\/+/u, "").split("/").filter((part) => part !== "");
    const parts = [...base];
    for (const segment of path.split("/")) {
      if (segment === "" || segment === ".") continue;
      if (segment === "..") parts.pop();
      else parts.push(segment);
    }
    return parts.join("/");
  };
  const keyOf = (path: string): string => normalize(path, CWD);

  for (const [path, content] of Object.entries(seed)) {
    files.set(keyOf(path), { content, version: nextVersion() });
  }

  const infoOf = (path: string): FsInfo | undefined => {
    const file = files.get(path);
    if (file !== undefined) {
      return { type: "file", version: versionOf(file.version), size: Buffer.byteLength(file.content) };
    }
    const prefix = path === "" ? "" : `${path}/`;
    for (const key of files.keys()) {
      if (key.startsWith(prefix)) return { type: "directory", version: versionOf("dir") };
    }
    return undefined;
  };

  const fs: MemoryFs = {
    resolve: async (path: string, options?: { readonly cwd?: string }): Promise<FsTarget> =>
      targetOf(normalize(path, options?.cwd)),
    contains: (parent: FsTarget, child: FsTarget): boolean => {
      if (parent.displayPath === "") return true;
      const root = parent.displayPath.replace(/^\/+/u, "").replace(/\/+$/u, "");
      const candidate = child.displayPath.replace(/^\/+/u, "");
      return candidate === root || candidate.startsWith(`${root}/`);
    },
    stat: async (target: FsTarget): Promise<FsInfo | undefined> => infoOf(target.displayPath),
    listDir: async (target: FsTarget): Promise<FsDirEntry[]> => {
      const dir = target.displayPath;
      const prefix = dir === "" ? "" : `${dir}/`;
      const children = new Map<string, FsDirEntry>();
      for (const [key, file] of files) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        if (rest === "") continue;
        const slash = rest.indexOf("/");
        if (slash < 0) {
          children.set(rest, {
            name: rest,
            type: "file",
            target: targetOf(key),
            version: versionOf(file.version),
            size: Buffer.byteLength(file.content)
          });
        } else {
          const name = rest.slice(0, slash);
          if (!children.has(name)) {
            children.set(name, { name, type: "directory", target: targetOf(`${prefix}${name}`) });
          }
        }
      }
      return [...children.values()];
    },
    readBytes: async (target: FsTarget, _signal: AbortSignal | undefined, max: number): Promise<Uint8Array> => {
      const file = files.get(target.displayPath);
      if (file === undefined) throw new Error("FS_NOT_FOUND");
      const bytes = new TextEncoder().encode(file.content);
      if (bytes.byteLength > max) throw new Error("FS_TOO_LARGE");
      return bytes;
    },
    writeText: async (
      target: FsTarget,
      content: string,
      intent?: FsWriteIntent
    ): Promise<FsWriteOutcome> => {
      if (options.writeFailure !== undefined) throw options.writeFailure;
      const current = files.get(target.displayPath);
      if (intent?.kind === "replaceIfVersion"
        && (current === undefined || current.version !== String(intent.version))) {
        throw new FsError("stale write", "FS_STALE_VERSION");
      }
      if (intent?.kind === "createIfAbsent" && current !== undefined) {
        throw new FsError("already exists", "FS_NOT_OBSERVED");
      }
      const before = current?.content ?? null;
      const version = nextVersion();
      files.set(target.displayPath, { content, version });
      writes.push({ path: target.displayPath, content });
      return {
        operation: before === null ? "create" : "update",
        version: versionOf(version),
        before,
        after: content
      };
    }
  };

  const realm = {
    fs,
    cwd: CWD,
    root: targetOf(WS),
    sandboxPolicy: { resolve: () => undefined },
    agent: { session: { header: { cwd: CWD } } }
  } as unknown as WorkspaceRealm;
  return {
    realm,
    writes,
    read: (path: string): string | undefined => files.get(keyOf(path))?.content
  };
}

function tracking(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    book_title: "测试书",
    schema_version: 4,
    state_revision: 3,
    last_committed_chapter: 2,
    characters: {
      江晨: { location: "文工团" }
    },
    timeline: {
      E001: {
        id: "E001",
        objective_fact: "江晨在仓库发现带血玉佩",
        // schema 要求已揭示事件 reveal_chapter <= last_committed_chapter。
        reveal_chapter: 2
      }
    },
    ...overrides
  }, null, 2);
}

function baseFixture(): Record<string, string> {
  return {
    "设定/角色/甲.md": "# 甲\n\n## 别名\n\n- 阿甲\n",
    "设定/角色/乙.md": "# 乙\n\n## 别名\n\n- 阿甲\n",
    "设定/地点/文工团.md": "# 文工团\n",
    "设定/地点/医院.md": "# 医院\n",
    "追踪/_tracking-state.json": tracking(),
    "正文/第1章 开端.md": "第1章 开端\n\n江晨来到文工团。\n\n江晨在仓库发现带血玉佩。",
    "正文/第2章 医院.md": "第2章 医院\n\n江晨来到医院。",
    "正文/第3章 仓库.md": "第3章 仓库\n\n江晨在仓库找到一些线索。",
    "正文/第4章 别名.md": "第4章 别名\n\n阿甲推门而入。",
    "正文/第5章 消歧.md": "第5章 消歧\n\n乙看着阿甲推门而入。",
    "正文/第6章 回忆.md": "第6章 回忆\n\n她回忆起江晨来到医院的场景。"
  };
}

function reportAt(report: ConsistencyReport, rule: string): ConsistencyReport["findings"][number] | undefined {
  return report.findings.find((finding) => finding.rule === rule);
}

beforeEach(() => {
  clock = 0;
});

describe("checkConsistency 索引与默认章", () => {
  it("默认选 tracking 的 last_committed_chapter + 1，并构建只读索引", async () => {
    const state = memoryFs(baseFixture());
    const report = await checkConsistency(state.realm);
    expect(report.chapter?.path).toBe("正文/第3章 仓库.md");
    expect(report.chapter?.ordinal).toBe(3);
    expect(report.chapters).toHaveLength(6);
    expect(report.book).toMatchObject({
      title: "测试书",
      root: "",
      settingFiles: 4,
      trackingStateRevision: 3,
      trackingLastChapter: 2
    });
    // 默认章（last + 1）晚于揭示章，提前揭示规则不应命中。
    expect(reportAt(report, "premature-reveal")).toBeUndefined();
    expect(state.writes).toHaveLength(0);
  });

  it("显式 chapter 支持章节文件名，找不到时 404", async () => {
    const state = memoryFs(baseFixture());
    const report = await checkConsistency(state.realm, { chapter: "第2章 医院.md" });
    expect(report.chapter?.path).toBe("正文/第2章 医院.md");
    await expect(checkConsistency(state.realm, { chapter: "第99章.md" }))
      .rejects.toMatchObject({ status: 404 });
  });

  it("没有 tracking 时默认最新章", async () => {
    const seed = baseFixture();
    delete seed["追踪/_tracking-state.json"];
    const report = await checkConsistency(memoryFs(seed).realm);
    expect(report.chapter?.path).toBe("正文/第6章 回忆.md");
    expect(report.skipped.some((reason) => reason.includes("没有找到 追踪"))).toBe(true);
    expect(report.book.trackingLastChapter).toBeNull();
  });

  it("last_committed_chapter 的下一章不存在时回退到最新章", async () => {
    const seed = baseFixture();
    seed["追踪/_tracking-state.json"] = tracking({ last_committed_chapter: 99 });
    const report = await checkConsistency(memoryFs(seed).realm);
    expect(report.chapter?.path).toBe("正文/第6章 回忆.md");
    expect(report.book.trackingLastChapter).toBe(99);
  });
});

describe("alias-ambiguity", () => {
  it("命中歧义别名，并在同段出现全名时抑制", async () => {
    const state = memoryFs(baseFixture());
    const hit = await checkConsistency(state.realm, { chapter: "第4章 别名.md" });
    const finding = reportAt(hit, "alias-ambiguity");
    expect(finding?.level).toBe("P2");
    expect(finding?.subject).toBe("阿甲");
    expect(finding?.evidence).toContainEqual(expect.objectContaining({ path: "正文/第4章 别名.md", line: 3 }));
    expect(finding?.evidence.filter((item) => item.path.startsWith("设定/")).length).toBeGreaterThan(0);

    const suppressed = await checkConsistency(state.realm, { chapter: "第5章 消歧.md" });
    expect(reportAt(suppressed, "alias-ambiguity")).toBeUndefined();
  });

  it("别名撞另一个 canonical 名也算歧义", async () => {
    const seed = {
      "设定/角色/丙.md": "# 丙\n\n## 别名\n\n- 丁二\n",
      "设定/角色/丁二.md": "# 丁二\n",
      "正文/第1章 歧义.md": "第1章 歧义\n\n丁二推门而入。"
    };
    const report = await checkConsistency(memoryFs(seed).realm);
    const finding = reportAt(report, "alias-ambiguity");
    expect(finding?.subject).toBe("丁二");
    expect(finding?.message).toContain("丙");
    expect(finding?.message).toContain("丁二");
  });
});

describe("location-conflict", () => {
  it("追踪地点与本章明确句冲突时命中，带 tracking 行号", async () => {
    const state = memoryFs(baseFixture());
    const report = await checkConsistency(state.realm, { chapter: "第2章 医院.md" });
    const finding = reportAt(report, "location-conflict");
    expect(finding?.level).toBe("P2");
    expect(finding?.subject).toBe("江晨");
    expect(finding?.message).toContain("文工团");
    expect(finding?.message).toContain("医院");
    expect(finding?.evidence).toContainEqual(expect.objectContaining({ path: "正文/第2章 医院.md", line: 3 }));
    expect(finding?.evidence).toContainEqual(expect.objectContaining({ path: "追踪/_tracking-state.json" }));
    expect(finding?.evidence).toContainEqual(expect.objectContaining({ path: "设定/地点/医院.md" }));
  });

  it("回忆/以前等语境抑制地点冲突", async () => {
    const report = await checkConsistency(memoryFs(baseFixture()).realm, { chapter: "第6章 回忆.md" });
    expect(reportAt(report, "location-conflict")).toBeUndefined();
  });

  it("追踪地点未知时不报", async () => {
    const seed = baseFixture();
    seed["追踪/_tracking-state.json"] = tracking({ characters: { 江晨: { location: "未明确" } } });
    const report = await checkConsistency(memoryFs(seed).realm, { chapter: "第2章 医院.md" });
    expect(reportAt(report, "location-conflict")).toBeUndefined();
  });
});

describe("premature-reveal", () => {
  it("回看早于揭示章的旧章节且完整事实出现时命中 P1，并给出双侧证据", async () => {
    const report = await checkConsistency(memoryFs(baseFixture()).realm, { chapter: "第1章 开端.md" });
    const finding = reportAt(report, "premature-reveal");
    expect(finding?.level).toBe("P1");
    expect(finding?.subject).toBe("E001");
    expect(finding?.message).toContain("第 2 章");
    expect(finding?.message).toContain("第 1 章");
    expect(finding?.message).toContain("江晨在仓库发现带血玉佩");
    expect(finding?.evidence).toHaveLength(2);
    expect(finding?.evidence).toContainEqual(expect.objectContaining({ path: "正文/第1章 开端.md", line: 5 }));
    expect(finding?.evidence).toContainEqual(expect.objectContaining({ path: "追踪/_tracking-state.json" }));
  });

  it("揭示章已到或本章没有完整事实时不报", async () => {
    const seed = baseFixture();
    seed["追踪/_tracking-state.json"] = tracking({
      timeline: {
        E001: { id: "E001", objective_fact: "江晨在仓库发现带血玉佩", reveal_chapter: 1 }
      }
    });
    const reached = await checkConsistency(memoryFs(seed).realm, { chapter: "第1章 开端.md" });
    expect(reportAt(reached, "premature-reveal")).toBeUndefined();

    const changed = baseFixture();
    changed["正文/第1章 开端.md"] = "第1章 开端\n\n江晨在仓库捡到一枚玉佩。";
    const mismatch = await checkConsistency(memoryFs(changed).realm, { chapter: "第1章 开端.md" });
    expect(reportAt(mismatch, "premature-reveal")).toBeUndefined();
  });

  it("只共享场景前缀、事实未出现时不报；完整事实出现才报", async () => {
    const seed = baseFixture();
    seed["追踪/_tracking-state.json"] = tracking({
      last_committed_chapter: 3,
      timeline: {
        E001: {
          id: "E001",
          objective_fact: "江晨在文工团排练厅晕倒并失去记忆",
          reveal_chapter: 3
        }
      }
    });
    seed["正文/第1章 开端.md"] = "第1章 开端\n\n江晨在文工团排练厅里唱了一下午。";
    const sharedPrefix = await checkConsistency(memoryFs(seed).realm, { chapter: "第1章 开端.md" });
    expect(reportAt(sharedPrefix, "premature-reveal")).toBeUndefined();

    seed["正文/第1章 开端.md"] = "第1章 开端\n\n江晨在文工团排练厅晕倒并失去记忆。";
    const fullFact = await checkConsistency(memoryFs(seed).realm, { chapter: "第1章 开端.md" });
    const finding = reportAt(fullFact, "premature-reveal");
    expect(finding?.level).toBe("P1");
    expect(finding?.message).toContain("晕倒并失去记忆");
  });
});

describe("降级与只读", () => {
  it("追踪 JSON 损坏时降级并说明，不 500", async () => {
    const seed = baseFixture();
    seed["追踪/_tracking-state.json"] = "{oops";
    const report = await checkConsistency(memoryFs(seed).realm);
    expect(report.skipped.some((reason) => reason.includes("不是合法 JSON"))).toBe(true);
    expect(report.book.trackingLastChapter).toBeNull();
    expect(reportAt(report, "premature-reveal")).toBeUndefined();
  });

  it("没有设定/追踪/章节时返回空报告 + skipped", async () => {
    const state = memoryFs();
    const report = await checkConsistency(state.realm);
    expect(report.chapter).toBeNull();
    expect(report.chapters).toEqual([]);
    expect(report.findings).toEqual([]);
    expect(report.skipped.some((reason) => reason.includes("设定"))).toBe(true);
    expect(report.skipped.some((reason) => reason.includes("追踪"))).toBe(true);
    expect(report.skipped.some((reason) => reason.includes("章节"))).toBe(true);
    expect(state.writes).toHaveLength(0);
  });

  it("设定/追踪/章节读取失败时逐项记录，仍返回报告", async () => {
    const state = memoryFs(baseFixture());
    const report = await checkConsistency(state.realm, { maxBytes: 20 });
    expect(report.findings).toEqual([]);
    expect(report.skipped.some((reason) => reason.includes("设定文件已跳过"))).toBe(true);
    expect(report.skipped.some((reason) => reason.includes("追踪文件无法读取"))).toBe(true);
    expect(report.skipped.some((reason) => reason.includes("章节无法读取"))).toBe(true);
    expect(state.writes).toHaveLength(0);
  });

  it("多书歧义显式 409，.active-book 指定后可用", async () => {
    const seed = {
      "书A/设定/角色/甲.md": "# 甲\n",
      "书A/正文/第1章 起.md": "第1章 起\n\n甲登场。",
      "书B/设定/角色/乙.md": "# 乙\n",
      "书B/正文/第1章 起.md": "第1章 起\n\n乙登场。"
    };
    await expect(checkConsistency(memoryFs(seed).realm))
      .rejects.toMatchObject({ status: 409 });
    const state = memoryFs({ ...seed, ".active-book": "书A" });
    const report = await checkConsistency(state.realm);
    expect(report.book.root).toBe("书A");
    expect(report.chapter?.path).toBe("书A/正文/第1章 起.md");
  });

  it("书名/正文 布局缺自己的追踪时不回退工作区根的另一本书", async () => {
    const seed = {
      ".active-book": "书A",
      "书A/设定/角色/甲.md": "# 甲\n",
      "书A/正文/第1章 起.md": "第1章 起\n\n江晨来到医院。",
      // 工作区根的追踪属于书B：不能被书A 当成权威。
      "追踪/_tracking-state.json": tracking({
        book_title: "书B",
        last_committed_chapter: 5,
        state_revision: 9,
        characters: { 江晨: { location: "文工团" } },
        timeline: {
          E900: {
            id: "E900",
            objective_fact: "江晨在仓库发现带血玉佩",
            reveal_chapter: 4
          }
        }
      })
    };
    const report = await checkConsistency(memoryFs(seed).realm, { chapter: "第1章 起.md" });
    expect(report.book.root).toBe("书A");
    expect(report.book.title).toBe("书A");
    expect(report.book.trackingLastChapter).toBeNull();
    expect(report.book.trackingStateRevision).toBeNull();
    expect(report.skipped.some((reason) => reason.includes("书A/追踪/_tracking-state.json"))).toBe(true);
    expect(report.findings).toEqual([]);
    expect(JSON.stringify(report)).not.toContain("书B");
    expect(JSON.stringify(report)).not.toContain("E900");
  });

  it("空的工作区根 正文/ 不会与真实书目录并列成 409", async () => {
    const seed = {
      "正文/.keep": "",
      "书A/设定/角色/甲.md": "# 甲\n",
      "书A/正文/第1章 起.md": "第1章 起\n\n甲登场。"
    };
    const report = await checkConsistency(memoryFs(seed).realm);
    expect(report.book.root).toBe("书A");
    expect(report.chapter?.path).toBe("书A/正文/第1章 起.md");

    const emptyOnly = await checkConsistency(memoryFs({ "正文/.keep": "" }).realm);
    expect(emptyOnly.chapter).toBeNull();
    expect(emptyOnly.chapters).toEqual([]);
  });

  it("正文/<书名>/第N章.md 布局用 root='' + 根级设定/追踪即可检查", async () => {
    const seed = {
      "设定/角色/江晨.md": "# 江晨\n",
      "设定/地点/医院.md": "# 医院\n",
      "追踪/_tracking-state.json": tracking(),
      "正文/.keep": "",
      "正文/书A/第1章 起.md": "第1章 起\n\n江晨来到医院。",
      "正文/书A/第2章 续.md": "第2章 续\n\n江晨回到文工团。"
    };
    const report = await checkConsistency(memoryFs(seed).realm, { chapter: "正文/书A/第2章 续.md" });
    expect(report.book.root).toBe("");
    expect(report.chapter?.path).toBe("正文/书A/第2章 续.md");
    expect(report.chapters.map((chapter) => chapter.path)).toEqual([
      "正文/书A/第1章 起.md",
      "正文/书A/第2章 续.md"
    ]);
  });

  it("损坏的 .active-book 显式 409", async () => {
    const state = memoryFs({ ".active-book": "../outside" });
    await expect(checkConsistency(state.realm)).rejects.toBeInstanceOf(WorkspaceHttpError);
  });
});

describe("snooze", () => {
  it("幂等写入并过滤 GET 结果，重复 fingerprint 不再写盘", async () => {
    const state = memoryFs(baseFixture());
    const before = await checkConsistency(state.realm, { chapter: "第2章 医院.md" });
    const finding = reportAt(before, "location-conflict");
    expect(finding).toBeDefined();

    const first = await snoozeConsistencyFinding(state.realm, {
      fingerprint: finding?.id ?? "",
      chapterPath: "正文/第2章 医院.md"
    });
    expect(first).toMatchObject({ added: true, total: 1, path: ".oh-story/consistency-snooze.json" });
    expect(state.writes).toHaveLength(1);
    const stored = JSON.parse(state.writes[0]?.content ?? "{}") as Record<string, unknown>;
    expect(stored["schemaVersion"]).toBe(1);
    expect(Array.isArray(stored["items"])).toBe(true);

    const second = await snoozeConsistencyFinding(state.realm, {
      fingerprint: finding?.id ?? "",
      chapterPath: "正文/第2章 医院.md"
    });
    expect(second).toMatchObject({ added: false, total: 1 });
    expect(state.writes).toHaveLength(1);

    const after = await checkConsistency(state.realm, { chapter: "第2章 医院.md" });
    expect(after.findings.some((item) => item.rule === "location-conflict")).toBe(false);
    expect(after.counts.snoozed).toBeGreaterThanOrEqual(1);
    expect(state.writes).toHaveLength(1);
  });

  it("untilMs 过期后不再过滤；损坏的忽略文件拒绝覆盖", async () => {
    const state = memoryFs(baseFixture());
    const report = await checkConsistency(state.realm, { chapter: "第4章 别名.md" });
    const finding = reportAt(report, "alias-ambiguity");
    await snoozeConsistencyFinding(state.realm, {
      fingerprint: finding?.id ?? "",
      chapterPath: "正文/第4章 别名.md",
      untilMs: Date.now() - 1_000
    });
    const after = await checkConsistency(state.realm, { chapter: "第4章 别名.md" });
    expect(after.counts.snoozed).toBe(0);
    expect(reportAt(after, "alias-ambiguity")).toBeDefined();

    const corrupt = memoryFs({
      ...baseFixture(),
      ".oh-story/consistency-snooze.json": "{not json"
    });
    await expect(snoozeConsistencyFinding(corrupt.realm, {
      fingerprint: "x",
      chapterPath: "正文/第2章 医院.md"
    })).rejects.toMatchObject({ status: 409 });
    expect(corrupt.writes).toHaveLength(0);
  });

  it("untilChapter 覆盖本章时才过滤，超过后重新显示", async () => {
    const earlier = memoryFs(baseFixture());
    const earlierReport = await checkConsistency(earlier.realm, { chapter: "第4章 别名.md" });
    const earlierFinding = reportAt(earlierReport, "alias-ambiguity");
    await snoozeConsistencyFinding(earlier.realm, {
      fingerprint: earlierFinding?.id ?? "",
      chapterPath: "正文/第4章 别名.md",
      untilChapter: 3
    });
    const expired = await checkConsistency(earlier.realm, { chapter: "第4章 别名.md" });
    expect(expired.counts.snoozed).toBe(0);
    expect(reportAt(expired, "alias-ambiguity")).toBeDefined();

    const later = memoryFs(baseFixture());
    const laterReport = await checkConsistency(later.realm, { chapter: "第4章 别名.md" });
    const laterFinding = reportAt(laterReport, "alias-ambiguity");
    await snoozeConsistencyFinding(later.realm, {
      fingerprint: laterFinding?.id ?? "",
      chapterPath: "正文/第4章 别名.md",
      untilChapter: 5
    });
    const covered = await checkConsistency(later.realm, { chapter: "第4章 别名.md" });
    expect(covered.counts.snoozed).toBe(1);
    expect(reportAt(covered, "alias-ambiguity")).toBeUndefined();
  });

  it("拒绝工作区外 chapterPath 与空 fingerprint", async () => {
    const state = memoryFs(baseFixture());
    await expect(snoozeConsistencyFinding(state.realm, {
      fingerprint: "",
      chapterPath: "正文/第1章 开端.md"
    })).rejects.toMatchObject({ status: 400 });
    await expect(snoozeConsistencyFinding(state.realm, {
      fingerprint: "f",
      chapterPath: "../outside.md"
    })).rejects.toMatchObject({ status: 400 });
    expect(state.writes).toHaveLength(0);
  });

  it("忽略记录 JSON 损坏时 GET 降级说明且不写盘", async () => {
    const state = memoryFs({
      ...baseFixture(),
      ".oh-story/consistency-snooze.json": "{broken"
    });
    const report = await checkConsistency(state.realm, { chapter: "第2章 医院.md" });
    expect(report.skipped.some((reason) => reason.includes("不是合法 JSON"))).toBe(true);
    expect(reportAt(report, "location-conflict")).toBeDefined();
    expect(state.writes).toHaveLength(0);
  });

  it("版本冲突返回 409 固定文案，不覆盖并发修改", async () => {
    const state = memoryFs({
      ...baseFixture(),
      ".oh-story/consistency-snooze.json": JSON.stringify({
        schemaVersion: 1,
        updatedAt: new Date(0).toISOString(),
        items: []
      })
    }, { writeFailure: new FsError("stale write", "FS_STALE_VERSION") });
    await expect(snoozeConsistencyFinding(state.realm, {
      fingerprint: "f",
      chapterPath: "正文/第2章 医院.md"
    })).rejects.toMatchObject({
      status: 409,
      message: "忽略记录已被其他操作修改，请重试。"
    });
    expect(state.writes).toHaveLength(0);
  });

  it("未知写入错误只回固定文案，不把原始错误（可能含绝对路径）带进响应", async () => {
    const leak = new Error(`EACCES: permission denied, open '${CWD}/.oh-story/consistency-snooze.json'`);
    const state = memoryFs(baseFixture(), { writeFailure: leak });
    const error = await snoozeConsistencyFinding(state.realm, {
      fingerprint: "f",
      chapterPath: "正文/第2章 医院.md"
    }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(WorkspaceHttpError);
    expect(error).toMatchObject({ status: 500, message: "写入忽略记录失败。" });
    expect((error as Error).message).not.toContain(CWD);
    expect(state.writes).toHaveLength(0);
  });
});

describe("书籍发现与混排归一", () => {
  it("只有根级布局：根级 正文/第N章.md + 设定/追踪 选定工作区根", async () => {
    const seed = {
      "设定/角色/甲.md": "# 甲\n",
      "追踪/_tracking-state.json": tracking(),
      "正文/第1章 起.md": "第1章 起\n\n甲登场。",
      "正文/第2章 续.md": "第2章 续\n\n甲继续。"
    };
    const report = await checkConsistency(memoryFs(seed).realm);
    expect(report.book.root).toBe("");
    expect(report.chapters.map((chapter) => chapter.path)).toEqual([
      "正文/第1章 起.md",
      "正文/第2章 续.md"
    ]);
  });

  it("只有嵌套布局：正文/<书名>/第N章.md（无设定/追踪）也选定工作区根", async () => {
    const report = await checkConsistency(memoryFs({
      "正文/书A/第1章 起.md": "第1章 起\n\n甲登场。"
    }).realm);
    expect(report.book.root).toBe("");
    expect(report.chapters.map((chapter) => chapter.path)).toEqual(["正文/书A/第1章 起.md"]);
  });

  it("两者并存（根级章节 + 嵌套章节）：根即书，两组章节都收录", async () => {
    const seed = {
      "设定/角色/甲.md": "# 甲\n",
      "追踪/_tracking-state.json": tracking(),
      "正文/第1章 起.md": "第1章 起\n\n甲登场。",
      "正文/书A/第2章 续.md": "第2章 续\n\n甲继续。"
    };
    const report = await checkConsistency(memoryFs(seed).realm);
    expect(report.book.root).toBe("");
    expect(report.chapters.map((chapter) => chapter.path)).toEqual([
      "正文/第1章 起.md",
      "正文/书A/第2章 续.md"
    ]);
  });

  it("混排归一：嵌套 正文/<书>/ 与同名书目录并存时选定书目录，不误报多书 409", async () => {
    const seed = {
      // 嵌套正文目录与一级书目录同名：这些章节归属书A，工作区根不再是另一本书的候选。
      "正文/书A/第1章 起.md": "第1章 起\n\n甲登场。",
      "书A/设定/角色/甲.md": "# 甲\n",
      "书A/正文/第2章 续.md": "第2章 续\n\n甲继续。",
      "书A/追踪/_tracking-state.json": tracking({ last_committed_chapter: 1 })
    };
    const state = memoryFs(seed);
    const report = await checkConsistency(state.realm, { chapter: "第2章 续.md" });
    expect(report.book.root).toBe("书A");
    expect(report.chapter?.path).toBe("书A/正文/第2章 续.md");
    expect(state.writes).toHaveLength(0);
  });

  it("根级直接章节与书目录并存时仍显式 409（散章归属不可判定，.active-book 可解）", async () => {
    const seed = {
      "正文/第1章 散章.md": "第1章 散章\n\n甲登场。",
      "正文/书A/第2章 影子.md": "第2章 影子\n\n甲继续。",
      "书A/设定/角色/甲.md": "# 甲\n",
      "书A/正文/第3章 续.md": "第3章 续\n\n甲继续。"
    };
    await expect(checkConsistency(memoryFs(seed).realm)).rejects.toMatchObject({ status: 409 });
  });
});

describe("拆书证据 v2", () => {
  /**
   * 本书同名 sidecar：书名取 root/cwd 的 basename（= "demo"），路径与
   * analysis.writeSidecar 的 `.oh-story/analysis/<书名>.json` 对齐；
   * schemaVersion 对齐 STATE_SCHEMA_VERSION（state-contract.ts = 1）。
   */
  function sidecarFile(entities: unknown[], overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      book: "demo",
      parsedAt: "2026-01-01T00:00:00.000Z",
      schemaVersion: 1,
      entities,
      relations: [],
      timeline: [],
      foreshadows: [],
      scenes: [],
      ...overrides
    }, null, 2);
  }

  it("本书 sidecar 实体别名扩展别名歧义，证据标注 source=sidecar", async () => {
    const seed = baseFixture();
    // 设定里乙不再挂「阿甲」（单 owner 不歧义）；sidecar 给 乙 补挂「阿甲」制造第二 owner。
    seed["设定/角色/乙.md"] = "# 乙\n";
    seed[".oh-story/analysis/demo.json"] = sidecarFile([
      {
        name: "乙",
        type: "character",
        aliases: ["阿甲"],
        evidence: [{ path: "拆文库/demo/人物.md", line: 5 }],
        evidenceText: ""
      }
    ]);
    const state = memoryFs(seed);
    const report = await checkConsistency(state.realm, { chapter: "第4章 别名.md" });
    const finding = reportAt(report, "alias-ambiguity");
    expect(finding?.subject).toBe("阿甲");
    expect(finding?.message).toContain("乙");
    // sidecar 别名证据指向 sidecar 文件本身（JSON 内别名无独立行号），并带 source 标注。
    expect(finding?.evidence).toContainEqual(expect.objectContaining({
      path: ".oh-story/analysis/demo.json",
      line: 1,
      source: "sidecar"
    }));
    expect(state.writes).toHaveLength(0);
  });

  it("sidecar 别名撞设定 canonical 名也算歧义，证据来自 sidecar", async () => {
    const seed = {
      "设定/角色/丁丁.md": "# 丁丁\n",
      "正文/第1章 歧义.md": "第1章 歧义\n\n丁丁推门而入。",
      ".oh-story/analysis/demo.json": sidecarFile([
        { name: "阿五", type: "character", aliases: ["丁丁"], evidence: [], evidenceText: "" }
      ])
    };
    const report = await checkConsistency(memoryFs(seed).realm, { chapter: "第1章 歧义.md" });
    const finding = reportAt(report, "alias-ambiguity");
    expect(finding?.subject).toBe("丁丁");
    expect(finding?.evidence.some((item) => item.source === "sidecar")).toBe(true);
  });

  it("sidecar 实体并入实体列表；单 owner 别名不进歧义索引（宁漏不误）", async () => {
    const seed = baseFixture();
    seed[".oh-story/analysis/demo.json"] = sidecarFile([
      { name: "独孤老祖", type: "character", aliases: ["老祖"], evidence: [], evidenceText: "" }
    ]);
    const state = memoryFs(seed);
    const index = await loadConsistencyIndex(state.realm, "");
    expect(index.entities.some((entity) => entity.name === "独孤老祖")).toBe(true);
    expect(index.aliases.some((alias) => alias.alias === "老祖")).toBe(false);
    expect(state.writes).toHaveLength(0);
  });

  it("sidecar 损坏或 schema 过期时降级说明，不阻塞既有设定规则", async () => {
    const broken = memoryFs({ ...baseFixture(), ".oh-story/analysis/demo.json": "{oops" });
    const brokenReport = await checkConsistency(broken.realm, { chapter: "第4章 别名.md" });
    expect(brokenReport.skipped.some((reason) => reason.includes("拆书 sidecar"))).toBe(true);
    expect(brokenReport.skipped.some((reason) => reason.includes("不是合法 JSON"))).toBe(true);
    expect(reportAt(brokenReport, "alias-ambiguity")).toBeDefined();

    const stale = memoryFs({
      ...baseFixture(),
      ".oh-story/analysis/demo.json": sidecarFile([], { schemaVersion: 99 })
    });
    const staleReport = await checkConsistency(stale.realm, { chapter: "第4章 别名.md" });
    expect(staleReport.skipped.some((reason) => reason.includes("schemaVersion"))).toBe(true);
    expect(reportAt(staleReport, "alias-ambiguity")).toBeDefined();
  });

  it("sidecar 缺失（未拆书）时静默，不新增 skipped 说明", async () => {
    const state = memoryFs(baseFixture());
    const report = await checkConsistency(state.realm);
    expect(report.skipped.some((reason) => reason.includes("拆书 sidecar"))).toBe(false);
    expect(state.writes).toHaveLength(0);
  });

  it("sidecar 的 location 实体不进地点冲突索引（宁漏不误）", async () => {
    const seed = {
      "设定/角色/江晨.md": "# 江晨\n",
      "设定/地点/文工团.md": "# 文工团\n",
      "追踪/_tracking-state.json": tracking(),
      "正文/第1章 起.md": "第1章 起\n\n江晨来到黑塔。",
      ".oh-story/analysis/demo.json": sidecarFile([
        { name: "黑塔", type: "location", aliases: [], evidence: [], evidenceText: "" }
      ])
    };
    const report = await checkConsistency(memoryFs(seed).realm, { chapter: "第1章 起.md" });
    // 黑塔只在实体展示层可见；若它混进地点索引，「江晨来到黑塔」会误报地点冲突。
    expect(report.findings.some((finding) => finding.rule === "location-conflict")).toBe(false);
  });

  it("sidecar relations 计数并入 book.relations", async () => {
    const without = await checkConsistency(memoryFs(baseFixture()).realm);
    expect(without.book.relations).toBe(0);
    const withSidecar = memoryFs({
      ...baseFixture(),
      ".oh-story/analysis/demo.json": sidecarFile([], {
        relations: [{ from: "甲", to: "乙", kind: "同门", evidence: [], evidenceText: "" }]
      })
    });
    const report = await checkConsistency(withSidecar.realm);
    expect(report.book.relations).toBe(1);
  });
});

describe("loadConsistencyIndex", () => {
  it("其他书的拆书 sidecar 不读取（跨书红线仍然有效）", async () => {
    const seed = baseFixture();
    seed[".oh-story/analysis/别的书.json"] = JSON.stringify({
      book: "别的书",
      entities: [{ name: "外部角色", aliases: ["阿甲"] }]
    });
    const state = memoryFs(seed);
    const index = await loadConsistencyIndex(state.realm, "");
    expect(index.title).toBe("测试书");
    expect(index.aliases.map((alias) => alias.alias)).toEqual(["阿甲"]);
    expect(index.entities.some((entity) => entity.name === "外部角色")).toBe(false);
    expect(index.tracking?.characters[0]?.location).toBe("文工团");
    expect(index.tracking?.events[0]?.factLine).toBeGreaterThan(1);
    expect(state.writes).toHaveLength(0);
  });

  it("正文/<书名> 布局允许回退工作区根的追踪", async () => {
    const state = memoryFs({
      "追踪/_tracking-state.json": tracking(),
      "正文/书A/第1章 起.md": "第1章 起\n\n江晨来到文工团。"
    });
    const index = await loadConsistencyIndex(state.realm, "正文/书A");
    expect(index.tracking?.bookTitle).toBe("测试书");
    expect(index.tracking?.path).toBe("追踪/_tracking-state.json");
  });
});


describe("state ledger rules integration", () => {
  it("appends ledger findings to the consistency report", async () => {
    const seed = baseFixture();
    seed[".oh-story/state/demo.json"] = JSON.stringify({
      schemaVersion: 1,
      book: "demo",
      entities: [{
        id: "char-jiangchen", type: "character", name: "江晨", aliases: [], status: "dead",
        lastChapter: 0, fields: {}, source: "model", updatedAt: 1,
        evidence: [{ path: "正文/第1章 开端.md", line: 3, quote: "江晨来到文工团" }]
      }],
      relations: [], rules: [], events: [],
      updatedAt: "2026-12-08T00:00:00.000Z"
    });
    const report = await checkConsistency(memoryFs(seed).realm, { chapter: "第1章 开端.md" });
    expect(report.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "character-state", level: "P1", subject: "江晨" })
    ]));
  });
});
