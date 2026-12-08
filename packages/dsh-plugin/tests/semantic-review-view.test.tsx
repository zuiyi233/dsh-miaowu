import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SemanticReviewFinding, SemanticReviewListPayload } from "../src/services/semantic-review-contract.js";
import { SemanticReviewView } from "../src/client/features/semantic-review-feature.js";

function finding(overrides: Partial<SemanticReviewFinding> & Pick<SemanticReviewFinding, "fingerprint" | "message">): SemanticReviewFinding {
  return {
    level: "P2",
    category: "动机",
    evidence: "铜钥匙",
    line: 3,
    dismissed: false,
    status: "open",
    firstSeenAt: "2026-12-08T09:00:00.000Z",
    lastSeenAt: "2026-12-08T10:00:00.000Z",
    occurrences: 1,
    ...overrides
  };
}

const PAYLOAD: SemanticReviewListPayload = {
  directory: ".oh-story/semantic-review",
  records: [
    {
      schemaVersion: 2,
      kind: "consistency",
      target: "长夜行/正文/第1章 雨夜.md",
      submittedAt: "2026-12-08T10:00:00.000Z",
      findings: [
        finding({
          fingerprint: "abc123",
          level: "P1",
          category: "人物位置",
          message: "老人说完话后位置矛盾",
          evidence: "老人说完就咳嗽起来",
          line: 5,
          suggestion: "补一句他仍在门内"
        }),
        finding({
          fingerprint: "def456",
          level: "P3",
          category: "建议",
          message: "已忽略的旧项",
          dismissed: true,
          status: "dismissed"
        }),
        finding({
          fingerprint: "fix001",
          message: "修过但还没复验",
          status: "fixed",
          resolvedAt: "2026-12-08T11:00:00.000Z"
        })
      ]
    },
    {
      schemaVersion: 2,
      kind: "blueprint",
      target: "长夜行/大纲/蓝图.md",
      submittedAt: "2026-12-08T09:00:00.000Z",
      findings: [
        finding({ fingerprint: "ghi789", message: "拿钥匙缺少理由", evidence: "核心事件：林远拿到铜钥匙", line: 4 }),
        finding({ fingerprint: "reg001", message: "修好后又复发", status: "regressed", occurrences: 2 })
      ]
    }
  ]
};

const NOOP = (): void => undefined;

describe("SemanticReviewView", () => {
  it("renders active findings with status and hides resolved by default", () => {
    const html = renderToStaticMarkup(<SemanticReviewView
      payload={PAYLOAD}
      busy={false}
      filter="active"
      onRefresh={NOOP}
      onFilter={NOOP}
      onDismiss={NOOP}
      onRestore={NOOP}
      onStageTask={NOOP}
      onReveal={NOOP}
    />);
    expect(html).toContain("一致性复核");
    expect(html).toContain("蓝图校验");
    expect(html).toContain("老人说完话后位置矛盾");
    expect(html).toContain("老人说完就咳嗽起来");
    expect(html).toContain("定位第 5 行");
    expect(html).toContain("拿钥匙缺少理由");
    expect(html).toContain("复发");
    expect(html).toContain("×2");
    expect(html).not.toContain("已忽略的旧项");
    expect(html).not.toContain("修过但还没复验");
  });

  it("filters by lifecycle status", () => {
    const fixed = renderToStaticMarkup(<SemanticReviewView
      payload={PAYLOAD}
      busy={false}
      filter="fixed"
      onRefresh={NOOP}
      onFilter={NOOP}
      onDismiss={NOOP}
      onRestore={NOOP}
      onStageTask={NOOP}
    />);
    expect(fixed).toContain("修过但还没复验");
    expect(fixed).toContain("待验证");
    expect(fixed).not.toContain("老人说完话后位置矛盾");

    const dismissed = renderToStaticMarkup(<SemanticReviewView
      payload={PAYLOAD}
      busy={false}
      filter="dismissed"
      onRefresh={NOOP}
      onFilter={NOOP}
      onDismiss={NOOP}
      onRestore={NOOP}
      onStageTask={NOOP}
    />);
    expect(dismissed).toContain("已忽略的旧项");
    expect(dismissed).toContain("恢复");
  });

  it("shows an empty state before any semantic review", () => {
    const html = renderToStaticMarkup(<SemanticReviewView
      payload={{ directory: ".oh-story/semantic-review", records: [] }}
      busy={false}
      filter="active"
      onRefresh={NOOP}
      onFilter={NOOP}
      onDismiss={NOOP}
      onRestore={NOOP}
      onStageTask={NOOP}
    />);
    expect(html).toContain("还没有语义审阅记录");
    expect(html).toContain("oh_story_semantic_review");
  });
});
