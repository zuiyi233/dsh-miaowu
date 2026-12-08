import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BenchmarkListPayload } from "../src/services/benchmark-contract.js";
import { BenchmarkView } from "../src/client/features/benchmark-feature.js";

const PAYLOAD: BenchmarkListPayload = {
  schemaVersion: 1,
  directory: ".oh-story/benchmark",
  cards: [
    {
      slug: "新书",
      main: "参考书",
      secondary: ["同质书"],
      preset: "balanced",
      books: [
        { name: "参考书", status: "eligible", total: 81, genre: "都市异能", gates: [], complement: null },
        { name: "同质书", status: "eligible", total: 70, genre: "都市异能", gates: [], complement: 42 },
        { name: "半成品", status: "excluded", total: 0, genre: "仙侠", gates: [{ code: "incomplete", detail: "已完成 1 个阶段" }], complement: null }
      ],
      warnings: ["副对标只找到 1 本"],
      cardPath: ".oh-story/benchmark/新书/基准卡.md",
      cardText: "# 对标基准卡：新书\n\n主对标书：参考书"
    }
  ],
  skipped: [{ slug: "旧卡", reason: "推荐.json schemaVersion 不匹配（2）" }]
};

const NOOP = (): void => undefined;

describe("BenchmarkView", () => {
  it("renders the main pick, candidates, warnings and card text", () => {
    const html = renderToStaticMarkup(<BenchmarkView
      payload={PAYLOAD}
      selectedSlug="新书"
      busy={false}
      onRefresh={NOOP}
      onSelect={NOOP}
      onReveal={NOOP}
    />);
    expect(html).toContain("主对标：参考书");
    expect(html).toContain("副：同质书");
    expect(html).toContain("副对标只找到 1 本");
    expect(html).toContain("已完成 1 个阶段");
    expect(html).toContain("与主对标差异 42%");
    expect(html).toContain("打开基准卡");
    expect(html).toContain("对标基准卡：新书");
    expect(html).toContain("schemaVersion 不匹配");
  });

  it("shows an empty state before the first /benchmark run", () => {
    const html = renderToStaticMarkup(<BenchmarkView
      payload={{ schemaVersion: 1, directory: ".oh-story/benchmark", cards: [], skipped: [] }}
      selectedSlug={undefined}
      busy={false}
      onRefresh={NOOP}
      onSelect={NOOP}
    />);
    expect(html).toContain("还没有对标基准卡");
    expect(html).toContain("/benchmark");
  });

  it("surfaces an error without dropping the last payload", () => {
    const html = renderToStaticMarkup(<BenchmarkView
      payload={PAYLOAD}
      selectedSlug="新书"
      busy={false}
      error="读取对标基准卡失败。"
      onRefresh={NOOP}
      onSelect={NOOP}
    />);
    expect(html).toContain("读取对标基准卡失败。");
    expect(html).toContain("参考书");
  });
});
