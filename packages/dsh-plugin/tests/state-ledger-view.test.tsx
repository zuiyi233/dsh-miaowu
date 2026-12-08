import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StateLedgerView } from "../src/client/features/state-ledger-feature.js";
import type { StateLedgerPayload } from "../src/services/state-ledger-contract.js";

const PAYLOAD: StateLedgerPayload = {
  schemaVersion: 1,
  book: "长夜行",
  directory: ".oh-story/state",
  updatedAt: "2026-12-08T12:00:00.000Z",
  totals: { entities: 2, activeEntities: 2, relations: 1, rules: 1, events: 1, staleEvidence: 0 },
  entities: [
    {
      id: "char-linyuan-1234", type: "character", name: "林远", aliases: ["小远"], status: "active",
      firstChapter: 1, fields: { 目标: "找回妹妹" },
      evidence: [{ path: "长夜行/正文/第1章 雨夜.md", line: 3, quote: "林远把铜钥匙按在桌上", status: "current" }],
      source: "model", updatedAt: 1
    },
    {
      id: "char-laoren-5678", type: "character", name: "老人", aliases: [], status: "active",
      fields: {}, evidence: [{ path: "长夜行/正文/第1章 雨夜.md", line: 5, quote: "老人说完就咳嗽起来", status: "moved" }],
      source: "model", updatedAt: 1
    }
  ],
  relations: [{
    id: "rel-1", from: "char-linyuan-1234", to: "char-laoren-5678", kind: "师徒", sinceChapter: 3,
    status: "active", evidence: [], source: "model", updatedAt: 1
  }],
  rules: [{ id: "rule-1", title: "铜钥匙只能开门一次", scope: "world", status: "active", evidence: [], source: "model", updatedAt: 1 }],
  events: [{ id: "evt-1", chapter: 1, storyTime: "雨夜", participants: ["char-linyuan-1234"], summary: "林远拿到铜钥匙", evidence: [], source: "model", updatedAt: 1 }]
};

const NOOP = (): void => undefined;

describe("StateLedgerView", () => {
  it("renders entities, relations, rules and timeline with evidence jumps", () => {
    const html = renderToStaticMarkup(<StateLedgerView
      payload={PAYLOAD}
      books={[{ label: "长夜行", path: "长夜行" }]}
      book="长夜行"
      busy={false}
      onSelectBook={NOOP}
      onRefresh={NOOP}
      onToggleEntity={NOOP}
      onReveal={NOOP}
    />);
    expect(html).toContain("设定台账");
    expect(html).toContain("角色 · 2");
    expect(html).toContain("林远");
    expect(html).toContain("别名：小远");
    expect(html).toContain("目标：找回妹妹");
    expect(html).toContain("定位第 3 行");
    expect(html).toContain("证据已移动");
    expect(html).toContain("师徒");
    expect(html).toContain("铜钥匙只能开门一次");
    expect(html).toContain("林远拿到铜钥匙");
    expect(html).toContain("停用");
  });
});
