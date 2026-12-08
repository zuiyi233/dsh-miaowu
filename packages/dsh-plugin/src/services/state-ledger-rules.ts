/**
 * 台账驱动的确定性一致性规则。
 *
 * 只报台账与正文能直接对照的冲突：已死亡/失踪角色仍出场、同一章内角色被登记在两个地点、
 * 同一对实体关系类型冲突、事件发生在角色死亡之后、别名同时指向多个实体。台账没有的事实不猜；
 * “正文违反 active 规则”依赖语义判断，交语义审阅，不用关键词冒充。
 */
import { createHash } from "node:crypto";
import type { ConsistencyEvidence, ConsistencyException, ConsistencyFinding } from "./consistency-contract.js";
import type { StateEntity, StateLedger } from "./state-ledger-contract.js";

export interface StateLedgerRuleInput {
  readonly chapterPath: string;
  readonly chapterText: string;
  readonly ledger: StateLedger;
  readonly exceptions?: readonly ConsistencyException[] | undefined;
}

export interface StateLedgerRuleOutput {
  readonly findings: readonly ConsistencyFinding[];
  readonly skipped: readonly string[];
}

interface Paragraph {
  readonly line: number;
  readonly text: string;
}

const DEAD_STATUSES = new Set(["dead", "missing", "sealed"]);
const SUPPRESS = /回忆|梦|想起|记得|当年|以前|曾|遗体|尸体|墓碑|画像|提到|如果|假如|传闻|据说|遗书|墓前|灵位/u;
const ACTION = /[“”「」]|说|问|答|喊|叫|笑|哭|看|走|站|坐|拿|握|推|转头|点头|摇头|沉默|开口|道|来|到|发现|找|见|望|听|转身|抬头/u;

function compact(value: string): string {
  return value.replace(/\s+/gu, "");
}

function paragraphsOf(text: string): Paragraph[] {
  const out: Paragraph[] = [];
  let start = 0;
  let lines: string[] = [];
  const flush = (): void => {
    if (lines.length > 0) out.push({ line: start, text: lines.join("\n") });
    lines = [];
  };
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line.trim() === "") {
      flush();
      start = index + 2;
      continue;
    }
    if (lines.length === 0) start = index + 1;
    lines.push(line);
  }
  flush();
  return out;
}

function findingId(rule: string, chapterPath: string, subject: string): string {
  return `${rule}:${createHash("sha256").update(`${rule}\u0000${chapterPath}\u0000${subject}`).digest("hex").slice(0, 16)}`;
}

function evidenceOf(entity: StateEntity): ConsistencyEvidence | undefined {
  const first = entity.evidence[0];
  return first === undefined ? undefined : { path: first.path, line: first.line, text: first.quote };
}

function namesOf(entity: StateEntity): string[] {
  return [entity.name, ...entity.aliases].map((name) => name.trim()).filter((name) => name.length >= 2);
}

function characterState(
  ledger: StateLedger,
  chapterPath: string,
  text: string,
  exceptions: readonly ConsistencyException[]
): ConsistencyFinding[] {
  const paragraphs = paragraphsOf(text);
  const findings: ConsistencyFinding[] = [];
  for (const entity of ledger.entities) {
    if (entity.type !== "character" || !DEAD_STATUSES.has(entity.status) || entity.status === "archived") continue;
    const names = namesOf(entity);
    const excused = exceptions.some((exception) =>
      exception.chapterPath === chapterPath
      && paragraphs.some((paragraph) => paragraph.text.includes(exception.quote) && names.some((name) => paragraph.text.includes(name))));
    if (excused) continue;
    for (const paragraph of paragraphs) {
      if (SUPPRESS.test(paragraph.text) || !ACTION.test(paragraph.text)) continue;
      if (exceptions.some((exception) => exception.chapterPath === chapterPath && paragraph.text.includes(exception.quote))) continue;
      if (!names.some((name) => paragraph.text.includes(name))) continue;
      const evidence: ConsistencyEvidence[] = [{ path: chapterPath, line: paragraph.line, text: paragraph.text.slice(0, 200) }];
      const origin = evidenceOf(entity);
      if (origin !== undefined) evidence.push(origin);
      findings.push({
        id: findingId("character-state", chapterPath, `${entity.id}:${String(paragraph.line)}`),
        rule: "character-state",
        level: "P1",
        subject: entity.name,
        message: `${entity.status === "dead" ? "已死亡" : entity.status === "missing" ? "已失踪" : "已封印"}角色「${entity.name}」在本章仍有行动或对白。`,
        evidence
      });
      break;
    }
  }
  return findings;
}

function chapterNumberOf(path: string): number | null {
  const match = path.match(/第\s*(\d+)\s*章/u);
  return match === null ? null : Number(match[1]);
}

function characterLocation(ledger: StateLedger, chapterPath: string): ConsistencyFinding[] {
  const chapter = chapterNumberOf(chapterPath);
  if (chapter === null) return [];
  const entityById = new Map(ledger.entities.map((entity) => [entity.id, entity]));
  const byCharacter = new Map<string, { name: string; locations: Map<string, typeof ledger.events[number]> }>();
  for (const event of ledger.events) {
    if (event.chapter !== chapter || event.location === undefined || event.location.trim() === "") continue;
    for (const participant of event.participants) {
      const entity = entityById.get(participant);
      if (entity === undefined || entity.type !== "character") continue;
      const entry = byCharacter.get(entity.id) ?? { name: entity.name, locations: new Map() };
      if (!entry.locations.has(event.location)) entry.locations.set(event.location, event);
      byCharacter.set(entity.id, entry);
    }
  }
  const findings: ConsistencyFinding[] = [];
  for (const [id, entry] of byCharacter) {
    if (entry.locations.size <= 1) continue;
    const locations = [...entry.locations.keys()];
    findings.push({
      id: findingId("character-location", chapterPath, id),
      rule: "character-location",
      level: "P2",
      subject: entry.name,
      message: `同一章内「${entry.name}」被登记在 ${String(locations.length)} 个地点：${locations.join("、")}。`,
      evidence: [...entry.locations.values()].slice(0, 4).flatMap((event) =>
        event.evidence.map((item) => ({ path: item.path, line: item.line, text: item.quote })))
    });
  }
  return findings;
}

function aliasConflicts(ledger: StateLedger, chapterPath: string): ConsistencyFinding[] {
  const owners = new Map<string, StateEntity[]>();
  for (const entity of ledger.entities) {
    if (entity.status === "archived") continue;
    for (const name of namesOf(entity)) {
      const key = compact(name);
      const list = owners.get(key) ?? [];
      if (!list.some((item) => item.id === entity.id)) list.push(entity);
      owners.set(key, list);
    }
  }
  const findings: ConsistencyFinding[] = [];
  for (const [alias, list] of owners) {
    if (list.length <= 1) continue;
    findings.push({
      id: findingId("ledger-alias", chapterPath, alias),
      rule: "ledger-alias",
      level: "P2",
      subject: alias,
      message: `「${alias}」同时指向 ${String(list.length)} 个实体：${list.map((entity) => entity.name).join("、")}。`,
      evidence: list.flatMap((entity) => {
        const origin = evidenceOf(entity);
        return origin === undefined ? [] : [origin];
      })
    });
  }
  return findings;
}

function relationConflicts(ledger: StateLedger, chapterPath: string): ConsistencyFinding[] {
  const byPair = new Map<string, { kinds: Set<string>; evidence: ConsistencyEvidence[] }>();
  const findings: ConsistencyFinding[] = [];
  for (const relation of ledger.relations) {
    if (relation.status === "broken") continue;
    if (relation.from === relation.to) {
      findings.push({
        id: findingId("ledger-relation", chapterPath, relation.id),
        rule: "ledger-relation",
        level: "P2",
        subject: relation.id,
        message: `关系「${relation.kind}」的两端是同一个实体。`,
        evidence: relation.evidence.map((entry) => ({ path: entry.path, line: entry.line, text: entry.quote }))
      });
      continue;
    }
    const key = [relation.from, relation.to].sort().join("|");
    const entry = byPair.get(key) ?? { kinds: new Set<string>(), evidence: [] };
    entry.kinds.add(relation.kind);
    entry.evidence.push(...relation.evidence.map((item) => ({ path: item.path, line: item.line, text: item.quote })));
    byPair.set(key, entry);
  }
  for (const [key, entry] of byPair) {
    if (entry.kinds.size <= 1) continue;
    findings.push({
      id: findingId("ledger-relation", chapterPath, key),
      rule: "ledger-relation",
      level: "P2",
      subject: key,
      message: `同一对实体登记了冲突关系：${[...entry.kinds].join("、")}。`,
      evidence: entry.evidence.slice(0, 6)
    });
  }
  return findings;
}

function timelineConflicts(ledger: StateLedger, chapterPath: string): ConsistencyFinding[] {
  const entityById = new Map(ledger.entities.map((entity) => [entity.id, entity]));
  const findings: ConsistencyFinding[] = [];
  for (const event of ledger.events) {
    for (const participant of event.participants) {
      const entity = entityById.get(participant);
      if (entity === undefined || entity.status !== "dead" || entity.lastChapter === undefined) continue;
      if (event.chapter <= entity.lastChapter) continue;
      findings.push({
        id: findingId("ledger-timeline", chapterPath, `${event.id}:${participant}`),
        rule: "ledger-timeline",
        level: "P2",
        subject: entity.name,
        message: `事件「${event.summary}」发生在第 ${String(event.chapter)} 章，但「${entity.name}」在第 ${String(entity.lastChapter)} 章已死亡。`,
        evidence: event.evidence.map((entry) => ({ path: entry.path, line: entry.line, text: entry.quote }))
      });
    }
  }
  return findings;
}

export function runStateLedgerRules(input: StateLedgerRuleInput): StateLedgerRuleOutput {
  const { ledger } = input;
  if (ledger.entities.length === 0 && ledger.relations.length === 0 && ledger.events.length === 0) {
    return { findings: [], skipped: ["没有设定台账，跳过台账一致性规则。"] };
  }
  return {
    findings: [
      ...characterState(ledger, input.chapterPath, input.chapterText, input.exceptions ?? []),
      ...characterLocation(ledger, input.chapterPath),
      ...aliasConflicts(ledger, input.chapterPath),
      ...relationConflicts(ledger, input.chapterPath),
      ...timelineConflicts(ledger, input.chapterPath)
    ],
    skipped: ["规则违反（active 规则被无例外绕过）依赖语义判断，由语义审阅覆盖；台账规则不猜。"]
  };
}
