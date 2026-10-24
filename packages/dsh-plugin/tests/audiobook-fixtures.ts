import { FsError, type FileSystem, type FsDirEntry, type FsInfo, type FsPathInfo, type FsTarget, type FsVersion, type FsWriteIntent, type FsWriteOutcome } from "@deepseek-ai/dsh-fs";
import type { WorkspaceRealm } from "../src/workspace-route.js";

/**
 * 有声剧测试共用的内存 FileSystem。
 *
 * 与 continuity.test.ts 的内存 fs 同形：文件以 workspace 相对坐标存储，写入逐条记录，
 * 供"只读/只写某路径"类断言使用。与 brief 原稿相比做了三处贴近真实后端的修正，
 * 否则根目录枚举恒为空、发现逻辑无法被测试：
 * 1) `contains`:空 displayPath 表示工作区根，包含一切（与 continuity 内存 fs 一致）；
 * 2) `stat`/`listDir`:根目录的路径前缀是空串而不是 "/"；
 * 3) 写入用真实 `FsError` 抛 FS_STALE_VERSION/FS_NOT_OBSERVED，让 mapFsError 能识别。
 * `processPath` 与真实 FileSystem 语义一致，返回 target 的展示路径。
 */

const CWD = "/books/demo";

/** 会话桩：`sandboxPolicy.resolve` 的入参断言用同一引用。 */
export const SESSION = { header: { cwd: CWD } };

/** 策略桩：断言 `writeText` 第五参收到同一引用。 */
export const SANDBOX_POLICY = { mode: "workspace-write", workspaceRoot: CWD };

/** 一次 `writeText` 调用的记录，策略列为第五参（沙箱策略透传断言用）。 */
export interface MemoryWrite {
  readonly path: string;
  readonly content: string;
  readonly intent: FsWriteIntent | undefined;
  readonly sandboxPolicy: unknown;
}

type MemoryFs = Pick<
  FileSystem,
  "resolve" | "contains" | "stat" | "lstat" | "listDir" | "readBytes" | "writeText" | "processPath"
>;

export interface MemoryRealmOptions {
  /**
   * 按工作区相对路径声明符号链接。内存 fs 无法真的把链接指向工作区外，这里只
   * 用于验证调用方“看到符号链接就拒绝”：`lstat` 返回 `symlink`，`stat` 视为不存在，
   * 父目录枚举里以 `other` 条目出现。
   */
  readonly symlinks?: readonly string[];
}

export interface MemoryRealm {
  readonly realm: WorkspaceRealm;
  /** 按写入顺序记录的 workspace 相对路径。 */
  readonly writes: string[];
  readonly read: (path: string) => string | undefined;
  /** `sandboxPolicy.resolve` 收到的请求（按调用顺序）。 */
  readonly policyRequests: readonly { readonly session?: unknown }[];
  /** 每次 `writeText` 的入参，含第五参沙箱策略。 */
  readonly writeCalls: readonly MemoryWrite[];
}

/** 有声剧各测试复用的两章正文语料。 */
export const CHAPTERS: Record<string, string> = {
  "正文/第0001章_开篇.md": "旁白。\n\n“你好。”他说。\n",
  "正文/第0002章_回声.md": "第二章。\n",
};

export function memoryRealm(seed: Record<string, string> = {}, options: MemoryRealmOptions = {}): MemoryRealm {
  const files = new Map<string, { content: string; version: string }>();
  const symlinks = new Set(options.symlinks ?? []);
  const writes: string[] = [];
  const writeCalls: MemoryWrite[] = [];
  const policyRequests: { session?: unknown }[] = [];
  const sandboxPolicy = {
    resolve: (request: { session?: unknown } = {}): typeof SANDBOX_POLICY => {
      policyRequests.push(request);
      return SANDBOX_POLICY;
    },
  };
  let clock = 0;
  const next = (): FsVersion => `v${String(++clock)}` as FsVersion;
  for (const [path, content] of Object.entries(seed)) files.set(path, { content, version: String(next()) });
  const info = (path: string): FsInfo | undefined => {
    const file = files.get(path);
    if (file !== undefined) return { type: "file", version: file.version as FsVersion, size: Buffer.byteLength(file.content) };
    const prefix = path === "" ? "" : `${path}/`;
    for (const key of files.keys()) if (key.startsWith(prefix)) return { type: "directory", version: "dir" as FsVersion };
    // 只有符号链接的中间目录也要能被 stat 成目录，否则树扫描根本看不到链接。
    if (path !== "" && [...symlinks].some((link) => link.startsWith(prefix))) {
      return { type: "directory", version: "dir" as FsVersion };
    }
    return undefined;
  };
  const fs = {
    resolve: async (path: string): Promise<FsTarget> => ({
      targetKey: path.replace(/^\/+/u, "") as FsTarget["targetKey"],
      displayPath: path.replace(/^\/+/u, ""),
    }),
    contains: (parent: FsTarget, child: FsTarget): boolean =>
      parent.displayPath === ""
      || child.displayPath === parent.displayPath
      || child.displayPath.startsWith(`${parent.displayPath}/`),
    stat: async (target: FsTarget): Promise<FsInfo | undefined> => info(target.displayPath),
    lstat: async (path: string): Promise<FsPathInfo | undefined> => {
      const normalized = path.replace(/^\/+/u, "");
      if (symlinks.has(normalized)) return { type: "symlink", version: "link" as FsVersion };
      const found = info(normalized);
      if (found === undefined) return undefined;
      return found.size === undefined
        ? { type: found.type, version: found.version }
        : { type: found.type, version: found.version, size: found.size };
    },
    listDir: async (target: FsTarget): Promise<FsDirEntry[]> => {
      const prefix = target.displayPath === "" ? "" : `${target.displayPath}/`;
      const dirs = new Set<string>();
      const names = new Set<string>();
      for (const key of files.keys()) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash < 0) names.add(rest);
        else dirs.add(rest.slice(0, slash));
      }
      for (const link of symlinks) {
        if (!link.startsWith(prefix)) continue;
        const rest = link.slice(prefix.length);
        if (rest === "") continue;
        const slash = rest.indexOf("/");
        if (slash >= 0) dirs.add(rest.slice(0, slash));
      }
      return [
        ...[...dirs].map((name) => ({ name, type: "directory" as const, target: { targetKey: `${prefix}${name}` as FsTarget["targetKey"], displayPath: `${prefix}${name}` } })),
        ...[...names].map((name) => ({ name, type: "file" as const, target: { targetKey: `${prefix}${name}` as FsTarget["targetKey"], displayPath: `${prefix}${name}` } })),
        ...[...symlinks]
          .filter((link) => link.startsWith(prefix) && !link.slice(prefix.length).includes("/") && !names.has(link.slice(prefix.length)))
          .map((link) => ({ name: link.slice(prefix.length), type: "other" as const, target: { targetKey: link as FsTarget["targetKey"], displayPath: link } })),
      ];
    },
    readBytes: async (target: FsTarget): Promise<Uint8Array> => {
      const file = files.get(target.displayPath);
      if (file === undefined) throw new FsError("读不到文件", "FS_NOT_FOUND");
      return new TextEncoder().encode(file.content);
    },
    writeText: async (target: FsTarget, content: string, expected?: FsWriteIntent, _signal?: AbortSignal, policy?: unknown): Promise<FsWriteOutcome> => {
      const current = files.get(target.displayPath);
      if (expected?.kind === "createIfAbsent" && current !== undefined) throw new FsError("文件已存在", "FS_NOT_OBSERVED");
      if (expected?.kind === "replaceIfVersion" && (current === undefined || current.version !== String(expected.version))) {
        throw new FsError("版本已过期", "FS_STALE_VERSION");
      }
      writeCalls.push({ path: target.displayPath, content, intent: expected, sandboxPolicy: policy });
      const version = String(next());
      files.set(target.displayPath, { content, version });
      writes.push(target.displayPath);
      return { operation: current === undefined ? "create" : "update", version: version as FsVersion, before: current?.content ?? null, after: content };
    },
    processPath: (target: FsTarget): string => target.displayPath,
  } as unknown as MemoryFs;
  return {
    realm: {
      fs: fs as FileSystem,
      cwd: CWD,
      root: { targetKey: "" as FsTarget["targetKey"], displayPath: "" },
      agent: { session: SESSION },
      sandboxPolicy,
    } as unknown as WorkspaceRealm,
    writes,
    read: (path) => files.get(path)?.content,
    policyRequests,
    writeCalls,
  };
}
