/**
 * 一致性规则 v1：确定性纯文本检查，不调用 LLM，低误报优先。
 *
 * 三类规则：
 * - alias-ambiguity（P2）：设定别名同时映射多个实体 / 撞另一个 canonical 名；
 * - location-conflict（P2）：追踪角色位置与本章明确移动/身处句冲突；
 * - premature-reveal（P1）：追踪计划在第 N 章才揭示的事实，本章已出现原文。
 *
 * 关系冲突（relation-conflict）暂不实现：设定关系抽取多为表格/自然语言，
 * 反向关系（师徒/父子/敌对）缺少可靠的“相反关系”判定，做出来只会制造假阳性。
 */
import { createHash } from "node:crypto";
import {
  CONSISTENCY_MAX_FINDINGS_PER_RULE,
  type ConsistencyEvidence,
  type ConsistencyFinding,
  type ConsistencyLevel,
  type ConsistencyRule
} from "./consistency-contract.js";
import type { ConsistencyBookIndex } from "./consistency-index.js";

export interface ConsistencyRuleInput {
  readonly chapterPath: string;
  readonly chapterText: string;
  readonly chapterOrdinal: number | null;
  readonly index: ConsistencyBookIndex;
}

export interface ConsistencyRuleOutput {
  readonly findings: readonly ConsistencyFinding[];
  readonly skipped: readonly string[];
}

interface Line {
  readonly text: string;
  readonly line: number;
}

interface Paragraph {
  readonly startLine: number;
  readonly endLine: number;
  readonly text: string;
}

const MIN_REVEAL_WINDOW = 8;
const MIN_REVEAL_MEANINGFUL = 6;
const MAX_EVIDENCE_TEXT = 160;
// 地点语境抑制：回忆、梦境、过去、计划与明确的离开/前往都不算“本章身处”。
const LOCATION_SUPPRESS = /回忆|想起|记得|梦见|梦到|梦境|梦|曾|以前|过去|原本|原定|计划|打算|将要|未来|想象|如果|离开|前往|说过|提到|当年|那时|小时候/u;
const LOCATION_VERB = /(?:正|仍|已|就|刚|刚刚)?(?:在|身处|待在|留在|站在|位于|住在|来到|抵达|赶到|回到|前往|走进|步入|奔赴)(?:了)?/u;
const MEANINGFUL_CHAR = /[\p{L}\p{N}]/gu;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function linesOf(text: string): Line[] {
  return text.split(/\r?\n/u).map((line, index) => ({ text: line, line: index + 1 }));
}

function paragraphsOf(lines: readonly Line[]): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let start: number | undefined;
  let parts: string[] = [];
  const flush = (): void => {
    if (start === undefined) return;
    paragraphs.push({ startLine: start, endLine: start + parts.length - 1, text: parts.join("\n") });
    start = undefined;
    parts = [];
  };
  for (const line of lines) {
    if (line.text.trim() === "") {
      flush();
      continue;
    }
    start ??= line.line;
    parts.push(line.text);
  }
  flush();
  return paragraphs;
}

function paragraphFor(paragraphs: readonly Paragraph[], line: number): Paragraph | undefined {
  return paragraphs.find((paragraph) => paragraph.startLine <= line && line <= paragraph.endLine);
}

function findingId(rule: ConsistencyRule, chapterPath: string, subject: string): string {
  const digest = createHash("sha256")
    .update(`${rule}\u0000${chapterPath}\u0000${subject}`, "utf8")
    .digest("hex")
    .slice(0, 16);
  return `${rule}:${digest}`;
}

function evidenceText(text: string): string {
  return text.trim().slice(0, MAX_EVIDENCE_TEXT);
}

function dedupeEvidence(evidence: readonly ConsistencyEvidence[]): ConsistencyEvidence[] {
  const seen = new Set<string>();
  const result: ConsistencyEvidence[] = [];
  for (const item of evidence) {
    if (item.path === "" || item.line < 1) continue;
    const key = `${item.path}:${String(item.line)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function containsCanonicalOutsideAlias(paragraph: string, canonical: string, alias: string): boolean {
  const aliasStarts: number[] = [];
  let aliasIndex = paragraph.indexOf(alias);
  while (aliasIndex >= 0) {
    aliasStarts.push(aliasIndex);
    aliasIndex = paragraph.indexOf(alias, aliasIndex + 1);
  }
  let index = paragraph.indexOf(canonical);
  while (index >= 0) {
    const overlapsAlias = aliasStarts.some((start) => index < start + alias.length && start < index + canonical.length);
    if (!overlapsAlias) return true;
    index = paragraph.indexOf(canonical, index + 1);
  }
  return false;
}

interface Collector {
  readonly findings: ConsistencyFinding[];
  readonly add: (
    rule: ConsistencyRule,
    level: ConsistencyLevel,
    subject: string,
    message: string,
    evidence: readonly ConsistencyEvidence[]
  ) => void;
}

function createCollector(chapterPath: string, skipped: string[]): Collector {
  const findings: ConsistencyFinding[] = [];
  const truncated = new Set<ConsistencyRule>();
  return {
    findings,
    add: (rule, level, subject, message, evidence) => {
      const perRule = findings.filter((finding) => finding.rule === rule).length;
      if (perRule >= CONSISTENCY_MAX_FINDINGS_PER_RULE) {
        if (!truncated.has(rule)) {
          truncated.add(rule);
          skipped.push(`规则 ${rule} 命中超过 ${String(CONSISTENCY_MAX_FINDINGS_PER_RULE)} 条，已截断。`);
        }
        return;
      }
      findings.push({
        id: findingId(rule, chapterPath, subject),
        rule,
        level,
        subject,
        message,
        evidence: dedupeEvidence(evidence)
      });
    }
  };
}

function runAliasRule(input: ConsistencyRuleInput, collector: Collector): void {
  const lines = linesOf(input.chapterText);
  const paragraphs = paragraphsOf(lines);
  for (const alias of input.index.aliases) {
    if (!alias.ambiguous || alias.owners.length < 2) continue;
    const owners = alias.owners.map((owner) => owner.name);
    for (const line of lines) {
      let index = line.text.indexOf(alias.alias);
      let reported = false;
      while (index >= 0) {
        const paragraph = paragraphFor(paragraphs, line.line);
        const disambiguated = paragraph !== undefined
          && owners.some((owner) => containsCanonicalOutsideAlias(paragraph.text, owner, alias.alias));
        if (!disambiguated) {
          const ownerEvidence = alias.owners.flatMap((owner) => owner.evidence.slice(0, 1));
          collector.add(
            "alias-ambiguity",
            "P2",
            alias.alias,
            `别名「${alias.alias}」在设定中同时指向 ${owners.join("、")}，本章出现时没有写出全名，无法消歧。`,
            [
              { path: input.chapterPath, line: line.line, text: evidenceText(line.text) },
              ...alias.evidence.slice(0, 1),
              ...ownerEvidence.slice(0, 3)
            ]
          );
          reported = true;
          break;
        }
        index = line.text.indexOf(alias.alias, index + 1);
      }
      if (reported) break;
    }
  }
}

interface LocationPattern {
  readonly name: string;
  readonly pattern: RegExp;
}

function locationPatterns(characterName: string, locations: readonly { name: string }[]): LocationPattern[] {
  const name = escapeRegExp(characterName);
  return locations.map((location) => ({
    name: location.name,
    pattern: new RegExp(`${name}${LOCATION_VERB.source}${escapeRegExp(location.name)}`, "u")
  }));
}

function runLocationRule(input: ConsistencyRuleInput, collector: Collector): void {
  const tracking = input.index.tracking;
  if (tracking === null) return;
  const located = tracking.characters.filter((character) => character.location !== undefined);
  if (located.length === 0) return;
  if (input.index.locations.length === 0) {
    return;
  }
  const lines = linesOf(input.chapterText);
  for (const character of located) {
    const current = character.location;
    if (current === undefined) continue;
    const patterns = locationPatterns(
      character.name,
      input.index.locations.filter((location) => location.name !== current
        && !location.name.includes(current)
        && !current.includes(location.name))
    );
    let matched: { line: Line; locationName: string } | undefined;
    for (const line of lines) {
      if (!line.text.includes(character.name)) continue;
      if (LOCATION_SUPPRESS.test(line.text)) continue;
      // 同一句同时提到追踪地点（如“从文工团来到医院”）视为场景转换，不做冲突。
      if (line.text.includes(current)) continue;
      for (const pattern of patterns) {
        if (!pattern.pattern.test(line.text)) continue;
        matched = { line, locationName: pattern.name };
        break;
      }
      if (matched !== undefined) break;
    }
    if (matched === undefined) continue;
    const settingEvidence = input.index.locations.find((location) => location.name === matched.locationName)?.evidence[0];
    collector.add(
      "location-conflict",
      "P2",
      character.name,
      `追踪记录「${character.name}」当前位于「${current}」，本章却写到「${matched.locationName}」。若已发生场景转换，请更新 追踪/_tracking-state.json。`,
      [
        { path: input.chapterPath, line: matched.line.line, text: evidenceText(matched.line.text) },
        { path: tracking.path, line: character.locationLine },
        ...(settingEvidence === undefined ? [] : [settingEvidence])
      ]
    );
  }
}

function meaningfulCount(text: string): number {
  return [...text.matchAll(MEANINGFUL_CHAR)].length;
}

/** 在本章逐行找 objective_fact 的 8 字连续原文；跨行不算连续。 */
function findRevealWindow(lines: readonly Line[], fact: string): { line: Line; window: string } | undefined {
  const compactFact = fact.replace(/\s+/gu, "");
  if (compactFact.length < MIN_REVEAL_WINDOW) return undefined;
  const compactLines = lines.map((line) => ({ line, compact: line.text.replace(/\s+/gu, "") }));
  for (let index = 0; index + MIN_REVEAL_WINDOW <= compactFact.length; index += 1) {
    const window = compactFact.slice(index, index + MIN_REVEAL_WINDOW);
    if (meaningfulCount(window) < MIN_REVEAL_MEANINGFUL) continue;
    const hit = compactLines.find((item) => item.compact.includes(window));
    if (hit !== undefined) return { line: hit.line, window };
  }
  return undefined;
}

function runPrematureRevealRule(input: ConsistencyRuleInput, collector: Collector, skipped: string[]): void {
  const tracking = input.index.tracking;
  if (tracking === null) return;
  const pending = tracking.events.filter((event) => event.revealChapter !== null);
  if (pending.length === 0) return;
  if (input.chapterOrdinal === null) {
    skipped.push("章节文件名没有章序号，提前揭示检查已跳过。");
    return;
  }
  const lines = linesOf(input.chapterText);
  for (const event of tracking.events) {
    if (event.revealChapter === null || event.revealChapter <= input.chapterOrdinal) continue;
    const hit = findRevealWindow(lines, event.objectiveFact);
    if (hit === undefined) continue;
    const summary = event.objectiveFact.length > 40
      ? `${event.objectiveFact.slice(0, 40)}…`
      : event.objectiveFact;
    collector.add(
      "premature-reveal",
      "P1",
      event.id,
      `追踪计划在第 ${String(event.revealChapter)} 章才揭示「${summary}」，本章（第 ${String(input.chapterOrdinal)} 章）已出现原文「${hit.window}」。`,
      [
        { path: input.chapterPath, line: hit.line.line, text: evidenceText(hit.line.text) },
        { path: tracking.path, line: event.factLine }
      ]
    );
  }
}

export function runConsistencyRules(input: ConsistencyRuleInput): ConsistencyRuleOutput {
  const skipped: string[] = [];
  const collector = createCollector(input.chapterPath, skipped);
  runAliasRule(input, collector);
  runLocationRule(input, collector);
  runPrematureRevealRule(input, collector, skipped);
  const findings = [...collector.findings].sort((left, right) => {
    if (left.level !== right.level) return left.level === "P1" ? -1 : 1;
    if (left.rule !== right.rule) return left.rule.localeCompare(right.rule);
    return left.id.localeCompare(right.id);
  });
  return { findings, skipped };
}
