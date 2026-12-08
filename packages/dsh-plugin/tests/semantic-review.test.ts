import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import {
  dismissSemanticFinding,
  listSemanticReviews,
  prepareSemanticReview,
  stageSemanticFindingTask,
  submitSemanticReview
} from "../src/services/semantic-review.js";
import type { WorkspaceRealm } from "../src/workspace-route.js";

const CHAPTER = "第1章 雨夜\n\n林远把铜钥匙按在桌上。\n\n“钥匙的来历，你迟早要知道。”老人说完就咳嗽起来。";
const BLUEPRINT = "# 蓝图：第1-2章\n\n## 第1章 雨夜\n- 核心事件：林远拿到铜钥匙\n- 字数目标：3000 字\n- 爽点：钥匙第一次发光\n";

function targetOf(path: string): FsTarget {
  return { targetKey: path, displayPath: path } as FsTarget;
}

function setup(seed: Readonly<Record<string, string>>): { realm: WorkspaceRealm; store: Map<string, string> } {
  const store = new Map(Object.entries(seed));
  const fs = {
    resolve: async (path: string, options?: { cwd?: string }): Promise<FsTarget> =>
      targetOf(path.startsWith("C:/") ? path : `${options?.cwd ?? "C:/book"}/${path}`.replace(/\/{2,}/gu, "/")),
    contains: (parent: FsTarget, child: FsTarget) => child.displayPath.startsWith(parent.displayPath),
    stat: async (target: FsTarget) => store.has(target.displayPath)
      ? { version: "v" as unknown as FsVersion, type: "file", size: store.get(target.displayPath)!.length }
      : (target.displayPath.endsWith("/设定") || target.displayPath.endsWith("/大纲") || target.displayPath.endsWith("/追踪"))
        ? { version: "v" as unknown as FsVersion, type: "directory", size: 0 }
        : undefined,
    listDir: async (target: FsTarget) => {
      const dir = target.displayPath;
      const out: { name: string; type: "file" | "directory" }[] = [];
      for (const path of store.keys()) {
        const rest = path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : "";
        if (rest === "") continue;
        const name = rest.split("/")[0]!;
        if (!out.some((entry) => entry.name === name)) out.push({ name, type: rest.includes("/") ? "directory" : "file" });
      }
      return out;
    },
    readBytes: async (target: FsTarget) => new TextEncoder().encode(store.get(target.displayPath) ?? ""),
    writeText: async (target: FsTarget, content: string) => { store.set(target.displayPath, content); }
  };
  return {
    store,
    realm: {
      cwd: "C:/book",
      root: targetOf("C:/book"),
      fs: fs as unknown as FileSystem,
      agent: { session: {} } as WorkspaceRealm["agent"],
      sandboxPolicy: { resolve: () => ({}) } as unknown as WorkspaceRealm["sandboxPolicy"]
    }
  };
}

describe("semantic review service", () => {
  it("prepare carries chapter, rule findings, foreshadows and workspace context", async () => {
    const { realm } = setup({
      "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER,
      "C:/book/长夜行/设定/世界观.md": "# 世界观",
      "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [{ id: "F1", title: "铜钥匙", status: "planned" }] })
    });
    const { message } = await prepareSemanticReview(realm, "consistency", "长夜行/正文/第1章 雨夜.md", {
      checkConsistencyFn: (async () => ({ findings: [{ level: "P2", rule: "location-conflict", message: "位置冲突" }] })) as never
    });
    expect(message).toContain("林远把铜钥匙按在桌上");
    expect(message).toContain("位置冲突");
    expect(message).toContain("F1 铜钥匙");
    expect(message).toContain("长夜行/设定/世界观.md");
  });

  it("submit stores evidence-backed findings and rejects fabricated quotes", async () => {
    const { realm, store } = setup({
      "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER,
      "C:/book/长夜行/大纲/蓝图.md": BLUEPRINT
    });
    const result = await submitSemanticReview(realm, "consistency", "长夜行/正文/第1章 雨夜.md", [
      { level: "P1", category: "人物位置", message: "老人刚说完话，下一段却回到门外", evidence: "老人说完就咳嗽起来", suggestion: "补一句他仍在门内的动作" },
      { level: "P2", category: "时间线", message: "不存在的句子", evidence: "他走进雨里" }
    ]);
    expect(result.accepted.map((finding) => [finding.level, finding.line])).toEqual([["P1", 5]]);
    expect(result.rejected.map((item) => item.reason)).toEqual(["evidence 没有出现在目标文件里，必须逐字引用"]);
    expect(result.path).toBe(".oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json");
    const saved = JSON.parse(store.get(`C:/book/${result.path}`)!);
    expect(saved.findings[0]).toMatchObject({ level: "P1", category: "人物位置", dismissed: false, line: 5 });
    expect(store.get("C:/book/长夜行/正文/第1章 雨夜.md")).toBe(CHAPTER);
  });

  it("rejects a submission when every finding is invalid", async () => {
    const { realm, store } = setup({ "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER });
    await expect(submitSemanticReview(realm, "consistency", "长夜行/正文/第1章 雨夜.md", [
      { level: "P1", category: "位置", message: "x", evidence: "不在原文" }
    ])).rejects.toThrow(/没有可接受的 findings/u);
    expect([...store.keys()].some((path) => path.includes("semantic-review"))).toBe(false);
  });

  it("dismisses one finding and lists records", async () => {
    const { realm } = setup({
      "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER,
      "C:/book/长夜行/大纲/蓝图.md": BLUEPRINT
    });
    const submitted = await submitSemanticReview(realm, "blueprint", "长夜行/大纲/蓝图.md", [
      { level: "P2", category: "动机", message: "主角拿钥匙缺少理由", evidence: "核心事件：林远拿到铜钥匙" }
    ]);
    const fingerprint = submitted.accepted[0]!.fingerprint;
    const dismissed = await dismissSemanticFinding(realm, {
      kind: "blueprint", target: "长夜行/大纲/蓝图.md", fingerprint, confirm: true
    });
    expect(dismissed.dismissed).toBe(true);
    const listed = await listSemanticReviews(realm);
    expect(listed.records).toHaveLength(1);
    expect(listed.records[0]!.findings[0]!.dismissed).toBe(true);
  });

  it("enforces target types per kind", async () => {
    const { realm } = setup({ "C:/book/长夜行/正文/第1章 雨夜.md": CHAPTER });
    await expect(prepareSemanticReview(realm, "blueprint", "长夜行/正文/第1章 雨夜.md"))
      .rejects.toThrow(/blueprint 的 target/u);
    await expect(prepareSemanticReview(realm, "consistency", "长夜行/大纲/蓝图.md"))
      .rejects.toThrow(/consistency 的 target/u);
  });
});

describe("semantic review to task", () => {
  it("stages a finding as a candidate without touching the target", async () => {
    const { realm, store } = setup({ "C:/book/长夜行/大纲/蓝图.md": BLUEPRINT });
    const submitted = await submitSemanticReview(realm, "blueprint", "长夜行/大纲/蓝图.md", [
      { level: "P2", category: "动机", message: "拿钥匙缺少理由", evidence: "核心事件：林远拿到铜钥匙" }
    ]);
    const before = store.get("C:/book/长夜行/大纲/蓝图.md");
    const staged = await stageSemanticFindingTask(realm, {
      kind: "blueprint", target: "长夜行/大纲/蓝图.md", fingerprint: submitted.accepted[0]!.fingerprint, confirm: true,
      content: ["# 蓝图：第1-2章", "", "## 第1章 雨夜", "- 核心事件：林远为了找妹妹拿到铜钥匙"].join(String.fromCharCode(10))
    });
    expect(staged.hasContent).toBe(true);
    expect(staged.title).toContain("拿钥匙缺少理由");
    expect(store.get("C:/book/长夜行/大纲/蓝图.md")).toBe(before);
    const candidates = JSON.parse(store.get("C:/book/.oh-story/tasks/candidates.json") ?? "null");
    const list = Array.isArray(candidates) ? candidates : candidates?.items;
    expect(JSON.stringify(list)).toContain("semantic-fix");
    expect(JSON.stringify(list)).toContain("林远为了找妹妹拿到铜钥匙");
    await expect(stageSemanticFindingTask(realm, {
      kind: "blueprint", target: "长夜行/大纲/蓝图.md", fingerprint: submitted.accepted[0]!.fingerprint, confirm: false
    })).rejects.toThrow(/confirm/u);
  });
});
