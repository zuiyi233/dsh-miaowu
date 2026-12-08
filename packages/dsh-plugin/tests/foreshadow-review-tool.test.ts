import type { FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it } from "vitest";
import {
  createOhStoryForeshadowReviewTool,
  OH_STORY_FORESHADOW_REVIEW_OPS,
  OH_STORY_FORESHADOW_REVIEW_TOOL_NAME
} from "../src/foreshadow-review-tool.js";

const CHAPTER_PATH = "长夜行/正文/第1章 雨夜.md";
const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n\n窗外雨没停。";
const FORESHADOWS = JSON.stringify({
  schemaVersion: 1,
  items: [
    { id: "F1", title: "铜钥匙", status: "planned" },
    { id: "F2", title: "半块玉", status: "planned" }
  ]
});

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>): {
  files: Map<string, string>;
  agent: { session: { header: { cwd: string } }; ctx: { get: (key: string) => unknown } };
} {
  const files = new Map(Object.entries(seed));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }) =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget): Promise<FsInfo | undefined> =>
      files.has(target.displayPath)
        ? { version: "v" as unknown as FsVersion, type: "file", size: files.get(target.displayPath)!.length }
        : undefined,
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

describe("oh_story_foreshadow_review native tool", () => {
  it("declares prepare/submit and never mentions keyword matching as judgment", () => {
    const tool = createOhStoryForeshadowReviewTool();
    expect(tool.name).toBe(OH_STORY_FORESHADOW_REVIEW_TOOL_NAME);
    expect(OH_STORY_FORESHADOW_REVIEW_OPS).toEqual(["prepare", "submit"]);
  });

  it("prepare returns pending items and the chapter text", async () => {
    const { agent } = setup({
      "C:/book/.oh-story/foreshadows.json": FORESHADOWS,
      [`C:/book/${CHAPTER_PATH}`]: CHAPTER
    });
    const tool = createOhStoryForeshadowReviewTool();
    const result = (await tool.execute({ op: "prepare", chapter: CHAPTER_PATH }, { agent } as unknown as ToolRunContext)) as {
      pending: number;
      message: string;
    };
    expect(result.pending).toBe(2);
    expect(result.message).toContain("铜钥匙");
    expect(result.message).toContain("林远把铜钥匙按在桌上");
    expect(result.message).toContain("而不是按标题字面匹配");
  });

  it("submit stores candidates and leaves foreshadows.json untouched", async () => {
    const { agent, files } = setup({
      "C:/book/.oh-story/foreshadows.json": FORESHADOWS,
      [`C:/book/${CHAPTER_PATH}`]: CHAPTER
    });
    const tool = createOhStoryForeshadowReviewTool();
    const before = files.get("C:/book/.oh-story/foreshadows.json");
    const result = (await tool.execute({
      op: "submit",
      chapter: CHAPTER_PATH,
      judgments: [
        { id: "F1", kind: "planted", evidence: "林远把铜钥匙按在桌上" },
        { id: "F2", kind: "absent" }
      ]
    }, { agent } as unknown as ToolRunContext)) as { submittedPath: string; message: string };
    expect(result.submittedPath).toBe(".oh-story/auto-review/长夜行/第1章 雨夜.json");
    expect(result.message).toContain("已记录 1 条候选");
    expect(files.get("C:/book/.oh-story/foreshadows.json")).toBe(before);
    expect(files.get(`C:/book/${result.submittedPath}`)).toContain("铜钥匙");
  });
});
