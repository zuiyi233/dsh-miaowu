/**
 * 纵深:sidecar 派生纯函数——Markdown 报告渲染、重解析 diff、覆盖率概要。
 * 无 IO(证据以 path:line 锚定,与面板证据按钮同口径,人读可直接打开);
 * 只 import type 自 analysis.ts(类型擦除,无运行时循环)。
 * 报告空节输出「（无记录）」占位,保持四节结构稳定,便于下游(如 skill)按标题解析。
 */
import type { AnalysisRelation, BookSidecar } from "./analysis.js";

interface EvidenceLike {
  readonly path: string;
  readonly line: number;
}

/** 证据锚点:首条 path:line;无证据时为空串。 */
function anchor(evidence: readonly EvidenceLike[]): string {
  const first = evidence[0];
  return first === undefined ? "" : ` — ${first.path}:${String(first.line)}`;
}

/** 表格单元格内的证据锚点(不含前置空格分隔)。 */
function cellAnchor(evidence: readonly EvidenceLike[]): string {
  const first = evidence[0];
  return first === undefined ? "" : ` ${first.path}:${String(first.line)}`;
}

function entityLines(sidecar: BookSidecar): string[] {
  if (sidecar.entities.length === 0) return ["（无记录）", ""];
  const lines = sidecar.entities.map((entity) => {
    const aliases = entity.aliases.length === 0 ? "" : `别名：${entity.aliases.join("、")}`;
    return `- **${entity.name}**（${entity.type}）${aliases}${anchor(entity.evidence)}`.trimEnd();
  });
  lines.push("");
  return lines;
}

function relationLines(sidecar: BookSidecar): string[] {
  if (sidecar.relations.length === 0) return ["（无记录）", ""];
  const lines = ["| 来源 | 目标 | 关系 | 证据 |", "| --- | --- | --- | --- |"];
  for (const relation of sidecar.relations) {
    lines.push(`| ${relation.from} | ${relation.to} | ${relation.kind} |${cellAnchor(relation.evidence)} |`);
  }
  lines.push("");
  return lines;
}

function timelineLines(sidecar: BookSidecar): string[] {
  if (sidecar.timeline.length === 0) return ["（无记录）", ""];
  const lines = sidecar.timeline.map((item) => {
    const at = item.at === undefined ? "" : `（${item.at}）`;
    return `- ${item.label}${at}${anchor(item.evidence)}`.trimEnd();
  });
  lines.push("");
  return lines;
}

function foreshadowLines(sidecar: BookSidecar): string[] {
  if (sidecar.foreshadows.length === 0) return ["（无记录）", ""];
  const lines: string[] = [];
  for (const item of sidecar.foreshadows) {
    lines.push(`- ${item.title}（${item.status}）${anchor(item.evidence)}`.trimEnd());
    if (item.note !== undefined) lines.push(`  - 备注：${item.note}`);
  }
  lines.push("");
  return lines;
}

/** 渲染四节报告:人物卡 / 关系表 / 时间线 / 伏笔清单。 */
export function renderBookReport(sidecar: BookSidecar): string {
  const lines: string[] = [`# 《${sidecar.book}》拆书报告`, ""];
  lines.push("## 人物卡", "", ...entityLines(sidecar));
  lines.push("## 关系表", "", ...relationLines(sidecar));
  lines.push("## 时间线", "", ...timelineLines(sidecar));
  lines.push("## 伏笔清单", "", ...foreshadowLines(sidecar));
  while (lines[lines.length - 1] === "") lines.pop();
  return `${lines.join("\n")}\n`;
}

// —— 重解析 diff 与覆盖率概要 ——

export interface ForeshadowStatusChange {
  readonly title: string;
  readonly from: string;
  readonly to: string;
}

/** 重解析 diff——实体按 name 集合、伏笔按 title 匹配 status、关系按 from/to/kind 键计数。 */
export interface SidecarDiff {
  readonly addedEntities: readonly string[];
  readonly removedEntities: readonly string[];
  readonly foreshadowStatusChanges: readonly ForeshadowStatusChange[];
  readonly addedRelations: number;
  readonly removedRelations: number;
}

/**
 * 两版 sidecar 的重解析 diff(纯函数)。
 * 实体按 name 集合比对——合并/归并导致的正名变化会如实表现为 removed+added,不做穿透;
 * 伏笔按 title 匹配 status(同 title 才算变化);关系按 from/to/kind 复合键计数。
 */
export function diffSidecars(previous: BookSidecar, next: BookSidecar): SidecarDiff {
  const prevNames = new Set(previous.entities.map((entity) => entity.name));
  const nextNames = new Set(next.entities.map((entity) => entity.name));
  const prevStatus = new Map(previous.foreshadows.map((item) => [item.title, item.status] as const));
  const relationKey = (relation: AnalysisRelation): string => `${relation.from}\u0000${relation.to}\u0000${relation.kind}`;
  const prevRelations = new Set(previous.relations.map(relationKey));
  const nextRelations = new Set(next.relations.map(relationKey));
  return {
    addedEntities: next.entities.filter((entity) => !prevNames.has(entity.name)).map((entity) => entity.name),
    removedEntities: previous.entities.filter((entity) => !nextNames.has(entity.name)).map((entity) => entity.name),
    foreshadowStatusChanges: next.foreshadows.flatMap((item) => {
      const from = prevStatus.get(item.title);
      return from !== undefined && from !== item.status ? [{ title: item.title, from, to: item.status }] : [];
    }),
    addedRelations: next.relations.filter((relation) => !prevRelations.has(relationKey(relation))).length,
    removedRelations: previous.relations.filter((relation) => !nextRelations.has(relationKey(relation))).length
  };
}

/** 零 diff 判定:重算结果与旧版完全一致时不落 lastDiff(对齐「空清单不占字段」纪律)。 */
export function isEmptyDiff(diff: SidecarDiff): boolean {
  return diff.addedEntities.length === 0
    && diff.removedEntities.length === 0
    && diff.foreshadowStatusChanges.length === 0
    && diff.addedRelations === 0
    && diff.removedRelations === 0;
}

/** 覆盖率概要:sidecar 无 coverage(无分节文档)时为 {0,0}。 */
export function coverageSummary(sidecar: BookSidecar): { sections: number; extracted: number } {
  const coverage = sidecar.coverage;
  return coverage === undefined
    ? { sections: 0, extracted: 0 }
    : { sections: coverage.sections, extracted: coverage.extracted };
}
