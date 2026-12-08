import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CreativeIndexPayload } from "../src/services/creative-index-contract.js";
import { CreativeIndexView } from "../src/client/features/creative-index-feature.js";

const PAYLOAD: CreativeIndexPayload = {
  schemaVersion: 1,
  builtAt: "2026-12-08T10:00:00.000Z",
  books: [
    {
      name: "长夜行",
      layout: "library",
      chapters: 12,
      latestChapter: "第12章 归途.md",
      stagesCompleted: 6,
      stagesTotal: 6,
      quality: { score: 92, modelScore: 80, source: "model" },
      benchmark: { slug: "新书", role: "main", stale: true },
      trackingLastCommitted: 10,
      foreshadows: { planned: 1, planted: 2, resolved: 0 },
      semanticOpen: 2,
      pipeline: { chapterPath: "拆文库/长夜行/正文/第12章 归途.md", open: 2, total: 5 },
      gateStatus: "block",
      gateReasons: 2,
      autoReview: { chapterPath: "拆文库/长夜行/正文/第12章 归途.md", chars: 3000, pendingForeshadows: 1, consistencyFindings: 0 }
    },
    {
      name: "新书样本",
      layout: "workspace",
      chapters: 0,
      latestChapter: null,
      stagesCompleted: 0,
      stagesTotal: 0,
      quality: null,
      benchmark: null,
      trackingLastCommitted: null,
      foreshadows: { planned: 0, planted: 0, resolved: 0 },
      semanticOpen: 0,
      pipeline: null,
      gateStatus: "unknown",
      gateReasons: 0,
      autoReview: null
    }
  ],
  totals: { books: 2, chapters: 12, openReviews: 2 },
  warnings: ["对标推荐损坏：x"]
};

const NOOP = (): void => undefined;

describe("CreativeIndexView", () => {
  it("shows stage, quality, benchmark, tracking and open reviews per book", () => {
    const html = renderToStaticMarkup(<CreativeIndexView payload={PAYLOAD} busy={false} onRefresh={NOOP} onReveal={NOOP} />);
    expect(html).toContain("创作总览");
    expect(html).toContain("长夜行");
    expect(html).toContain("6/6");
    expect(html).toContain("92 语义");
    expect(html).toContain("主对标（过期）");
    expect(html).toContain("第 10 章");
    expect(html).toContain("2/5");
    expect(html).toContain("收尾链");
    expect(html).toContain("阻止");
    expect(html).toContain("对标推荐损坏");
  });

  it("shows an empty state when no book is found", () => {
    const html = renderToStaticMarkup(<CreativeIndexView
      payload={{ schemaVersion: 1, builtAt: "x", books: [], totals: { books: 0, chapters: 0, openReviews: 0 }, warnings: [] }}
      busy={false}
      onRefresh={NOOP}
    />);
    expect(html).toContain("还没有可汇总的书");
  });
});
