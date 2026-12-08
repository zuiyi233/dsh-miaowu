import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RevisionsView } from "../src/client/features/revisions-feature.js";
import type { RevisionBranchSummary, RevisionMergePreview } from "../src/services/revisions-contract.js";

const NOOP = (): void => undefined;
const BRANCHES: readonly RevisionBranchSummary[] = [
  { name: "line-a", status: "open", createdAt: "2026-12-09T00:00:00.000Z", updatedAt: "2026-12-09T01:00:00.000Z", files: 2 },
  { name: "line-b", status: "merged", createdAt: "2026-12-09T00:00:00.000Z", updatedAt: "2026-12-09T01:00:00.000Z", files: 1 }
];
const PREVIEW: RevisionMergePreview = {
  book: "长夜行",
  branch: "line-a",
  result: "conflict",
  clean: [{ path: "长夜行/正文/第1章.md", base: "a", text: "b" }],
  unchanged: [],
  conflicts: [{ path: "长夜行/正文/第2章.md", base: "a", main: "m", branch: "b" }]
};

function render(overrides: Partial<ComponentProps<typeof RevisionsView>> = {}): string {
  return renderToStaticMarkup(<RevisionsView
    branches={BRANCHES}
    preview={PREVIEW}
    choices={{ "长夜行/正文/第2章.md": "main" }}
    books={[{ label: "长夜行", path: "长夜行" }]}
    book="长夜行"
    selected="line-a"
    name=""
    busy={false}
    onBook={NOOP}
    onName={NOOP}
    onSelect={NOOP}
    onRefresh={NOOP}
    onCreate={NOOP}
    onPreview={NOOP}
    onChoice={NOOP}
    onApply={NOOP}
    onAbandon={NOOP}
    {...overrides}
  />);
}

describe("RevisionsView", () => {
  it("shows branches, merge preview and conflict choices", () => {
    const html = render();
    expect(html).toContain("line-a");
    expect(html).toContain("已合并");
    expect(html).toContain("可直接合并 1 / 冲突 1");
    expect(html).toContain("保留主稿");
    expect(html).toContain("使用分支稿");
  });

  it("shows the empty state before branches exist", () => {
    const html = render({ branches: [], preview: undefined, selected: "" });
    expect(html).toContain("还没有分支");
  });
});
