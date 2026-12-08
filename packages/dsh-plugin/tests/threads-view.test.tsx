import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThreadsView } from "../src/client/features/threads-feature.js";
import type { ThreadsPayload } from "../src/services/threads-contract.js";

const PAYLOAD: ThreadsPayload = {
  schemaVersion: 1,
  directory: ".oh-story",
  totals: { open: 2, closed: 1, abandoned: 0 },
  items: [
    {
      id: "thread-1",
      title: "钥匙的来历",
      type: "info",
      status: "open",
      book: "长夜行",
      openedChapter: "第1章 雨夜",
      plannedCloseChapter: "第10章",
      description: "老人知道但没有说完",
      evidence: [{ path: "长夜行/正文/第1章 雨夜.md", line: 5, quote: "钥匙的来历，你迟早要知道" }],
      importance: 4,
      source: "model",
      createdAt: 1,
      updatedAt: 2
    },
    {
      id: "foreshadow:F1",
      title: "F1 铜钥匙",
      type: "suspense",
      status: "open",
      evidence: [{ path: "长夜行/正文/第1章 雨夜.md", line: 3, quote: "" }],
      importance: 3,
      source: "foreshadow",
      createdAt: 1,
      updatedAt: 2,
      readOnly: true
    },
    {
      id: "thread-2",
      title: "旧王印",
      type: "emotion",
      status: "closed",
      evidence: [],
      importance: 2,
      source: "manual",
      createdAt: 1,
      updatedAt: 2
    }
  ]
};

const NOOP = (): void => undefined;

describe("ThreadsView", () => {
  it("groups open threads and only lets model threads be closed", () => {
    const html = renderToStaticMarkup(<ThreadsView
      payload={PAYLOAD}
      busy={false}
      filter="open"
      onFilter={NOOP}
      onRefresh={NOOP}
      onClose={NOOP}
      onReveal={NOOP}
    />);
    expect(html).toContain("信息");
    expect(html).toContain("钥匙的来历");
    expect(html).toContain("起于 第1章 雨夜");
    expect(html).toContain("计划 第10章 回收");
    expect(html).toContain("伏笔投影");
    expect(html).toContain("定位第 5 行");
    expect(html).toContain("关闭线索");
    expect(html.match(/关闭线索/gu)).toHaveLength(1);
    expect(html).not.toContain("旧王印");
  });

  it("shows closed threads under the closed filter", () => {
    const html = renderToStaticMarkup(<ThreadsView
      payload={PAYLOAD}
      busy={false}
      filter="closed"
      onFilter={NOOP}
      onRefresh={NOOP}
      onClose={NOOP}
      onReveal={NOOP}
    />);
    expect(html).toContain("旧王印");
    expect(html).toContain("已关闭");
  });
});
