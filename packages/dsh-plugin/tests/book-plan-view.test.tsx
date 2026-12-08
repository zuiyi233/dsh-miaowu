import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BookPlanView } from "../src/client/features/book-plan-feature.js";
import type { BookPlanImpact, BookPlanPayload } from "../src/services/book-plan-contract.js";

const NOOP = (): void => undefined;
const PLAN: BookPlanPayload = {
  schemaVersion: 1,
  builtAt: "2026-12-09T00:00:00.000Z",
  book: "长夜行",
  totals: { chapters: 3, done: 1, ready: 1, blocked: 1 },
  note: "计划只读编译自门禁、伏笔与线索；不自动改写，也不替代作者判断。",
  next: [],
  chapters: [
    { chapter: 1, title: "第1章 雨夜", chapterPath: "长夜行/正文/第1章 雨夜.md", status: "done", gateStatus: "pass", tasks: [], blockers: [] },
    { chapter: 2, title: "第2章 钥匙", chapterPath: "长夜行/正文/第2章 钥匙.md", status: "ready", gateStatus: "warn", tasks: [{ id: "f1", kind: "foreshadow", title: "回收伏笔：铜钥匙", status: "open", detail: "计划第 2 章回收" }], blockers: [] },
    { chapter: 3, title: "第3章 门后", chapterPath: "长夜行/正文/第3章 门后.md", status: "blocked", gateStatus: "block", tasks: [{ id: "g3", kind: "gate", title: "处理门禁阻止项", status: "blocked", detail: "2 项原因" }], blockers: ["处理门禁阻止项"] }
  ]
};
const IMPACT: BookPlanImpact = {
  book: "长夜行",
  chapter: 1,
  note: "影响分析按章节顺序与任务类型估算；正文实际改动范围仍需作者确认。",
  affected: [{ chapter: 2, chapterPath: "长夜行/正文/第2章 钥匙.md", reasons: ["后续章节需重跑门禁", "跨章伏笔回收"] }]
};

describe("BookPlanView", () => {
  it("lists per-chapter tasks and downstream impact", () => {
    const html = renderToStaticMarkup(<BookPlanView plan={PLAN} impact={IMPACT} books={[{ label: "长夜行", path: "长夜行" }]} book="长夜行" busy={false} onBook={NOOP} onRefresh={NOOP} onImpact={NOOP} onExport={NOOP} />);
    expect(html).toContain("完成 1 / 待办 1 / 阻止 1");
    expect(html).toContain("回收伏笔：铜钥匙");
    expect(html).toContain("第 1 章改动影响");
    expect(html).toContain("跨章伏笔回收");
  });

  it("shows guidance before a plan loads", () => {
    const html = renderToStaticMarkup(<BookPlanView plan={undefined} impact={undefined} books={[]} book="" busy={false} onBook={NOOP} onRefresh={NOOP} onImpact={NOOP} onExport={NOOP} />);
    expect(html).toContain("选择一本书");
  });
});
