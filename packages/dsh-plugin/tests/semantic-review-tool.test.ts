import type { FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it } from "vitest";
import {
  createOhStorySemanticReviewTool,
  OH_STORY_SEMANTIC_REVIEW_OPS,
  OH_STORY_SEMANTIC_REVIEW_TOOL_NAME
} from "../src/semantic-review-tool.js";

const TARGET = "长夜行/正文/第1章 雨夜.md";
const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(): { agent: { session: { header: { cwd: string } }; ctx: { get: (key: string) => unknown } } } {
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

describe("oh_story_semantic_review native tool", () => {
  it("declares prepare/submit", () => {
    const tool = createOhStorySemanticReviewTool();
    expect(tool.name).toBe(OH_STORY_SEMANTIC_REVIEW_TOOL_NAME);
    expect(OH_STORY_SEMANTIC_REVIEW_OPS).toEqual(["prepare", "submit"]);
  });

  it("prepare returns the chapter and submit writes findings", async () => {
    const { agent } = setup();
    const tool = createOhStorySemanticReviewTool();
    const prepared = (await tool.execute({ op: "prepare", kind: "consistency", target: TARGET }, { agent } as unknown as ToolRunContext)) as { message: string };
    expect(prepared.message).toContain("逐段检查");
    expect(prepared.message).toContain("林远把铜钥匙按在桌上");
    const submitted = (await tool.execute({
      op: "submit",
      kind: "consistency",
      target: TARGET,
      findings: [{ level: "P2", category: "时间线", message: "夜雨与次日时间衔接不清", evidence: "林远把铜钥匙按在桌上" }]
    }, { agent } as unknown as ToolRunContext)) as { path: string; message: string };
    expect(submitted.path).toBe(".oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json");
    expect(submitted.message).toContain("已记录 1 条语义 finding");
  });
});
