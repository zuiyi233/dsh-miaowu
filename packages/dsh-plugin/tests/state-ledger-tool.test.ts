import type { FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it } from "vitest";
import {
  createOhStoryStateTool,
  OH_STORY_STATE_OPS,
  OH_STORY_STATE_TOOL_NAME
} from "../src/state-ledger-tool.js";

const TARGET = "长夜行/正文/第1章 雨夜.md";
const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(): {
  files: Map<string, string>;
  agent: { session: { header: { cwd: string } }; ctx: { get: (key: string) => unknown } };
} {
  const files = new Map([[`C:/book/${TARGET}`, CHAPTER]]);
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

describe("oh_story_state native tool", () => {
  it("declares prepare/submit", () => {
    const tool = createOhStoryStateTool();
    expect(tool.name).toBe(OH_STORY_STATE_TOOL_NAME);
    expect(OH_STORY_STATE_OPS).toEqual(["prepare", "draft", "submit"]);
  });

  it("draft writes a pending draft for author review", async () => {
    const { files, agent } = setup();
    const tool = createOhStoryStateTool();
    const drafted = (await tool.execute({ op: "draft", book: "长夜行" }, { agent } as unknown as ToolRunContext)) as { message: string };
    expect(drafted.message).toContain("草案未写入台账");
    expect(JSON.parse(files.get("C:/book/.oh-story/state/drafts/长夜行.json")!)).toMatchObject({ status: "pending", book: "长夜行" });
  });

  it("prepare returns ledger context and submit writes entities", async () => {
    const { files, agent } = setup();
    const tool = createOhStoryStateTool();
    const prepared = (await tool.execute({ op: "prepare", book: "长夜行", chapterPath: TARGET }, { agent } as unknown as ToolRunContext)) as { message: string };
    expect(prepared.message).toContain("设定台账");
    expect(prepared.message).toContain("林远把铜钥匙按在桌上");
    const submitted = (await tool.execute({
      op: "submit",
      book: "长夜行",
      entities: [{ type: "character", name: "林远", evidence: [{ path: TARGET, quote: "林远把铜钥匙按在桌上" }] }]
    }, { agent } as unknown as ToolRunContext)) as { message: string };
    expect(submitted.message).toContain("实体 1");
    const saved = JSON.parse(files.get("C:/book/.oh-story/state/长夜行.json")!);
    expect(saved.entities[0]).toMatchObject({ name: "林远", type: "character" });
  });
});
