import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BookGateView } from "../src/client/features/book-gate-feature.js";
import type { ChapterGateBookPayload } from "../src/services/chapter-gate-contract.js";

const NOOP = (): void => undefined;
const SUMMARY: ChapterGateBookPayload = {
  schemaVersion: 1,
  checkedAt: "2026-12-09T00:00:00.000Z",
  book: "长夜行",
  status: "block",
  counts: { pass: 1, warn: 1, block: 1 },
  chapters: [
    { chapter: 1, chapterPath: "长夜行/正文/第1章.md", status: "pass", reasons: 0 },
    { chapter: 2, chapterPath: "长夜行/正文/第2章.md", status: "warn", reasons: 1 },
    { chapter: 3, chapterPath: "长夜行/正文/第3章.md", status: "block", reasons: 2 }
  ]
};

describe("BookGateView", () => {
  it("lists every chapter with counts and blocks", () => {
    const html = renderToStaticMarkup(<BookGateView summary={SUMMARY} books={[{ label: "长夜行", path: "长夜行" }]} book="长夜行" busy={false} onBook={NOOP} onRefresh={NOOP} />);
    expect(html).toContain("全书门禁");
    expect(html).toContain("阻止 1 / 提醒 1 / 通过 1");
    expect(html).toContain("第 3 章");
    expect(html).toContain("2 项");
  });

  it("shows guidance before a book is loaded", () => {
    const html = renderToStaticMarkup(<BookGateView summary={undefined} books={[]} book="" busy={false} onBook={NOOP} onRefresh={NOOP} />);
    expect(html).toContain("选择一本书");
  });
});
