import type { FsInfo, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { describe, expect, it } from "vitest";
import { createOhStoryDeliveryTool, OH_STORY_DELIVERY_TOOL_NAME } from "../src/delivery-tool.js";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(files: Readonly<Record<string, string>>): { agent: { session: { header: { cwd: string } }; ctx: { get: (key: string) => unknown } }; files: Map<string, string> } {
  const store = new Map(Object.entries(files));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }) =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    processPath: (target: FsTarget) => target.displayPath,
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
    files: store,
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

describe("oh_story_delivery native tool", () => {
  it("checks a platform and exports plain text", async () => {
    const { agent, files } = setup({
      "C:/book/长夜行/正文/第1章 雨夜.md": `第1章 雨夜\n\n${"他推开门。".repeat(400)}`
    });
    const tool = createOhStoryDeliveryTool();
    expect(tool.name).toBe(OH_STORY_DELIVERY_TOOL_NAME);
    const checked = (await tool.execute({ op: "check", book: "长夜行", platform: "qidian" }, { agent } as unknown as ToolRunContext)) as { status: string; message: string };
    expect(checked.status).toBe("warn");
    expect(checked.message).toContain("起点");
    const exported = (await tool.execute({ op: "export", book: "长夜行", format: "txt", confirm: true }, { agent } as unknown as ToolRunContext)) as { path: string; message: string };
    expect(exported.path).toBe("长夜行/发布/长夜行-txt.txt");
    expect(files.get("C:/book/长夜行/发布/长夜行-txt.txt")).toContain("第1章 雨夜");
  });
});
