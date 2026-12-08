import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RetentionView } from "../src/client/features/retention-feature.js";
import type { RetentionPayload } from "../src/services/retention-contract.js";

const NOOP = (): void => undefined;
const REPORT: RetentionPayload = {
  schemaVersion: 1,
  checkedAt: "2026-12-09T00:00:00.000Z",
  book: "长夜行",
  averageScore: 62,
  counts: { pass: 1, warn: 1, fail: 1 },
  note: "启发式评分，只用于排序；不代表真实读者留存，也不替代人工试读。",
  chapters: [
    { chapter: 3, chapterPath: "长夜行/正文/第3章.md", chars: 600, paragraphs: 3, dialogueRatio: 0, averageParagraph: 200, hook: "none", ending: "flat", score: 20, status: "fail", reasons: ["开篇缺钩子", "篇幅过短"] },
    { chapter: 1, chapterPath: "长夜行/正文/第1章.md", chars: 2600, paragraphs: 12, dialogueRatio: 0.3, averageParagraph: 140, hook: "dialogue", ending: "hook", score: 85, status: "pass", reasons: ["开篇有对白"] }
  ]
};

describe("RetentionView", () => {
  it("sorts the lowest score first and shows reasons", () => {
    const html = renderToStaticMarkup(<RetentionView report={REPORT} busy={false} onRefresh={NOOP} />);
    expect(html).toContain("平均 62 分");
    expect(html).toContain("需改 1");
    expect(html.indexOf("第 3 章")).toBeLessThan(html.indexOf("第 1 章"));
    expect(html).toContain("开篇缺钩子");
  });

  it("shows guidance before a report loads", () => {
    const html = renderToStaticMarkup(<RetentionView report={undefined} busy={false} onRefresh={NOOP} />);
    expect(html).toContain("选择一本书");
  });
});
