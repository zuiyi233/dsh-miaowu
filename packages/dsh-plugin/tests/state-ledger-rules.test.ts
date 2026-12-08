import { describe, expect, it } from "vitest";
import { runStateLedgerRules } from "../src/services/state-ledger-rules.js";
import type { StateEntity, StateLedger } from "../src/services/state-ledger-contract.js";

const CHAPTER_PATH = "长夜行/正文/第5章.md";
const TEXT = "第5章\n\n林远推开门，看见老人站在屋里。\n\n“你终于来了。”老人说。\n\n林远想起老人当年的话。";

function entity(overrides: Partial<StateEntity> & Pick<StateEntity, "id" | "name">): StateEntity {
  return {
    type: "character",
    aliases: [],
    status: "active",
    fields: {},
    evidence: [{ path: "长夜行/正文/第1章.md", line: 2, quote: "老人" }],
    source: "model",
    updatedAt: 1,
    ...overrides
  };
}

function ledger(overrides: Partial<StateLedger> = {}): StateLedger {
  return {
    schemaVersion: 1,
    book: "长夜行",
    entities: [],
    relations: [],
    rules: [],
    events: [],
    updatedAt: "2026-12-08T00:00:00.000Z",
    ...overrides
  };
}

describe("state ledger consistency rules", () => {
  it("flags a dead character who still acts or speaks", () => {
    const result = runStateLedgerRules({
      chapterPath: CHAPTER_PATH,
      chapterText: TEXT,
      ledger: ledger({
        entities: [
          entity({ id: "char-laoren", name: "老人", status: "dead", lastChapter: 3, aliases: ["老者"] })
        ]
      })
    });
    expect(result.findings.map((finding) => finding.rule)).toContain("character-state");
    expect(result.findings[0]).toMatchObject({ level: "P1", subject: "老人" });
    expect(result.findings[0]!.message).toContain("已死亡");
  });

  it("does not flag a dead character only mentioned in recollection", () => {
    const result = runStateLedgerRules({
      chapterPath: CHAPTER_PATH,
      chapterText: "第5章\n\n林远想起老人当年的话。",
      ledger: ledger({ entities: [entity({ id: "char-laoren", name: "老人", status: "dead", lastChapter: 3 })] })
    });
    expect(result.findings).toEqual([]);
  });

  it("skips a paragraph covered by an author exception", () => {
    const result = runStateLedgerRules({
      chapterPath: CHAPTER_PATH,
      chapterText: TEXT,
      ledger: ledger({ entities: [entity({ id: "char-laoren", name: "老人", status: "dead", lastChapter: 3 })] }),
      exceptions: [{
        id: "ex-1",
        chapterPath: CHAPTER_PATH,
        quote: "林远推开门，看见老人站在屋里。",
        reason: "作者确认这是回忆段",
        createdAt: "2026-12-09T00:00:00.000Z"
      }]
    });
    expect(result.findings.filter((finding) => finding.rule === "character-state")).toEqual([]);
  });

  it("produces no P1 findings for a clean chapter", () => {
    const result = runStateLedgerRules({
      chapterPath: CHAPTER_PATH,
      chapterText: TEXT,
      ledger: ledger({
        entities: [entity({ id: "char-linyuan", name: "林远" })],
        relations: [],
        events: [{ id: "evt-1", chapter: 5, participants: ["char-linyuan"], location: "书房", summary: "林远推门", evidence: [], source: "model", updatedAt: 1 }]
      })
    });
    expect(result.findings.filter((finding) => finding.level === "P1")).toEqual([]);
  });

  it("flags alias collisions and conflicting relation kinds", () => {
    const result = runStateLedgerRules({
      chapterPath: CHAPTER_PATH,
      chapterText: "第5章\n\n无事发生。",
      ledger: ledger({
        entities: [
          entity({ id: "char-a", name: "林远", aliases: ["小远"] }),
          entity({ id: "char-b", name: "林小远", aliases: ["小远"] })
        ],
        relations: [
          { id: "rel-1", from: "char-a", to: "char-b", kind: "师徒", status: "active", evidence: [], source: "model", updatedAt: 1 },
          { id: "rel-2", from: "char-a", to: "char-b", kind: "敌对", status: "active", evidence: [], source: "model", updatedAt: 1 }
        ]
      })
    });
    expect(result.findings.some((finding) => finding.rule === "ledger-alias")).toBe(true);
    expect(result.findings.some((finding) => finding.rule === "ledger-relation")).toBe(true);
  });

  it("flags a character registered in two locations in the same chapter", () => {
    const result = runStateLedgerRules({
      chapterPath: CHAPTER_PATH,
      chapterText: "第5章\n\n无事发生。",
      ledger: ledger({
        entities: [entity({ id: "char-linyuan", name: "林远" })],
        events: [
          { id: "evt-a", chapter: 5, participants: ["char-linyuan"], location: "书房", summary: "林远在书房", evidence: [], source: "model", updatedAt: 1 },
          { id: "evt-b", chapter: 5, participants: ["char-linyuan"], location: "码头", summary: "林远在码头", evidence: [], source: "model", updatedAt: 1 }
        ]
      })
    });
    expect(result.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "character-location", level: "P2", subject: "林远" })
    ]));
  });

  it("flags an event after a participant's death chapter", () => {
    const result = runStateLedgerRules({
      chapterPath: CHAPTER_PATH,
      chapterText: "第5章\n\n无事发生。",
      ledger: ledger({
        entities: [entity({ id: "char-laoren", name: "老人", status: "dead", lastChapter: 3 })],
        events: [{
          id: "evt-1", chapter: 5, participants: ["char-laoren"], summary: "老人再次出现",
          evidence: [{ path: CHAPTER_PATH, line: 3, quote: "老人站在屋里" }], source: "model", updatedAt: 1
        }]
      })
    });
    expect(result.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ rule: "ledger-timeline", level: "P2", subject: "老人" })
    ]));
  });
});
