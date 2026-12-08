import type { FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it } from "vitest";
import { createOhStoryChapterGateTool, OH_STORY_CHAPTER_GATE_TOOL_NAME } from "../src/chapter-gate-tool.js";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(files: Readonly<Record<string, string>>): {
  agent: { session: { header: { cwd: string } }; ctx: { get: (key: string) => unknown } };
} {
  const store = new Map(Object.entries(files));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }) =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget): Promise<FsInfo | undefined> => store.has(target.displayPath)
      ? { version: "v" as unknown as FsVersion, type: "file", size: store.get(target.displayPath)!.length }
      : undefined,
    listDir: async (target: FsTarget) => {
      const dir = `${target.displayPath}/`;
      const names = new Set<string>();
      for (const path of store.keys()) if (path.startsWith(dir)) names.add(path.slice(dir.length).split("/")[0]!);
      return [...names].map((name) => ({ name }));
    },
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async (target: FsTarget, content: string) => { store.set(target.displayPath, content); }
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

describe("oh_story_chapter_gate native tool", () => {
  it("reports a blocking gate with its reasons", async () => {
    const { agent } = setup({ "C:/book/长夜行/正文/第3章 门后.md": "第3章\n" });
    const tool = createOhStoryChapterGateTool();
    expect(tool.name).toBe(OH_STORY_CHAPTER_GATE_TOOL_NAME);
    const result = (await tool.execute({ book: "长夜行", chapter: 3 }, { agent } as unknown as ToolRunContext)) as { status: string; message: string };
    expect(result.status).toBe("block");
    expect(result.message).toContain("追踪");
  });

  it("summarizes the whole book when chapter is omitted", async () => {
    const { agent } = setup({ "C:/book/长夜行/正文/第1章 雨夜.md": "第1章\n\n林远推开门。\n" });
    const tool = createOhStoryChapterGateTool();
    const result = (await tool.execute({ book: "长夜行" }, { agent } as unknown as ToolRunContext)) as { status: string; message: string };
    expect(result.status).toBe("block");
    expect(result.message).toContain("oh-story-book-gate");
    expect(result.message).toContain("第 1 章");
  });
});
