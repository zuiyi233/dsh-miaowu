import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeliveryView } from "../src/client/features/delivery-feature.js";
import type { DeliveryFormatCheck } from "../src/services/delivery-contract.js";

const NOOP = (): void => undefined;

const CHECK: DeliveryFormatCheck = {
  schemaVersion: 1,
  platform: "qidian",
  platformLabel: "起点",
  book: "长夜行",
  status: "fail",
  chapters: 2,
  totalChars: 3200,
  items: [
    { code: "chapter-gap", status: "fail", message: "章号不连续：第 1 章后是第 3 章。" },
    { code: "chapter-short", status: "warn", message: "本章 900 字，低于 1500 字建议值。", chapter: "第3章 跳章" }
  ]
};

describe("DeliveryView", () => {
  it("shows format checks and exported artifacts", () => {
    const html = renderToStaticMarkup(<DeliveryView
      books={["长夜行"]}
      book="长夜行"
      format="epub"
      platform="qidian"
      cover="封面.png"
      busy={false}
      check={CHECK}
      exported={{ schemaVersion: 1, book: "长夜行", format: "epub", path: "长夜行/发布/长夜行-epub.epub", bytes: 4096, chapters: 2, check: CHECK }}
      onBook={NOOP}
      onFormat={NOOP}
      onPlatform={NOOP}
      onCover={NOOP}
      onCheck={NOOP}
      onExport={NOOP}
    />);
    expect(html).toContain("发布交付");
    expect(html).toContain("已导出");
    expect(html).toContain("长夜行/发布/长夜行-epub.epub");
    expect(html).toContain("起点 · 失败");
    expect(html).toContain("章号不连续");
    expect(html).toContain("第3章 跳章");
    expect(html).toContain("封面（可选");
  });

  it("shows guidance before the first check", () => {
    const html = renderToStaticMarkup(<DeliveryView
      books={[]}
      book=""
      format="txt"
      platform="fanqie"
      cover=""
      busy={false}
      onBook={NOOP}
      onFormat={NOOP}
      onPlatform={NOOP}
      onCover={NOOP}
      onCheck={NOOP}
      onExport={NOOP}
    />);
    expect(html).toContain("先格式检查再导出");
    expect(html).toContain("不覆盖已有文件");
  });
});
