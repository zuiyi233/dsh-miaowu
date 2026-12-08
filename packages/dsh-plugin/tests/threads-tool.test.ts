import type { FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it } from "vitest";
import {
  createOhStoryThreadsTool,
  OH_STORY_THREADS_OPS,
  OH_STORY_THREADS_TOOL_NAME
} from "../src/threads-tool.js";

const TARGET = "长夜行/正文/第1章 雨夜.md";
const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(): {
  files: Map<string, string>;
  agent: { session: { header: { cwd: string } }; ctx: { get: (key: string) => unknown } };
} {
  const files = new Map([
    [`C:/book/${TARGET}`, CHAPTER],
    ["C:/book/.oh-story/foreshadows.json", JSON.stringify({ schemaVersion: 1, items: [
      { id: "F1", book: "长夜行", title: "铜钥匙", status: "planned" }
    ] })]
  ]);
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }) =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget): Promise<FsInfo | undefined> => files.has(target.displayPath)
      ? { version: "v" as unknown as FsVersion, type: "file", size: files.get(target.displayPath)!.length }
      : undefined,
    listDir: async (): Promise<[]> => [],
    readBytes: async (target: FsTarget) => new TextEncoder().encode(files.get(target.displayPath) ?? ""),
    writeText: async (target: FsTarget, content: string) => { files.set(target.displayPath, content); }
  };
  return {
    files,
    agent: {
      session: { header: { cwd: "C:/book" } },
      ctx: {
        get: (key: string): unknown => {
          if (key === "fs") return fs;
          if (key === "sandboxPolicy") return { resolve: () => undefined };
          return undefined;
        }
      }
    }
  };
}

describe("oh_story_threads native tool", () => {
  it("declares prepare/submit", () => {
    const tool = createOhStoryThreadsTool();
    expect(tool.name).toBe(OH_STORY_THREADS_TOOL_NAME);
    expect(OH_STORY_THREADS_OPS).toEqual(["prepare", "submit"]);
  });

  it("prepare lists open threads including foreshadow projections", async () => {
    const { agent } = setup();
    const tool = createOhStoryThreadsTool();
    const prepared = (await tool.execute({ op: "prepare", book: "长夜行" }, { agent } as unknown as ToolRunContext)) as { message: string };
    expect(prepared.message).toContain("跨章线索台账");
    expect(prepared.message).toContain("F1 铜钥匙");
    expect(prepared.message).toContain("伏笔投影");
  });

  it("submit writes a validated thread and reports counts", async () => {
    const { files, agent } = setup();
    const tool = createOhStoryThreadsTool();
    const submitted = (await tool.execute({
      op: "submit",
      book: "长夜行",
      items: [{
        title: "铜钥匙的来历",
        type: "info",
        description: "钥匙从哪来还没交代",
        evidence: [{ path: TARGET, quote: "林远把铜钥匙按在桌上" }]
      }]
    }, { agent } as unknown as ToolRunContext)) as { message: string };
    expect(submitted.message).toContain("新增 1 条");
    const saved = JSON.parse(files.get("C:/book/.oh-story/threads.json")!);
    expect(saved.items[0]).toMatchObject({ title: "铜钥匙的来历", status: "open", source: "model" });
  });
});
