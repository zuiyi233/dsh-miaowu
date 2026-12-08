import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RelationTriageView } from "../src/client/features/relation-triage-feature.js";
import type { RelationTriagePayload } from "../src/services/relation-triage-contract.js";

const PAYLOAD: RelationTriagePayload = {
  schemaVersion: 1,
  generatedAt: "2026-12-08T13:00:00.000Z",
  totals: { P0: 1, P1: 2, P2: 0, P3: 0 },
  metrics: {
    findings: { total: 4, open: 1, regressed: 1, fixed: 2, verified: 0, dismissed: 0 },
    threads: { open: 2, closed: 1, abandoned: 0, closedOnTime: 1, closedLate: 0 },
    candidates: { semanticFixProposed: 1, semanticFixApplied: 1 },
    benchmarks: { stale: 1 }
  },
  items: [
    {
      id: "f1", kind: "finding-open", severity: "P0", title: "待处理 P1 人物位置：老人位置矛盾",
      detail: "长夜行/正文/第1章 雨夜.md", book: "长夜行", path: "长夜行/正文/第1章 雨夜.md", line: 5,
      at: "2026-12-01T00:00:00.000Z", ageDays: 7
    },
    {
      id: "f2", kind: "foreshadow-overdue", severity: "P1", title: "伏笔逾期：F1 铜钥匙",
      detail: "计划 第3章 回收，已写到 第5章", book: "长夜行", path: "长夜行/正文/第1章 雨夜.md", line: 3,
      at: "2026-12-01T00:00:00.000Z", ageDays: 7
    }
  ]
};

const NOOP = (): void => undefined;

describe("RelationTriageView", () => {
  it("shows prioritized items, digest and closure metrics", () => {
    const html = renderToStaticMarkup(<RelationTriageView
      payload={PAYLOAD}
      busy={false}
      filter="all"
      digest={2}
      onFilter={NOOP}
      onRefresh={NOOP}
      onReveal={NOOP}
    />);
    expect(html).toContain("关联体检");
    expect(html).toContain("自上次查看以来：2 条新信号");
    expect(html).toContain("P0");
    expect(html).toContain("老人位置矛盾");
    expect(html).toContain("伏笔逾期：F1 铜钥匙");
    expect(html).toContain("7 天");
    expect(html).toContain("闭环度量");
    expect(html).toContain("100%");
    expect(html).toContain("过期对标");
  });

  it("filters by severity", () => {
    const html = renderToStaticMarkup(<RelationTriageView
      payload={PAYLOAD}
      busy={false}
      filter="P1"
      digest={null}
      onFilter={NOOP}
      onRefresh={NOOP}
    />);
    expect(html).toContain("伏笔逾期：F1 铜钥匙");
    expect(html).not.toContain("老人位置矛盾");
    expect(html).not.toContain("自上次查看以来");
  });
});
