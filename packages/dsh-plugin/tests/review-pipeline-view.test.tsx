import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewPipelineView } from "../src/client/features/review-pipeline-feature.js";
import type { ReviewPipelinePayload } from "../src/services/review-pipeline-contract.js";

const NOOP = (): void => undefined;
const PIPELINE: ReviewPipelinePayload = {
  schemaVersion: 1,
  builtAt: "2026-12-09T00:00:00.000Z",
  book: "长夜行",
  chapterPath: "长夜行/正文/第3章.md",
  stageCounts: { rule: 1, semantic: 1 },
  feedbackCount: 1,
  skipped: [],
  note: "置信度按证据锚点与出现次数估算；作者反馈只调整排序，不删除审阅记录。",
  items: [
    { key: "semantic:人物状态:已死亡角色仍在行动", stage: "semantic", level: "P1", category: "人物状态", message: "已死亡角色仍在行动", evidence: [{ path: "长夜行/正文/第3章.md", line: 1, text: "江晨推门" }], confidence: 0.85, priority: 121, occurrences: 2 },
    { key: "rule:character-state:角色已死亡", stage: "rule", level: "P1", category: "character-state", message: "角色已死亡却出场", evidence: [{ path: "长夜行/正文/第3章.md", line: 1 }], confidence: 0.85, priority: 117, occurrences: 1, feedback: { reason: "false-positive", at: "2026-12-09T00:00:00.000Z" } }
  ]
};

describe("ReviewPipelineView", () => {
  it("shows stages, confidence, evidence and feedback buttons", () => {
    const html = renderToStaticMarkup(<ReviewPipelineView pipeline={PIPELINE} chapter="3" books={[{ label: "长夜行", path: "长夜行" }]} book="长夜行" busy={false} onBook={NOOP} onChapter={NOOP} onRefresh={NOOP} onFeedback={NOOP} />);
    expect(html).toContain("规则 1 / 语义 1");
    expect(html).toContain("0.85");
    expect(html).toContain("长夜行/正文/第3章.md:1");
    expect(html).toContain("误报");
    expect(html).toContain("已反馈：false-positive");
  });

  it("shows a clear state for an empty queue", () => {
    const html = renderToStaticMarkup(<ReviewPipelineView pipeline={{ ...PIPELINE, items: [] }} chapter="" books={[]} book="" busy={false} onBook={NOOP} onChapter={NOOP} onRefresh={NOOP} onFeedback={NOOP} />);
    expect(html).toContain("没有未关闭");
  });
});
