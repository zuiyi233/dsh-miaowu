import type { IncomingMessage, ServerResponse } from "node:http";
import type { Context } from "@deepseek-ai/cordis";
import type { FileSystem, FsDirEntry, FsInfo, FsTarget, FsVersion, FsWriteIntent, FsWriteOutcome } from "@deepseek-ai/dsh-fs";
import { FsError } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import { handleConsistencyRequest } from "../src/services/consistency-route.js";
import type { ConsistencyFinding, ConsistencyReport, ConsistencySnoozeResult } from "../src/services/consistency-contract.js";

const CWD = "E:\\work\\demo";
const SESSION_ID = "session-1";
const SNOOZE_PATH = ".oh-story/consistency-snooze.json";

type MemoryFs = Pick<FileSystem, "resolve" | "contains" | "stat" | "listDir" | "readBytes" | "writeText">;

interface Harness {
  readonly fs: MemoryFs;
  readonly store: Map<string, { content: string; version: string }>;
  readonly writes: string[];
  readonly intents: FsWriteIntent[];
  readonly policies: unknown[];
  read(path: string): string | undefined;
}

function targetOf(displayPath: string): FsTarget {
  return { targetKey: displayPath as FsTarget["targetKey"], displayPath };
}

function versionOf(raw: string): FsVersion {
  return raw as unknown as FsVersion;
}

function keyOf(path: string, cwd?: string): string {
  const absolute = path.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(path) ? path : `${cwd ?? CWD}/${path}`;
  return absolute.replace(/\/{2,}/gu, "/").replace(/\/+$/u, "");
}

function setup(
  seed: Readonly<Record<string, string>> = {},
  options: { readonly writeError?: unknown } = {}
): Harness {
  const store = new Map<string, { content: string; version: string }>();
  const writes: string[] = [];
  const intents: FsWriteIntent[] = [];
  const policies: unknown[] = [];
  let clock = 0;
  const nextVersion = (): string => {
    clock += 1;
    return `v${String(clock)}`;
  };
  for (const [path, content] of Object.entries(seed)) {
    store.set(keyOf(path), { content, version: nextVersion() });
  }

  const infoOf = (path: string): FsInfo | undefined => {
    const file = store.get(path);
    if (file !== undefined) {
      return { version: versionOf(file.version), type: "file", size: Buffer.byteLength(file.content) };
    }
    const prefix = `${path}/`;
    for (const key of store.keys()) {
      if (key.startsWith(prefix)) return { version: versionOf("dir"), type: "directory" };
    }
    return undefined;
  };

  const fs = {
    resolve: async (path: string, options?: { readonly cwd?: string }): Promise<FsTarget> =>
      targetOf(keyOf(path, options?.cwd)),
    contains: (parent: FsTarget, child: FsTarget): boolean =>
      child.displayPath === parent.displayPath || child.displayPath.startsWith(`${parent.displayPath}/`),
    stat: async (entry: FsTarget): Promise<FsInfo | undefined> => infoOf(entry.displayPath),
    readBytes: async (entry: FsTarget): Promise<Uint8Array> => {
      const file = store.get(entry.displayPath);
      if (file === undefined) throw new Error("FS_NOT_FOUND");
      return new TextEncoder().encode(file.content);
    },
    listDir: async (entry: FsTarget): Promise<FsDirEntry[]> => {
      const prefix = `${entry.displayPath}/`;
      const directories = new Set<string>();
      const files = new Set<string>();
      for (const key of store.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash < 0) files.add(rest);
        else directories.add(rest.slice(0, slash));
      }
      return [
        ...[...directories].map((name) => ({ name, type: "directory" as const, target: targetOf(`${prefix}${name}`) })),
        ...[...files].map((name) => ({ name, type: "file" as const, target: targetOf(`${prefix}${name}`) }))
      ];
    },
    writeText: async (
      entry: FsTarget,
      content: string,
      expected?: FsWriteIntent
    ): Promise<FsWriteOutcome> => {
      if (expected !== undefined) intents.push(expected);
      if (options.writeError !== undefined) throw options.writeError;
      const current = store.get(entry.displayPath);
      if (expected?.kind === "replaceIfVersion"
        && (current === undefined || current.version !== String(expected.version))) {
        throw new FsError("stale write", "FS_STALE_VERSION");
      }
      if (expected?.kind === "createIfAbsent" && current !== undefined) {
        throw new FsError("already exists", "FS_NOT_OBSERVED");
      }
      const outcome: FsWriteOutcome = {
        operation: current === undefined ? "create" : "update",
        version: versionOf(nextVersion()),
        before: current?.content ?? null,
        after: content
      };
      store.set(entry.displayPath, { content, version: String(outcome.version) });
      writes.push(entry.displayPath);
      return outcome;
    }
  } as unknown as MemoryFs;

  return {
    fs,
    store,
    writes,
    intents,
    policies,
    read: (path: string): string | undefined => store.get(keyOf(path))?.content
  };
}

function fakeContext(harness: Harness): Context {
  const agent = {
    session: { header: { cwd: CWD } },
    ctx: {
      get: (key: string): unknown => {
        if (key === "fs") return harness.fs;
        if (key === "sandboxPolicy") {
          return {
            resolve: (request: unknown): unknown => {
              harness.policies.push(request);
              return undefined;
            }
          };
        }
        return undefined;
      }
    }
  };
  return {
    typert: { lookups: { get: () => ({ resolve: async (): Promise<unknown> => agent }) } },
    get: (): unknown => undefined,
    logger: () => ({ error: () => undefined, warn: () => undefined })
  } as unknown as Context;
}

interface RouteResult {
  readonly status: number | undefined;
  readonly body: unknown;
  readonly handled: boolean;
}

function makeRequest(method: string, url: string, body: unknown): IncomingMessage {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    }
  } as unknown as IncomingMessage;
}

async function callRoute(
  harness: Harness,
  method: string,
  path: string,
  body?: unknown
): Promise<RouteResult> {
  const captured: { status?: number; body?: unknown } = {};
  const separator = path.includes("?") ? "&" : "?";
  const request = makeRequest(method, `${path}${separator}sessionId=${SESSION_ID}`, body);
  const response = {
    writeHead: (status: number): void => { captured.status = status; },
    end: (raw?: string): void => {
      captured.body = raw === undefined || raw === "" ? undefined : JSON.parse(raw) as unknown;
    }
  } as unknown as ServerResponse;
  const handled = await handleConsistencyRequest(
    fakeContext(harness),
    request,
    response,
    { maxBytes: 2 * 1024 * 1024 }
  );
  return { status: captured.status, body: captured.body, handled };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function workspaceSeed(): Record<string, string> {
  return {
    [`${CWD}/设定/角色/江晨.md`]: "# 江晨\n",
    [`${CWD}/设定/地点/医院.md`]: "# 医院\n",
    [`${CWD}/追踪/_tracking-state.json`]: JSON.stringify({
      book_title: "路由书",
      schema_version: 4,
      state_revision: 1,
      last_committed_chapter: 2,
      characters: { 江晨: { location: "文工团" } },
      timeline: { E001: { id: "E001", objective_fact: "江晨在仓库发现带血玉佩", reveal_chapter: 1 } }
    }, null, 2),
    [`${CWD}/正文/第1章 起.md`]: "第1章 起\n\n江晨来到文工团。",
    [`${CWD}/正文/第2章 医院.md`]: "第2章 医院\n\n江晨来到医院。"
  };
}

describe("GET /oh-story/consistency", () => {
  it("返回只读报告、章节列表与 P1/P2 计数，零写入", async () => {
    const harness = setup(workspaceSeed());
    const result = await callRoute(harness, "GET", "/oh-story/consistency");
    expect(result.handled).toBe(true);
    expect(result.status).toBe(200);
    const report = result.body as ConsistencyReport;
    expect(report.readOnly).toBe(true);
    expect(report.book.title).toBe("路由书");
    expect(report.chapters).toHaveLength(2);
    expect(report.chapter?.path).toBe("正文/第2章 医院.md");
    expect(report.counts.snoozed).toBe(0);
    expect(harness.writes).toHaveLength(0);
  });

  it("chapter 参数命中指定章；不存在的章返回 404", async () => {
    const harness = setup(workspaceSeed());
    const chapter = encodeURIComponent("第1章 起.md");
    const result = await callRoute(harness, "GET", `/oh-story/consistency?chapter=${chapter}`);
    expect(result.status).toBe(200);
    expect((result.body as ConsistencyReport).chapter?.path).toBe("正文/第1章 起.md");

    const missing = await callRoute(harness, "GET", `/oh-story/consistency?chapter=${encodeURIComponent("第9章.md")}`);
    expect(missing.status).toBe(404);
    expect(harness.writes).toHaveLength(0);
  });

  it("未知路由/方法交回后续扩展", async () => {
    const harness = setup(workspaceSeed());
    expect((await callRoute(harness, "GET", "/oh-story/consistency/unknown")).handled).toBe(false);
    expect((await callRoute(harness, "GET", "/oh-story/consistency/snooze")).handled).toBe(false);
  });
});

describe("POST /oh-story/consistency/snooze", () => {
  it("confirm 非布尔 true、fingerprint 缺失或 chapterPath 缺失时 400 且不写", async () => {
    const harness = setup(workspaceSeed());
    const noConfirm = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      fingerprint: "f",
      chapterPath: "正文/第1章 起.md"
    });
    expect(noConfirm.status).toBe(400);
    const stringConfirm = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: "true",
      fingerprint: "f",
      chapterPath: "正文/第1章 起.md"
    });
    expect(stringConfirm.status).toBe(400);
    const noFingerprint = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      chapterPath: "正文/第1章 起.md"
    });
    expect(noFingerprint.status).toBe(400);
    const noChapter = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: "f"
    });
    expect(noChapter.status).toBe(400);
    expect(harness.writes).toHaveLength(0);
  });

  it("确认后写入 .oh-story/consistency-snooze.json，重复 fingerprint 幂等，GET 过滤", async () => {
    const harness = setup(workspaceSeed());
    const report = (await callRoute(harness, "GET", "/oh-story/consistency?chapter="
      + encodeURIComponent("第2章 医院.md"))).body as ConsistencyReport;
    const finding = report.findings.find((item: ConsistencyFinding) => item.rule === "location-conflict");
    expect(finding).toBeDefined();
    const before = harness.writes.length;

    const first = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: finding?.id,
      chapterPath: "正文/第2章 医院.md"
    });
    expect(first.status).toBe(200);
    expect(asRecord(first.body).added).toBe(true);
    expect(harness.writes).toHaveLength(before + 1);
    expect(harness.writes[0]).toContain(".oh-story/consistency-snooze.json");
    expect(harness.read(".oh-story/consistency-snooze.json")).toContain("\"schemaVersion\": 1");

    const second = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: finding?.id,
      chapterPath: "正文/第2章 医院.md"
    });
    expect(second.status).toBe(200);
    expect(asRecord(second.body).added).toBe(false);
    expect(harness.writes).toHaveLength(before + 1);

    const after = (await callRoute(harness, "GET", "/oh-story/consistency?chapter="
      + encodeURIComponent("第2章 医院.md"))).body as ConsistencyReport;
    expect(after.findings.some((item) => item.rule === "location-conflict")).toBe(false);
    expect(after.counts.snoozed).toBeGreaterThanOrEqual(1);
    expect(harness.writes).toHaveLength(before + 1);
  });

  it("untilChapter 必须是整数；越界路径由服务层拒绝", async () => {
    const harness = setup(workspaceSeed());
    const badUntil = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: "f",
      chapterPath: "正文/第1章 起.md",
      untilChapter: 1.5
    });
    expect(badUntil.status).toBe(400);

    const traversal = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: "f",
      chapterPath: "../outside.md"
    });
    expect(traversal.status).toBe(400);
    expect(harness.writes).toHaveLength(0);
  });

  it("写入错误只返回固定文案，不泄漏工作区绝对路径", async () => {
    const harness = setup(workspaceSeed(), {
      writeError: new Error(`EACCES: permission denied, open '${CWD}\\${SNOOZE_PATH.replace("/", "\\")}'`)
    });
    const result = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: "f",
      chapterPath: "正文/第1章 起.md"
    });
    expect(result.status).toBe(500);
    expect(asRecord(result.body).error).toBe("写入忽略记录失败。");
    expect(JSON.stringify(result.body)).not.toContain(CWD);
    expect(harness.writes).toHaveLength(0);
  });

  it("已有忽略记录时用读取版本做 CAS 并传 sandbox policy；版本冲突返回 409 固定文案", async () => {
    const stored = JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date(0).toISOString(),
      items: []
    });
    const harness = setup({
      ...workspaceSeed(),
      [`${CWD}/${SNOOZE_PATH}`]: stored
    }, { writeError: new FsError("stale write", "FS_STALE_VERSION") });
    const version = harness.store.get(`${CWD}/${SNOOZE_PATH}`)?.version;
    expect(version).toBeDefined();

    const result = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: "f",
      chapterPath: "正文/第1章 起.md"
    });
    expect(result.status).toBe(409);
    expect(asRecord(result.body).error).toBe("忽略记录已被其他操作修改，请重试。");
    expect(harness.intents).toEqual([{ kind: "replaceIfVersion", version }]);
    expect(harness.policies).toEqual([{ session: { header: { cwd: CWD } } }]);
    expect(harness.writes).toHaveLength(0);
  });
});

describe("snooze result shape", () => {
  it("返回路径与总数", async () => {
    const harness = setup(workspaceSeed());
    const result = await callRoute(harness, "POST", "/oh-story/consistency/snooze", {
      confirm: true,
      fingerprint: "manual-fingerprint",
      chapterPath: "正文/第1章 起.md"
    });
    expect(result.status).toBe(200);
    const payload = result.body as ConsistencySnoozeResult;
    expect(payload.path).toBe(".oh-story/consistency-snooze.json");
    expect(payload.total).toBe(1);
  });
});
