import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Context } from "@deepseek-ai/cordis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleFleetRequest } from "../src/services/fleet-route.js";
import { clearFleetCache } from "../src/services/fleet.js";
import { FLEET_ROOTS_ENV, type FleetOverview } from "../src/services/fleet-contract.js";

const CWD = "E:\\work\\demo";
const SESSION_ID = "session-1";
const originalRoots = process.env[FLEET_ROOTS_ENV];
const directories: string[] = [];

beforeEach(() => {
  delete process.env[FLEET_ROOTS_ENV];
  clearFleetCache();
});

afterEach(async () => {
  clearFleetCache();
  if (originalRoots === undefined) delete process.env[FLEET_ROOTS_ENV];
  else process.env[FLEET_ROOTS_ENV] = originalRoots;
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function makeRoot(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "fleet-route-"));
  directories.push(directory);
  return directory;
}

async function writeAt(root: string, relativePath: string, content: string): Promise<void> {
  const absolute = join(root, ...relativePath.split("/"));
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

async function seedWorkspace(root: string): Promise<void> {
  await writeAt(root, ".oh-story/shelf.json", JSON.stringify({
    schemaVersion: 1,
    entries: [{ id: "novel:甲", name: "甲", kind: "novel", path: "正文", title: "甲", updatedAt: 1 }],
  }));
  await writeAt(root, "正文/第1章.md", "第一章");
}

function fakeContext(registry: unknown, session: "ok" | "missing" = "ok"): Context {
  const agent = {
    session: { header: { cwd: CWD } },
    ctx: {
      get: (key: string): unknown => {
        if (key === "fs") {
          return { resolve: async (path: string): Promise<unknown> => ({ targetKey: path, displayPath: path }) };
        }
        if (key === "sandboxPolicy") return { resolve: () => undefined };
        return undefined;
      },
    },
  };
  return {
    typert: {
      lookups: {
        get: () => ({ resolve: async (): Promise<unknown> => session === "ok" ? agent : undefined }),
      },
    },
    ...(registry === undefined ? {} : { workspaceRegistry: registry }),
    logger: () => ({ warn: () => undefined, error: () => undefined }),
  } as unknown as Context;
}

interface RouteResult {
  readonly status: number | undefined;
  readonly body: unknown;
  readonly handled: boolean;
}

function makeRequest(method: string, url: string): IncomingMessage {
  return { method, url, headers: {} } as unknown as IncomingMessage;
}

async function callRoute(
  registry: unknown,
  path: string,
  method = "GET",
  session: "ok" | "missing" = "ok"
): Promise<RouteResult> {
  const captured: { status?: number; body?: unknown } = {};
  const response = {
    writeHead: (status: number): void => { captured.status = status; },
    end: (raw?: string): void => {
      captured.body = raw === undefined || raw === "" ? undefined : JSON.parse(raw) as unknown;
    },
  } as unknown as ServerResponse;
  const handled = await handleFleetRequest(
    fakeContext(registry, session),
    makeRequest(method, path),
    response,
    { maxBytes: 2 * 1024 * 1024 }
  );
  return { status: captured.status, body: captured.body, handled };
}

function expectNoPath(body: unknown, path: string): void {
  const serialized = JSON.stringify(body);
  expect(serialized).not.toContain(path);
  expect(serialized).not.toContain(JSON.stringify(path).slice(1, -1));
}

describe("GET /oh-story/fleet", () => {
  it("缺少 sessionId 时 400", async () => {
    const result = await callRoute(undefined, "/oh-story/fleet");
    expect(result.handled).toBe(true);
    expect(result.status).toBe(400);
    expect(JSON.stringify(result.body)).toContain("sessionId");
  });

  it("sessionId 无效时 404", async () => {
    const result = await callRoute(undefined, `/oh-story/fleet?sessionId=${SESSION_ID}`, "GET", "missing");
    expect(result.handled).toBe(true);
    expect(result.status).toBe(404);
  });

  it("返回注册表工作区的只读总览且不泄漏绝对路径", async () => {
    const root = await makeRoot();
    await seedWorkspace(root);
    const result = await callRoute(
      { list: () => [{ id: "w1", path: root, title: "演示" }] },
      `/oh-story/fleet?sessionId=${SESSION_ID}`
    );
    expect(result.handled).toBe(true);
    expect(result.status).toBe(200);
    const overview = result.body as FleetOverview;
    expect(overview.supported).toBe(true);
    expect(overview.workspaces).toHaveLength(1);
    expect(overview.workspaces[0]?.books).toBe(1);
    expect(overview.workspaces[0]?.title).toBe("演示");
    expect(overview.workspaces[0]?.rootLabel).toBe("演示");
    expect(overview.totals.workspaces).toBe(1);
    expectNoPath(result.body, root);
  });

  it("注册表不可用时返回 200 + supported:false，而不是 500", async () => {
    const result = await callRoute(undefined, `/oh-story/fleet?sessionId=${SESSION_ID}`);
    expect(result.handled).toBe(true);
    expect(result.status).toBe(200);
    const overview = result.body as FleetOverview;
    expect(overview.supported).toBe(false);
    expect(overview.reason).toContain(FLEET_ROOTS_ENV);
  });

  it("未知路径或方法返回 false 交给后续扩展", async () => {
    const unknown = await callRoute(undefined, `/oh-story/fleet-other?sessionId=${SESSION_ID}`);
    expect(unknown.handled).toBe(false);
    const wrongMethod = await callRoute(undefined, `/oh-story/fleet?sessionId=${SESSION_ID}`, "POST");
    expect(wrongMethod.handled).toBe(false);
  });
});

describe("POST /oh-story/fleet/refresh", () => {
  it("30 秒内重复刷新返回 stale 缓存", async () => {
    const root = await makeRoot();
    await seedWorkspace(root);
    const registry = { list: () => [{ id: "w1", path: root, title: "演示" }] };
    const first = await callRoute(registry, `/oh-story/fleet?sessionId=${SESSION_ID}`);
    expect(first.status).toBe(200);
    const initial = first.body as FleetOverview;
    expect(initial.stale).toBe(false);

    const refreshed = await callRoute(
      registry,
      `/oh-story/fleet/refresh?sessionId=${SESSION_ID}`,
      "POST"
    );
    expect(refreshed.handled).toBe(true);
    expect(refreshed.status).toBe(200);
    const body = refreshed.body as FleetOverview;
    expect(body.stale).toBe(true);
    expect(body.generatedAt).toBe(initial.generatedAt);
    expect(body.nextRefreshAt).toBe(initial.nextRefreshAt);
    expectNoPath(refreshed.body, root);
  });
});
