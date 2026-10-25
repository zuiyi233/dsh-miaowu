import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkspaceRealm } from "../src/workspace-route.js";
import {
  FLEET_CACHE_TTL_MS,
  FLEET_REFRESH_INTERVAL_MS,
  FLEET_ROOTS_ENV,
  type FleetOverview,
} from "../src/services/fleet-contract.js";
import {
  buildFleetOverview,
  clearFleetCache,
  type FleetBuildOptions,
  type WorkspaceRegistryLike,
} from "../src/services/fleet.js";
import {
  nodeFleetFileSystem,
  scanFleetWorkspace,
  type FleetFileSystem,
  type FleetWorkspaceRoot,
} from "../src/services/fleet-scanner.js";

const NOW = Date.UTC(2026, 9, 25, 12, 0, 0);
const DAY_MS = 86_400_000;
const REALM = { cwd: join(tmpdir(), "fleet-realm") } as unknown as WorkspaceRealm;
const directories: string[] = [];

async function makeRoot(prefix = "fleet-"): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  clearFleetCache();
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

function contextWithRaw(workspaceRegistry?: unknown): Context {
  return {
    ...(workspaceRegistry === undefined ? {} : { workspaceRegistry }),
    logger: () => ({ warn: () => undefined, error: () => undefined }),
  } as unknown as Context;
}

function registryOf(entries: readonly { id: string; path: string; title: string }[]): WorkspaceRegistryLike {
  return { list: () => entries };
}

type BuildOptions = Omit<FleetBuildOptions, "registry" | "env"> & {
  readonly env?: FleetBuildOptions["env"];
};

async function build(registry: WorkspaceRegistryLike | null, options: BuildOptions = {}): Promise<FleetOverview> {
  const { env = {}, ...rest } = options;
  return buildFleetOverview(contextWithRaw(registry ?? undefined), REALM, { ...rest, registry, env });
}

async function writeAt(root: string, relativePath: string, content: string): Promise<void> {
  const absolute = join(root, ...relativePath.split("/"));
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

async function writeJsonAt(root: string, relativePath: string, value: unknown): Promise<void> {
  await writeAt(root, relativePath, JSON.stringify(value));
}

function rootOf(path: string, title: string = basename(path)): FleetWorkspaceRoot {
  return { id: title, title, rootLabel: title, path };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Same local-time stamp that `formatBackupTimestamp` writes into backup names. */
function backupStamp(date: Date): string {
  return `${String(date.getFullYear())}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** JSON escapes Windows separators, so check both the raw and encoded path. */
function expectNoPath(overview: unknown, path: string): void {
  const serialized = JSON.stringify(overview);
  expect(serialized).not.toContain(path);
  expect(serialized).not.toContain(JSON.stringify(path).slice(1, -1));
}

function shelfEntry(id: string, deleted = false): Record<string, unknown> {
  return {
    id,
    name: id,
    kind: "novel",
    path: "正文",
    title: id,
    updatedAt: 1,
    ...(deleted ? { deletedAt: 2, deleteAfter: 9999999999999 } : {}),
  };
}

describe("buildFleetOverview", () => {
  it("枚举注册表工作区并汇总临时目录中的已知元数据", async () => {
    const root = await makeRoot();
    await writeJsonAt(root, ".oh-story/shelf.json", {
      schemaVersion: 1,
      entries: [shelfEntry("甲", false), shelfEntry("乙", true)],
    });
    await writeJsonAt(root, ".oh-story/tasks/runs.json", [
      { id: "r1", kind: "write", status: "paused" },
      { id: "r2", kind: "write", status: "running" },
      { id: "r3", kind: "write", status: "awaiting_user" },
    ]);
    await writeJsonAt(root, ".oh-story/tasks/candidates.json", [
      { id: "c1", kind: "file", title: "一", payload: {}, status: "proposed" },
      { id: "c2", kind: "file", title: "二", payload: {}, status: "proposed" },
      { id: "c3", kind: "file", title: "三", payload: {}, status: "applied" },
    ]);
    const recent = new Date(NOW - 3 * DAY_MS - 60_000);
    await writeAt(root, `.oh-story/backup/bundle-${backupStamp(recent)}-workspace.json`, "{}");
    await writeJsonAt(root, ".oh-story/index/meta.json", { "正文/第1章.md": "hash" });
    await writeAt(root, "正文/第1章.md", "第一章");
    await writeAt(root, "正文/第2章.md", "第二章");
    await writeAt(root, "正文/笔记.txt", "不是章节");
    await writeAt(root, "书名甲/正文/第1章.md", "甲");
    await writeAt(root, "书名乙/大纲/大纲.md", "乙");
    await writeAt(root, "书名乙/设定/设定.md", "乙");
    await writeJsonAt(root, "追踪/_tracking-state.json", { last_committed_chapter: 2, state_revision: 1 });

    const overview = await build(registryOf([{ id: "ws-1", path: root, title: "演示书库" }]), { now: NOW });
    expect(overview.supported).toBe(true);
    expect(overview.stale).toBe(false);
    expect(overview.generatedAt).toBe(new Date(NOW).toISOString());
    expect(overview.nextRefreshAt).toBe(NOW + FLEET_REFRESH_INTERVAL_MS);
    expect(overview.workspaces).toHaveLength(1);
    const summary = overview.workspaces[0];
    expect(summary).toBeDefined();
    if (summary === undefined) return;
    expect(summary.id).toBe("ws-1");
    expect(summary.title).toBe("演示书库");
    expect(summary.rootLabel).toBe("演示书库");
    expect(summary.status).toBe("ok");
    expect(summary.books).toBe(1);
    expect(summary.chapters).toBe(3);
    expect(summary.backupCount).toBe(1);
    expect(summary.lastBackupAt).toBe(recent.getTime());
    expect(summary.backupAgeDays).toBe(3);
    expect(summary.activeRuns).toBe(2);
    expect(summary.pausedRuns).toBe(1);
    expect(summary.pendingCandidates).toBe(2);
    expect(summary.searchIndex).toBe(true);
    expect(summary.tracking).toBe(true);
    expect(summary.issues.map((issue) => issue.id)).toEqual(["run-paused", "candidate-pending"]);
    expect(overview.totals).toEqual({
      workspaces: 1,
      books: 1,
      chapters: 3,
      pausedRuns: 1,
      pendingCandidates: 2,
      issues: 2,
    });
    expectNoPath(overview, root);
  });

  it("缺少元数据时仍返回工作区，缺失书架时按目录发现回退作品数", async () => {
    const root = await makeRoot();
    await writeAt(root, "正文/第1章.md", "第一章");
    await writeAt(root, "书名甲/正文/第1章.md", "甲");

    const overview = await build(registryOf([{ id: "w1", path: root, title: "未索引" }]), { now: NOW });
    const summary = overview.workspaces[0];
    expect(summary).toBeDefined();
    if (summary === undefined) return;
    expect(summary.status).toBe("ok");
    expect(summary.books).toBe(2);
    expect(summary.chapters).toBe(2);
    expect(summary.backupCount).toBe(0);
    expect(summary.lastBackupAt).toBeNull();
    expect(summary.backupAgeDays).toBeNull();
    expect(summary.searchIndex).toBe(false);
    expect(summary.tracking).toBe(false);
    expect(summary.skipped).toEqual([]);
    expect(summary.issues.map((issue) => issue.id)).toEqual([
      "backup-missing",
      "search-index-missing",
      "tracking-missing",
    ]);
  });

  it("损坏的元数据进入 skipped、标为部分可读并给出风险", async () => {
    const root = await makeRoot();
    await writeAt(root, ".oh-story/shelf.json", "{ not json");
    await writeJsonAt(root, ".oh-story/tasks/runs.json", { runs: [] });
    await writeAt(root, ".oh-story/tasks/candidates.json", "[[[");
    await writeJsonAt(root, ".oh-story/index/meta.json", []);
    await writeJsonAt(root, "追踪/_tracking-state.json", { last_committed_chapter: "第二章" });

    const overview = await build(registryOf([{ id: "w1", path: root, title: "损坏" }]), { now: NOW });
    const summary = overview.workspaces[0];
    expect(summary).toBeDefined();
    if (summary === undefined) return;
    expect(summary.status).toBe("partial");
    expect(summary.books).toBe(0);
    expect(summary.chapters).toBe(0);
    expect(summary.tracking).toBe(false);
    expect(summary.issues.map((issue) => issue.id)).toEqual([
      "shelf-invalid",
      "tasks-invalid",
      "candidates-invalid",
      "tracking-invalid",
    ]);
    expect(summary.skipped).toContain(".oh-story/shelf.json");
    expect(summary.skipped).toContain(".oh-story/tasks/runs.json");
    expect(summary.skipped).toContain(".oh-story/tasks/candidates.json");
    expect(summary.skipped).toContain(".oh-story/index/meta.json");
    expect(summary.skipped).toContain("追踪/_tracking-state.json");
  });

  it("不可读的元数据进入 skipped 并汇总为一条 metadata-unreadable", async () => {
    const root = await makeRoot();
    await mkdir(join(root, ".oh-story", "shelf.json"), { recursive: true });
    await mkdir(join(root, ".oh-story", "index", "meta.json"), { recursive: true });
    await writeAt(root, "正文/第1章.md", "第一章");

    const overview = await build(registryOf([{ id: "w1", path: root, title: "不可读" }]), { now: NOW });
    const summary = overview.workspaces[0];
    expect(summary).toBeDefined();
    if (summary === undefined) return;
    expect(summary.status).toBe("partial");
    expect(summary.books).toBe(0);
    expect(summary.chapters).toBe(1);
    expect(summary.skipped).toEqual([".oh-story/shelf.json", ".oh-story/index/meta.json"]);
    expect(summary.issues.map((issue) => issue.id)).toEqual([
      "metadata-unreadable",
      "backup-missing",
      "search-index-missing",
      "tracking-missing",
    ]);
  });

  it("拒绝 realpath 逃逸到注册根之外的元数据", async () => {
    const root = await makeRoot();
    const outside = await makeRoot("fleet-outside-");
    await writeJsonAt(root, ".oh-story/shelf.json", { schemaVersion: 1, entries: [shelfEntry("甲")] });
    const escapingFs: FleetFileSystem = {
      ...nodeFleetFileSystem,
      realpath: async (path) => path.endsWith("shelf.json")
        ? join(outside, "shelf.json")
        : nodeFleetFileSystem.realpath(path),
    };

    const summary = await scanFleetWorkspace(rootOf(root, "逃逸"), { fileSystem: escapingFs, now: NOW });
    expect(summary.status).toBe("partial");
    expect(summary.books).toBe(0);
    expect(summary.skipped).toContain(".oh-story/shelf.json");
    expect(summary.issues.map((issue) => issue.id)).toContain("metadata-unreadable");
    expectNoPath(summary, outside);
  });
});

describe("fleet root resolution", () => {
  it("没有注册表时使用 OH_STORY_FLEET_ROOTS 回退", async () => {
    const root = await makeRoot();
    const overview = await build(null, { now: NOW, env: { [FLEET_ROOTS_ENV]: root } });
    expect(overview.supported).toBe(true);
    expect(overview.reason).toContain(FLEET_ROOTS_ENV);
    expect(overview.workspaces).toHaveLength(1);
    const summary = overview.workspaces[0];
    expect(summary?.id).toBe("env-1");
    expect(summary?.title).toBe(basename(root));
    expect(summary?.rootLabel).toBe(basename(root));
    expectNoPath(overview, root);
  });

  it("既没有注册表也没有环境变量时返回 supported:false 而不是 500", async () => {
    const overview = await build(null, { now: NOW });
    expect(overview.supported).toBe(false);
    expect(overview.reason).toContain(FLEET_ROOTS_ENV);
    expect(overview.workspaces).toEqual([]);
    expect(overview.totals).toEqual({
      workspaces: 0,
      books: 0,
      chapters: 0,
      pausedRuns: 0,
      pendingCandidates: 0,
      issues: 0,
    });
    expect(overview.nextRefreshAt).toBeNull();
  });

  it("环境变量里没有绝对路径时明确说明", async () => {
    const overview = await build(null, { now: NOW, env: { [FLEET_ROOTS_ENV]: "relative/path" } });
    expect(overview.supported).toBe(false);
    expect(overview.reason).toContain("绝对路径");
  });

  it("注册表读取失败时回退环境变量，且错误文本不泄漏路径", async () => {
    const root = await makeRoot();
    const broken: WorkspaceRegistryLike = {
      list: () => { throw new Error(`registry unavailable at ${root}`); },
    };
    const fallback = await build(broken, { now: NOW, env: { [FLEET_ROOTS_ENV]: root } });
    expect(fallback.supported).toBe(true);
    expect(fallback.reason).toContain(FLEET_ROOTS_ENV);
    expect(fallback.workspaces).toHaveLength(1);

    clearFleetCache();
    const unsupported = await build(broken, { now: NOW });
    expect(unsupported.supported).toBe(false);
    expect(unsupported.reason).toContain(FLEET_ROOTS_ENV);
    expectNoPath(unsupported, root);
  });

  it("通过 context.workspaceRegistry 结构探测，不导入宿主包", async () => {
    const root = await makeRoot();
    const overview = await buildFleetOverview(
      contextWithRaw({ list: () => [{ id: "probe", path: root, title: "结构探测" }] }),
      REALM,
      { env: {}, now: NOW }
    );
    expect(overview.supported).toBe(true);
    expect(overview.workspaces[0]?.title).toBe("结构探测");

    clearFleetCache();
    const invalid = await buildFleetOverview(contextWithRaw({}), REALM, { env: {}, now: NOW });
    expect(invalid.supported).toBe(false);
  });

  it("未注入服务时通过 Context.get 读取宿主注册表", async () => {
    const root = await makeRoot();
    const get = (name: string): unknown =>
      name === "workspaceRegistry"
        ? { list: () => [{ id: "ctx-get", path: root, title: "宿主读取" }] }
        : undefined;
    const context = {
      get,
      logger: () => ({ warn: () => undefined, error: () => undefined }),
    } as unknown as Context;

    const overview = await buildFleetOverview(context, REALM, { env: {}, now: NOW });
    expect(overview.supported).toBe(true);
    expect(overview.reason).toBeUndefined();
    expect(overview.workspaces[0]?.id).toBe("ctx-get");
    expect(overview.workspaces[0]?.title).toBe("宿主读取");
    expectNoPath(overview, root);
  });

  it("未 inject 的 workspaceRegistry 属性读取抛错时视为宿主未提供，而不是读取失败", async () => {
    const context = {
      get: (): unknown => undefined,
      get workspaceRegistry(): unknown {
        throw new Error("cannot get property workspaceRegistry without inject");
      },
      logger: () => ({ warn: () => undefined, error: () => undefined }),
    } as unknown as Context;

    const overview = await buildFleetOverview(context, REALM, { env: {}, now: NOW });
    expect(overview.supported).toBe(false);
    expect(overview.reason).toContain(FLEET_ROOTS_ENV);
    expect(overview.reason).not.toContain("读取失败");
  });

  it("最多扫描 100 个工作区，其余标记为 limit", async () => {
    const base = await makeRoot("fleet-limit-");
    const roots: string[] = [];
    for (let index = 0; index < 101; index += 1) {
      const directory = join(base, `w${String(index)}`);
      await mkdir(directory);
      roots.push(directory);
    }
    const overview = await build(null, {
      now: NOW,
      env: { [FLEET_ROOTS_ENV]: roots.join(delimiter) },
    });
    expect(overview.supported).toBe(true);
    expect(overview.workspaces).toHaveLength(100);
    expect(overview.totals.workspaces).toBe(100);
    expect(overview.skipped).toHaveLength(1);
    expect(overview.skipped[0]?.reason).toBe("limit");
    expect(overview.skipped[0]?.title).toBe("w100");
  });

  it("标题或 id 是绝对路径时退回 basename，响应不含绝对路径", async () => {
    const root = await makeRoot();
    const overview = await build(registryOf([{ id: root, path: root, title: root }]), { now: NOW });
    const summary = overview.workspaces[0];
    expect(summary?.title).toBe(basename(root));
    expect(summary?.rootLabel).toBe(basename(root));
    expect(summary?.id).toBe("workspace-1");
    expectNoPath(overview, root);
  });
});

describe("fleet scan limits", () => {
  it("单个工作区超时进入 skipped，其他工作区照常返回", async () => {
    const slow = await makeRoot("fleet-slow-");
    const fast = await makeRoot("fleet-fast-");
    await writeJsonAt(fast, ".oh-story/shelf.json", { schemaVersion: 1, entries: [shelfEntry("甲")] });
    const hanging = new Promise<string>(() => undefined);
    const fileSystem: FleetFileSystem = {
      ...nodeFleetFileSystem,
      realpath: (path) => path.includes("fleet-slow-")
        ? hanging
        : nodeFleetFileSystem.realpath(path),
    };
    const overview = await build(
      registryOf([
        { id: "slow", path: slow, title: "慢" },
        { id: "fast", path: fast, title: "快" },
      ]),
      { now: NOW, fileSystem, perWorkspaceTimeoutMs: 300 }
    );
    expect(overview.workspaces).toHaveLength(1);
    expect(overview.workspaces[0]?.id).toBe("fast");
    expect(overview.skipped).toEqual([{ id: "slow", title: "慢", reason: "timeout" }]);
  });

  it("统计 正文/<书名>/第N章.md，空 正文/ 与无章节书目录不增加作品数", async () => {
    const root = await makeRoot();
    await writeAt(root, "正文/书A/第1章.md", "一");
    await writeAt(root, "正文/书A/第2章.md", "二");
    await writeAt(root, "正文/书A/笔记.txt", "不是章节");
    await writeAt(root, "正文/.keep", "");
    await mkdir(join(root, "书B", "正文"), { recursive: true });
    await mkdir(join(root, "空目录"), { recursive: true });

    const summary = await scanFleetWorkspace(rootOf(root, "嵌套正文"), { now: NOW });
    expect(summary.chapters).toBe(2);
    expect(summary.books).toBe(1);
    expect(summary.issues.map((issue) => issue.id)).toContain("tracking-missing");
  });

  it("追踪探测受前 20 本预算限制时标记 tracking-unprobed 并抑制 tracking-missing", async () => {
    const root = await makeRoot();
    for (let index = 0; index < 21; index += 1) {
      await writeAt(root, `书${pad(index)}/正文/第1章.md`, "第一章");
    }
    // 第 21 本（排序最后）才有追踪；前 20 本预算内探测不到。
    await writeJsonAt(root, "书20/追踪/_tracking-state.json", {
      last_committed_chapter: 1,
      state_revision: 1,
    });

    const summary = await scanFleetWorkspace(rootOf(root, "大书库"), { now: NOW });
    expect(summary.chapters).toBe(21);
    expect(summary.books).toBe(21);
    expect(summary.tracking).toBe(false);
    expect(summary.status).toBe("partial");
    expect(summary.skipped).toContain("tracking-unprobed");
    expect(summary.issues.map((issue) => issue.id)).not.toContain("tracking-missing");
  });

  it("根目录不可读进入 skipped", async () => {
    const missing = join(await makeRoot("fleet-base-"), "does-not-exist");
    const overview = await build(registryOf([{ id: "gone", path: missing, title: "消失" }]), { now: NOW });
    expect(overview.supported).toBe(true);
    expect(overview.workspaces).toEqual([]);
    expect(overview.skipped).toEqual([{ id: "gone", title: "消失", reason: "unreadable" }]);
    expectNoPath(overview, missing);
  });
});

describe("fleet cache", () => {
  it("GET 命中 10 分钟缓存，refresh 30 秒内返回 stale 缓存", async () => {
    const root = await makeRoot();
    const registry = registryOf([{ id: "w1", path: root, title: "缓存" }]);
    await writeJsonAt(root, ".oh-story/shelf.json", { schemaVersion: 1, entries: [shelfEntry("甲")] });

    const first = await build(registry, { now: NOW });
    expect(first.stale).toBe(false);
    expect(first.workspaces[0]?.books).toBe(1);

    await writeJsonAt(root, ".oh-story/shelf.json", {
      schemaVersion: 1,
      entries: [shelfEntry("甲"), shelfEntry("乙")],
    });
    const cached = await build(registry, { now: NOW + 1_000 });
    expect(cached.stale).toBe(false);
    expect(cached.generatedAt).toBe(new Date(NOW).toISOString());
    expect(cached.workspaces[0]?.books).toBe(1);

    const throttled = await build(registry, { now: NOW + 2_000, refresh: true });
    expect(throttled.stale).toBe(true);
    expect(throttled.generatedAt).toBe(new Date(NOW).toISOString());
    expect(throttled.workspaces[0]?.books).toBe(1);
    expect(throttled.nextRefreshAt).toBe(NOW + FLEET_REFRESH_INTERVAL_MS);

    const refreshed = await build(registry, { now: NOW + FLEET_REFRESH_INTERVAL_MS + 1, refresh: true });
    expect(refreshed.stale).toBe(false);
    expect(refreshed.generatedAt).toBe(new Date(NOW + FLEET_REFRESH_INTERVAL_MS + 1).toISOString());
    expect(refreshed.workspaces[0]?.books).toBe(2);

    await writeJsonAt(root, ".oh-story/shelf.json", {
      schemaVersion: 1,
      entries: [shelfEntry("甲"), shelfEntry("乙"), shelfEntry("丙")],
    });
    const stillCached = await build(registry, { now: NOW + FLEET_REFRESH_INTERVAL_MS + 2 });
    expect(stillCached.workspaces[0]?.books).toBe(2);

    const expired = await build(registry, {
      now: NOW + FLEET_REFRESH_INTERVAL_MS + 1 + FLEET_CACHE_TTL_MS,
    });
    expect(expired.workspaces[0]?.books).toBe(3);
  });

  it("扫描预算参数进入缓存签名，不同超时配置不会复用旧结果", async () => {
    const root = await makeRoot();
    const registry = registryOf([{ id: "w1", path: root, title: "预算" }]);
    await writeJsonAt(root, ".oh-story/shelf.json", { schemaVersion: 1, entries: [shelfEntry("甲")] });

    const first = await build(registry, { now: NOW, perWorkspaceTimeoutMs: 300 });
    expect(first.workspaces[0]?.books).toBe(1);

    await writeJsonAt(root, ".oh-story/shelf.json", {
      schemaVersion: 1,
      entries: [shelfEntry("甲"), shelfEntry("乙")],
    });
    const differentBudget = await build(registry, { now: NOW + 1_000, perWorkspaceTimeoutMs: 600 });
    expect(differentBudget.workspaces[0]?.books).toBe(2);

    const sameBudgetCached = await build(registry, { now: NOW + 2_000, perWorkspaceTimeoutMs: 600 });
    expect(sameBudgetCached.workspaces[0]?.books).toBe(2);
    expect(sameBudgetCached.generatedAt).toBe(differentBudget.generatedAt);
  });
});
