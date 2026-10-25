import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FleetOverview, FleetWorkspaceSummary } from "../src/services/fleet-contract.js";
import { FleetView } from "../src/client/features/fleet-feature.js";

const NOW = Date.UTC(2026, 9, 20, 10, 0, 0);
const DAY_MS = 86_400_000;

function summaryOf(overrides: Partial<FleetWorkspaceSummary> = {}): FleetWorkspaceSummary {
  return {
    id: "w1",
    title: "长夜书",
    rootLabel: "长夜书",
    status: "ok",
    books: 2,
    chapters: 5,
    backupCount: 3,
    lastBackupAt: NOW - 3 * DAY_MS,
    backupAgeDays: 3,
    activeRuns: 1,
    pausedRuns: 1,
    pendingCandidates: 2,
    searchIndex: true,
    tracking: true,
    issues: [],
    skipped: [],
    ...overrides,
  };
}

function overviewOf(overrides: Partial<FleetOverview> = {}): FleetOverview {
  const workspaces = [
    summaryOf(),
    summaryOf({
      id: "w2",
      title: "短篇集",
      rootLabel: "短篇集",
      status: "partial",
      books: 1,
      chapters: 2,
      backupCount: 0,
      lastBackupAt: null,
      backupAgeDays: null,
      activeRuns: 0,
      pausedRuns: 0,
      pendingCandidates: 0,
      searchIndex: false,
      tracking: false,
      issues: [
        {
          id: "run-paused",
          level: "P1",
          title: "有暂停的任务",
          detail: "1 个任务处于 paused。",
        },
        {
          id: "tracking-invalid",
          level: "P1",
          title: "追踪状态损坏",
          detail: "追踪/_tracking-state.json 无法解析或字段非法。",
        },
        {
          id: "metadata-unreadable",
          level: "P2",
          title: "部分元数据不可读",
          detail: "未读取：.oh-story/shelf.json。",
        },
      ],
      skipped: [".oh-story/shelf.json"],
    }),
  ];
  return {
    schemaVersion: 1,
    generatedAt: new Date(NOW).toISOString(),
    stale: false,
    supported: true,
    workspaces,
    totals: { workspaces: 2, books: 3, chapters: 7, pausedRuns: 1, pendingCandidates: 2, issues: 3 },
    skipped: [{ id: "w3", title: "离线书", reason: "timeout" }],
    nextRefreshAt: NOW + 30_000,
    ...overrides,
  };
}

function render(overview: FleetOverview, error?: string): string {
  return renderToStaticMarkup(
    <FleetView overview={overview} busy={false} onRefresh={() => undefined} error={error} />
  );
}

describe("FleetView", () => {
  it("渲染汇总、分组卡片、风险与跳过的工作区", () => {
    const html = render(overviewOf());
    expect(html).toContain("更新于 2026-10-20T10:00:00.000Z");
    expect(html).toContain("工作区 2");
    expect(html).toContain("作品 3");
    expect(html).toContain("章节 7");
    expect(html).toContain("风险 3");
    expect(html).toContain("暂停任务 1");
    expect(html).toContain("待确认候选 2");
    expect(html).toContain("可读（1）");
    expect(html).toContain("部分可读（1）");
    expect(html).toContain("长夜书");
    expect(html).toContain("根目录：长夜书");
    expect(html).toContain("最近备份");
    expect(html).toContain("3 天前（3 份）");
    expect(html).toContain("追踪");
    expect(html).toContain("损坏");
    expect(html).toContain("没有发现风险。");
    expect(html).toContain("P1");
    expect(html).toContain("有暂停的任务");
    expect(html).toContain("1 个任务处于 paused。");
    expect(html).toContain("未读取：.oh-story/shelf.json");
    expect(html).toContain("跳过的工作区（1）");
    expect(html).toContain("离线书 · 扫描超时");
    expect(html).not.toContain("E:\\");
    expect(html).not.toContain("C:\\");
  });

  it("status=ok 但带 P1 时不显示「正常」而显示「可读」", () => {
    const html = render(overviewOf({
      workspaces: [
        summaryOf({
          issues: [{ id: "run-paused", level: "P1", title: "有暂停的任务", detail: "1 个任务处于 paused。" }]
        })
      ],
      totals: { workspaces: 1, books: 2, chapters: 5, pausedRuns: 1, pendingCandidates: 2, issues: 1 },
      skipped: []
    }));
    expect(html).toContain("可读（1）");
    expect(html).not.toContain("正常");
  });

  it("supported:false 时显示原因与 OH_STORY_FLEET_ROOTS 配置说明", () => {
    const html = render(overviewOf({
      supported: false,
      reason: "当前宿主没有提供工作区注册表，也没有配置 OH_STORY_FLEET_ROOTS。",
      workspaces: [],
      totals: { workspaces: 0, books: 0, chapters: 0, pausedRuns: 0, pendingCandidates: 0, issues: 0 },
      skipped: [],
      nextRefreshAt: null,
    }));
    expect(html).toContain("书库总览不可用");
    expect(html).toContain("当前宿主没有提供工作区注册表");
    expect(html).toContain("OH_STORY_FLEET_ROOTS");
    expect(html).toContain("分号");
    expect(html).not.toContain("书库汇总");
  });

  it("stale 缓存显示下次刷新时间，错误原文直接展示", () => {
    const html = render(overviewOf({ stale: true }), "读取失败：权限不足");
    expect(html).toContain("显示缓存");
    expect(html).toContain("下次刷新不早于 2026-10-20T10:00:30.000Z");
    expect(html).toContain("读取失败：权限不足");
    expect(html).toContain("role=\"alert\"");
  });
});
