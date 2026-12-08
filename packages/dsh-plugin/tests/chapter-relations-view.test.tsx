import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChapterRelationsView, type ChapterBookOption } from "../src/client/features/chapter-relations-feature.js";
import type { ChapterRelationsPayload } from "../src/services/chapter-relations-contract.js";

const BOOKS: readonly ChapterBookOption[] = [
  { label: "长夜行", path: "长夜行", chapters: 2, nextChapter: 3 }
];

const PAYLOAD: ChapterRelationsPayload = {
  schemaVersion: 1,
  builtAt: "2026-12-08T12:00:00.000Z",
  book: "长夜行",
  chapter: 3,
  items: [
    { kind: "blueprint", title: "第3章 门后", detail: "核心事件：门后有人", path: "长夜行/大纲/蓝图草案.md", line: 6 },
    { kind: "previous", title: "上一章结尾", detail: "林远推开门", path: "长夜行/正文/第2章 钥匙.md", line: 1 },
    { kind: "foreshadow", title: "F2 门后的脚步声", detail: "门后有人", path: "长夜行/正文/第1章 雨夜.md", line: 2, status: "planned", due: true },
    { kind: "finding", title: "P2 时间线", detail: "雨夜时间跳跃", path: "长夜行/正文/第1章 雨夜.md", line: 3, fingerprint: "open1", status: "open" }
  ],
  gate: {
    schemaVersion: 1,
    checkedAt: "2026-12-08T12:00:00.000Z",
    book: "长夜行",
    chapter: 3,
    chapterPath: "长夜行/正文/第3章 门后.md",
    status: "warn",
    overridden: false,
    overrides: [],
    reasons: [
      { code: "semantic-missing", severity: "warn", message: "本章还没有提交语义审阅。", path: "长夜行/正文/第3章 门后.md" }
    ]
  }
};

const NOOP = (): void => undefined;

describe("ChapterRelationsView", () => {
  it("groups the chapter associations and offers line jumps", () => {
    const html = renderToStaticMarkup(<ChapterRelationsView
      payload={PAYLOAD}
      books={BOOKS}
      book="长夜行"
      chapter={3}
      busy={false}
      onSelectBook={NOOP}
      onChapter={NOOP}
      onRefresh={NOOP}
      onReveal={NOOP}
    />);
    expect(html).toContain("本章蓝图");
    expect(html).toContain("第3章 门后");
    expect(html).toContain("上一章");
    expect(html).toContain("F2 门后的脚步声");
    expect(html).toContain("本章回收");
    expect(html).toContain("未关闭审阅");
    expect(html).toContain("P2 时间线");
    expect(html).toContain("定位第 6 行");
    expect(html).toContain("定位第 3 行");
    expect(html).toContain("门禁：提醒");
    expect(html).toContain("本章还没有提交语义审阅");
  });

  it("offers an audited override only while the gate is blocking", () => {
    const gate = PAYLOAD.gate!;
    const html = renderToStaticMarkup(<ChapterRelationsView
      payload={{ ...PAYLOAD, gate: { ...gate, status: "block", reasons: [{ code: "p1-open", severity: "block", message: "P1 未关" }], overrides: [{ reason: "作者确认", at: "2026-12-08T12:00:00.000Z" }] } }}
      books={BOOKS}
      book="长夜行"
      chapter={3}
      busy={false}
      onSelectBook={NOOP}
      onChapter={NOOP}
      onRefresh={NOOP}
      onOverride={NOOP}
    />);
    expect(html).toContain("门禁：阻止");
    expect(html).toContain("覆盖门禁");
    expect(html).toContain("覆盖原因");
    expect(html).toContain("作者确认");
  });

  it("shows a helpful empty state before loading", () => {
    const html = renderToStaticMarkup(<ChapterRelationsView
      payload={undefined}
      books={BOOKS}
      book="长夜行"
      chapter={3}
      busy={false}
      onSelectBook={NOOP}
      onChapter={NOOP}
      onRefresh={NOOP}
    />);
    expect(html).toContain("选择一本书和章号");
    expect(html).toContain("不写任何文件");
  });
});
