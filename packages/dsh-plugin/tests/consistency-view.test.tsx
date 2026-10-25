import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConsistencyReport } from "../src/services/consistency-contract.js";
import { ConsistencyView } from "../src/client/features/consistency-feature.js";

const REPORT: ConsistencyReport = {
  schemaVersion: 1,
  rulesetVersion: 1,
  generatedAt: "2026-10-25T08:30:00.000Z",
  readOnly: true,
  book: {
    title: "长夜行",
    root: "长夜行",
    settingFiles: 6,
    entities: 9,
    relations: 2,
    timeline: 4,
    trackingStateRevision: 7,
    trackingLastChapter: 3
  },
  chapter: { path: "长夜行/正文/第2章 雨夜.md", ordinal: 2, title: "第2章 雨夜" },
  chapters: [
    { path: "长夜行/正文/第1章 起.md", ordinal: 1, title: "第1章 起" },
    { path: "长夜行/正文/第2章 雨夜.md", ordinal: 2, title: "第2章 雨夜" }
  ],
  findings: [
    {
      id: "premature-reveal:abc",
      rule: "premature-reveal",
      level: "P1",
      subject: "E001",
      message: "追踪记录该事实在第 3 章揭示，但本章（第 2 章）早于揭示章，已出现原文「铜钥匙的来历」。",
      evidence: [
        { path: "长夜行/正文/第2章 雨夜.md", line: 3, text: "林远握紧铜钥匙的来历。" },
        { path: "长夜行/追踪/_tracking-state.json", line: 42 }
      ]
    },
    {
      id: "location-conflict:def",
      rule: "location-conflict",
      level: "P2",
      subject: "林远",
      message: "追踪记录「林远」当前位于「镖局」，本章却写到「酒楼」。若已发生场景转换，请更新 追踪/_tracking-state.json。",
      evidence: [
        { path: "长夜行/正文/第2章 雨夜.md", line: 8, text: "林远来到酒楼。" },
        { path: "长夜行/追踪/_tracking-state.json", line: 12 },
        { path: "长夜行/设定/地点/酒楼.md", line: 1 }
      ]
    }
  ],
  counts: { P1: 1, P2: 1, snoozed: 0 },
  skipped: ["章节文件名没有章序号，提前揭示检查已跳过。"]
};

function render(report: ConsistencyReport, overrides: {
  readonly error?: string;
  readonly notice?: string;
} = {}): string {
  return renderToStaticMarkup(<ConsistencyView
    report={report}
    busy={false}
    onRefresh={() => undefined}
    onSelectChapter={() => undefined}
    onSnooze={() => undefined}
    onReveal={() => undefined}
    error={overrides.error}
    notice={overrides.notice}
  />);
}

describe("ConsistencyView", () => {
  it("显示书、章节选择器、P1/P2、规则、证据与操作", () => {
    const html = render(REPORT);
    expect(html).toContain("长夜行");
    expect(html).toContain("6 个设定文件");
    expect(html).toContain("生成于 2026-10-25T08:30:00.000Z");
    expect(html).toContain("第 1 章 · 起");
    expect(html).toContain("第 2 章 · 雨夜");
    expect(html).toContain("P1 1");
    expect(html).toContain("P2 1");
    expect(html).toContain("已忽略 0");
    expect(html).toContain("提前揭示");
    expect(html).toContain("地点冲突");
    expect(html).toContain("铜钥匙的来历");
    expect(html).toContain("长夜行/正文/第2章 雨夜.md:3");
    expect(html).toContain("长夜行/追踪/_tracking-state.json:42");
    expect(html).toContain("重新检查");
    expect(html).toContain("忽略此条");
    expect(html).toContain("降级说明（1）");
    expect(html).not.toContain("undefined");
  });

  it("空报告显示空状态与 skipped 说明", () => {
    const empty: ConsistencyReport = {
      ...REPORT,
      chapter: null,
      chapters: [],
      findings: [],
      counts: { P1: 0, P2: 0, snoozed: 0 },
      skipped: ["没有找到章节文件（正文/第N章*.md），没有可检查的正文。"]
    };
    const html = render(empty);
    expect(html).toContain("没有章节");
    expect(html).toContain("没有可检查的章节。");
    expect(html).toContain("没有找到章节文件");
    expect(html).not.toContain("oh-diag-error");
  });

  it("错误与提示原文显示，不静默", () => {
    const html = render(REPORT, {
      error: "写入忽略记录失败：磁盘已满",
      notice: "已忽略：地点冲突 · 林远"
    });
    expect(html).toContain("写入忽略记录失败：磁盘已满");
    expect(html).toContain("已忽略：地点冲突 · 林远");
    expect(html).toContain("role=\"alert\"");
    expect(html).toContain("role=\"status\"");
  });

  it("已忽略计数可见", () => {
    const html = render({ ...REPORT, counts: { P1: 1, P2: 0, snoozed: 2 }, findings: [REPORT.findings[0]!] });
    expect(html).toContain("已忽略 2");
    expect(html).toContain("已忽略 2 条");
  });
});
