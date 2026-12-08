import type { FileSystem, FsTarget, FsVersion } from "@deepseek-ai/dsh-fs";
import { describe, expect, it } from "vitest";
import {
  dismissSemanticFinding,
  listSemanticReviews,
  prepareSemanticReview,
  restoreSemanticFinding,
  stageSemanticFindingTask,
  submitSemanticReview
} from "../src/services/semantic-review.js";
import { markSemanticFindingApplied } from "../src/services/semantic-finding-ledger.js";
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
      "C:/book/.oh-story/foreshadows.json": JSON.stringify({ schemaVersion: 1, items: [{ id: "F1", title: "铜钥匙", status: "planned" }] }),
      "C:/book/.oh-story/state/长夜行.json": JSON.stringify({
        schemaVersion: 1, book: "长夜行", entities: [], relations: [], events: [],
        rules: [{ id: "rule-1", title: "血月夜不能使用灵力", scope: "world", status: "active", evidence: [], source: "model", updatedAt: 1 }],
        updatedAt: "2026-12-08T00:00:00.000Z"
      })
    });
    const { message } = await prepareSemanticReview(realm, "consistency", "长夜行/正文/第1章 雨夜.md", {
      checkConsistencyFn: (async () => ({ findings: [{ level: "P2", rule: "location-conflict", message: "位置冲突" }] })) as never
    });
    expect(message).toContain("林远把铜钥匙按在桌上");
    expect(message).toContain("位置冲突");
    expect(message).toContain("F1 铜钥匙");
    expect(message).toContain("长夜行/设定/世界观.md");
    expect(message).toContain("血月夜不能使用灵力");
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


describe("semantic finding lifecycle", () => {
  const A = { level: "P1" as const, category: "人物位置", message: "老人位置矛盾", evidence: "老人说完就咳嗽起来" };
  const B = { level: "P2" as const, category: "时间线", message: "夜雨与次日衔接不清", evidence: "林远把铜钥匙按在桌上" };
  const target = "长夜行/正文/第1章 雨夜.md";

  async function load(realm: WorkspaceRealm): Promise<Record<string, unknown>> {
    const listed = await listSemanticReviews(realm, "consistency");
    return listed.records[0] as unknown as Record<string, unknown>;
  }

  it("merges by fingerprint and keeps first-seen/occurrence counts", async () => {
    const { realm, store } = setup({ [`C:/book/${target}`]: CHAPTER });
    await submitSemanticReview(realm, "consistency", target, [A]);
    const second = await submitSemanticReview(realm, "consistency", target, [A, B]);
    expect(second.accepted[0]).toMatchObject({ status: "open", occurrences: 2, firstSeenAt: expect.any(String) });
    const record = JSON.parse(store.get("C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json")!);
    expect(record.schemaVersion).toBe(3);
    expect(record.findings).toHaveLength(2);
    const a = record.findings.find((item: { message: string }) => item.message === A.message);
    const b = record.findings.find((item: { message: string }) => item.message === B.message);
    expect(a.occurrences).toBe(2);
    expect(b.occurrences).toBe(1);
  });

  it("preserves dismissal across resubmission", async () => {
    const { realm, store } = setup({ [`C:/book/${target}`]: CHAPTER });
    const first = await submitSemanticReview(realm, "consistency", target, [A]);
    await dismissSemanticFinding(realm, { kind: "consistency", target, fingerprint: first.accepted[0]!.fingerprint, confirm: true });
    const second = await submitSemanticReview(realm, "consistency", target, [A]);
    expect(second.accepted[0]).toMatchObject({ status: "dismissed", dismissed: true });
    const record = JSON.parse(store.get("C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json")!);
    expect(record.findings[0].dismissed).toBe(true);
  });

  it("moves open -> fixed -> verified and back to regressed", async () => {
    const { realm, store } = setup({ [`C:/book/${target}`]: CHAPTER });
    await submitSemanticReview(realm, "consistency", target, [A]);
    await submitSemanticReview(realm, "consistency", target, [B]);
    let record = JSON.parse(store.get("C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json")!);
    expect(record.findings.find((item: { message: string }) => item.message === A.message)).toMatchObject({ status: "fixed" });
    await submitSemanticReview(realm, "consistency", target, [B]);
    record = JSON.parse(store.get("C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json")!);
    expect(record.findings.find((item: { message: string }) => item.message === A.message)).toMatchObject({ status: "verified" });
    const regressed = await submitSemanticReview(realm, "consistency", target, [A]);
    expect(regressed.accepted[0]).toMatchObject({ status: "regressed" });
  });

  it("restores a dismissed finding", async () => {
    const { realm } = setup({ [`C:/book/${target}`]: CHAPTER });
    const first = await submitSemanticReview(realm, "consistency", target, [A]);
    const fingerprint = first.accepted[0]!.fingerprint;
    await dismissSemanticFinding(realm, { kind: "consistency", target, fingerprint, confirm: true });
    const restored = await restoreSemanticFinding(realm, { kind: "consistency", target, fingerprint, confirm: true });
    expect(restored.restored).toBe(true);
    const record = await load(realm);
    expect((record.findings as { status: string }[])[0]!.status).toBe("open");
  });

  it("marks a finding fixed after its candidate is applied", async () => {
    const { realm } = setup({ [`C:/book/长夜行/大纲/蓝图.md`]: BLUEPRINT });
    const submitted = await submitSemanticReview(realm, "blueprint", "长夜行/大纲/蓝图.md", [
      { level: "P2", category: "动机", message: "拿钥匙缺少理由", evidence: "核心事件：林远拿到铜钥匙" }
    ]);
    const staged = await stageSemanticFindingTask(realm, {
      kind: "blueprint", target: "长夜行/大纲/蓝图.md", fingerprint: submitted.accepted[0]!.fingerprint, confirm: true
    });
    const applied = await markSemanticFindingApplied(realm, {
      kind: "semantic-fix",
      id: staged.candidateId,
      target: "长夜行/大纲/蓝图.md",
      payload: { kind: "blueprint", target: "长夜行/大纲/蓝图.md", findingFingerprint: submitted.accepted[0]!.fingerprint }
    });
    expect(applied).toBe(true);
    const listed = await listSemanticReviews(realm, "blueprint");
    expect(listed.records[0]!.findings[0]).toMatchObject({ status: "fixed", candidateId: staged.candidateId });
  });

  it("normalizes legacy records without lifecycle fields", async () => {
    const legacy = {
      schemaVersion: 1,
      kind: "consistency",
      target,
      submittedAt: "2026-12-01T00:00:00.000Z",
      findings: [{ fingerprint: "old1", level: "P2", category: "时间线", message: "旧记录", evidence: "林远把铜钥匙按在桌上", line: 3, dismissed: false }]
    };
    const { realm } = setup({
      [`C:/book/${target}`]: CHAPTER,
      "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json": JSON.stringify(legacy)
    });
    const listed = await listSemanticReviews(realm, "consistency");
    expect(listed.records[0]!.schemaVersion).toBe(3);
    expect(listed.records[0]!.findings[0]).toMatchObject({
      status: "open",
      firstSeenAt: "2026-12-01T00:00:00.000Z",
      lastSeenAt: "2026-12-01T00:00:00.000Z",
      occurrences: 1
    });
  });
});

describe("semantic finding anchors and stable identity", () => {
  const target = "长夜行/正文/第1章 雨夜.md";
  const finding = { level: "P2" as const, category: "时间线", message: "雨夜时间跳跃", evidence: "老人说完就咳嗽起来" };

  it("keeps identity when the message is reworded", async () => {
    const { realm, store } = setup({ [`C:/book/${target}`]: CHAPTER });
    const first = await submitSemanticReview(realm, "consistency", target, [finding]);
    const second = await submitSemanticReview(realm, "consistency", target, [{ ...finding, message: "老人咳嗽前后时间不清" }]);
    expect(second.accepted[0]!.fingerprint).toBe(first.accepted[0]!.fingerprint);
    expect(second.accepted[0]!.occurrences).toBe(2);
    const record = JSON.parse(store.get(`C:/book/.oh-story/semantic-review/consistency/${target.replace(/\.md$/u, "")}.json`)!);
    expect(record.findings).toHaveLength(1);
  });

  it("relocates a moved quote and marks a vanished quote stale", async () => {
    const { realm, store } = setup({ [`C:/book/${target}`]: CHAPTER });
    await submitSemanticReview(realm, "consistency", target, [finding]);
    store.set(`C:/book/${target}`, `新增开头\n${CHAPTER}`);
    let listed = await listSemanticReviews(realm, "consistency");
    expect(listed.records[0]!.findings[0]).toMatchObject({ line: 6, anchorStatus: "moved" });
    store.set(`C:/book/${target}`, "第1章 雨夜\n\n这一段完全换掉了。");
    listed = await listSemanticReviews(realm, "consistency");
    expect(listed.records[0]!.findings[0]).toMatchObject({ anchorStatus: "stale" });
  });

  it("follows a renamed chapter file by ordinal", async () => {
    const { realm, store } = setup({ [`C:/book/${target}`]: CHAPTER });
    await submitSemanticReview(realm, "consistency", target, [finding]);
    const renamed = "长夜行/正文/第1章 雨夜-修订.md";
    store.delete(`C:/book/${target}`);
    store.set(`C:/book/${renamed}`, CHAPTER);
    const listed = await listSemanticReviews(realm, "consistency");
    expect(listed.records[0]!.findings[0]).toMatchObject({ anchorPath: renamed, anchorStatus: "current" });
  });

  it("migrates a legacy message-based fingerprint on resubmission", async () => {
    const { createHash } = await import("node:crypto");
    const legacyFingerprint = createHash("sha256")
      .update(`consistency\n${target}\nP2\n时间线\n雨夜时间跳跃\n老人说完就咳嗽起来`)
      .digest("hex")
      .slice(0, 12);
    const legacy = {
      schemaVersion: 1,
      kind: "consistency",
      target,
      submittedAt: "2026-12-01T00:00:00.000Z",
      findings: [{ fingerprint: legacyFingerprint, level: "P2", category: "时间线", message: "雨夜时间跳跃", evidence: "老人说完就咳嗽起来", line: 5, dismissed: false }]
    };
    const { realm, store } = setup({
      [`C:/book/${target}`]: CHAPTER,
      "C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json": JSON.stringify(legacy)
    });
    const submitted = await submitSemanticReview(realm, "consistency", target, [{ ...finding, message: "换一种说法" }]);
    expect(submitted.accepted[0]!.fingerprint).not.toBe(legacyFingerprint);
    expect(submitted.accepted[0]!.occurrences).toBe(2);
    const record = JSON.parse(store.get("C:/book/.oh-story/semantic-review/consistency/长夜行/正文/第1章 雨夜.json")!);
    expect(record.findings).toHaveLength(1);
    expect(record.findings[0].fingerprint).toBe(submitted.accepted[0]!.fingerprint);
  });
});

describe("candidate rejection ledger cleanup", () => {
  it("clears candidateId after the candidate is rejected", async () => {
    const { realm, store } = setup({ "C:/book/长夜行/大纲/蓝图.md": BLUEPRINT });
    const submitted = await submitSemanticReview(realm, "blueprint", "长夜行/大纲/蓝图.md", [
      { level: "P2", category: "动机", message: "拿钥匙缺少理由", evidence: "核心事件：林远拿到铜钥匙" }
    ]);
    const staged = await stageSemanticFindingTask(realm, {
      kind: "blueprint", target: "长夜行/大纲/蓝图.md", fingerprint: submitted.accepted[0]!.fingerprint, confirm: true
    });
    const { clearSemanticFindingCandidate } = await import("../src/services/semantic-finding-ledger.js");
    await clearSemanticFindingCandidate(realm, {
      kind: "semantic-fix",
      target: "长夜行/大纲/蓝图.md",
      payload: { kind: "blueprint", target: "长夜行/大纲/蓝图.md", findingFingerprint: submitted.accepted[0]!.fingerprint }
    });
    const record = JSON.parse(store.get("C:/book/.oh-story/semantic-review/blueprint/长夜行/大纲/蓝图.json")!);
    expect(record.findings[0].candidateId).toBeUndefined();
    expect(staged.candidateId).toBeTruthy();
  });
});
