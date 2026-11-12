/**
 * 拆书提取器:从「拆文库」Markdown 文档纯文本行中抽取实体/关系/时间线/伏笔/场景。
 *
 * 2026-11 批次 A 从 analysis.ts 纯移动而来:规则、常量与行为均不变。
 * 本文件只做无 IO 的纯文本抽取(输入 BookDocInput、输出记录数组),analysis.ts
 * 负责路由/IO/查询/写联动并 re-export 这里的一切公开名字,既有导入面不变。
 * 解析器哲学:规则命中不了就跳过,不误报(宁可漏报不误报);未知结构不抛错。
 */

export interface EvidenceRef {
  readonly path: string;
  readonly line: number;
}

export type EntityType = "character" | "faction" | "location" | "power" | "rule" | "concept";

export interface AnalysisEntity {
  readonly name: string;
  readonly type: EntityType;
  readonly aliases: readonly string[];
  /** 批次 C:别名等价归并中被并入此实体的原实体名(按并入顺序);未发生归并时缺省。 */
  readonly mergedFrom?: readonly string[];
  readonly evidence: readonly EvidenceRef[];
  readonly evidenceText: string;
}

/** 批次 C:疑似同一实体对(同 type、双方名长 ≥3、编辑距离 ≤1);只提示不自动合并。 */
export interface SuspiciousPair {
  readonly a: string;
  readonly b: string;
  readonly type: string;
  readonly evidence: readonly EvidenceRef[];
}

export interface AnalysisRelation {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly evidence: readonly EvidenceRef[];
  readonly evidenceText: string;
}

export interface AnalysisTimelineItem {
  readonly label: string;
  readonly at?: string | undefined;
  readonly evidence: readonly EvidenceRef[];
  readonly evidenceText: string;
}

export type ForeshadowStatus = "planted" | "open" | "resolved";

export interface AnalysisForeshadow {
  readonly title: string;
  readonly status: ForeshadowStatus;
  readonly note?: string | undefined;
  readonly evidence: readonly EvidenceRef[];
  readonly evidenceText: string;
}

export interface AnalysisScene {
  readonly title: string;
  readonly evidence: readonly EvidenceRef[];
  readonly evidenceText: string;
}

export interface BookDocInput {
  readonly path: string;
  readonly content: string;
  readonly bytes: number;
  readonly version: string;
}

// 魔法数字全部具名:名称/行长上限用于过滤误报(句子过长不可能是实体名)。
const MAX_ENTITY_NAME_LENGTH = 16;
const MAX_KIND_LENGTH = 20;
const MAX_RELATION_LINE_LENGTH = 80;
const MAX_LABEL_LENGTH = 120;
const MAX_TITLE_LENGTH = 60;
const MAX_ALIAS_LENGTH = 12;
const MAX_EVIDENCE_TEXT_LENGTH = 200;

interface DocLine {
  readonly text: string;
  readonly line: number;
}

interface Heading extends DocLine {
  readonly level: number;
  readonly title: string;
}

interface ParsedDoc {
  readonly path: string;
  readonly basename: string;
  readonly lines: readonly DocLine[];
  readonly headings: readonly Heading[];
}

type ScopeKind = "entity" | "relation" | "timeline" | "foreshadow" | "scene" | "other";

const LIST_PATTERN = /^\s*(?:[-*+]|[(（]?\d+[.、)）])\s+(.+?)\s*$/u;
const HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*$/u;
// 关系三式:破折号+括号 > A 与 B 是 C > A 是 B 的 C(按特异度排序)。
const DASH_RELATION = /^(.+?)\s*[—–─\-－]{1,2}\s*(.+?)\s*[（(](.+?)[)）]\s*$/u;
const YU_SHI_RELATION = /^(.+?)\s*与\s*(.+?)\s*是\s*(.+?)\s*$/u;
const SHI_DE_RELATION = /^(.+?)\s*是\s*(.+?)\s*的\s*(.+?)\s*$/u;
const ALIAS_KEYWORDS = ["别名", "又称", "别称", "化名", "外号", "小名", "其他称呼", "尊号", "道号", "又名"];
const RESOLVED_KEYWORDS = ["已回收", "回收完毕", "已揭晓", "已填坑", "已收束"];
const PLANTED_KEYWORDS = ["未回收", "待回收", "埋设", "埋下", "铺垫", "待填", "悬置"];
const AT_PAREN_PATTERN = /（\s*(?:时间|日期|年代|时期|阶段)\s*[:：]\s*([^）]+?)\s*）/u;
const AT_BARE_PATTERN = /(?:时间|日期|年代|时期|阶段)\s*[:：]\s*([^;；，,]+?)\s*$/u;
// 名称含这些字符的一定是句子/标记,不是实体名(宁可漏报不误报)。
const NAME_PUNCT = /[\s，。；：？！、“”‘’（）()【】[\]{}<>《》#*@\\/|=_+]/u;
// 分节标题起手词:与 scopeKind 的关键词同源,分节本身(如「## 地理」「## 势力」)不做实体。
const SECTION_TITLES = /^(?:关系|伏笔|埋点|悬念|时间线|剧情|场景|情节|大纲|章节|分幕|正文|时间|角色|人物|档案|势力|门派|家族|组织|宗门|帮派|世界观|地理|地点|力量|境界|功法|修炼|规则|铁律|戒律|文风|概要|总结|报告|梗概|设定|导读|前言|附录|目录|金手指|系统)/u;
const GROUP_TITLES = /(角色|人物|一览|列表|介绍|群像|势力|关系|档案)$/u;
const SCENE_BLOCKLIST = /^(?:剧情|场景|梗概|概要|总结|报告|导读|前言|附录|目录|时间线|伏笔|关系|档案|世界观|势力|文风|角色|人物|设定|大纲|章节|正文|力量|规则)/u;
const FORESHADOW_MARKER = /^(?:伏笔|埋点|悬念)\s*\d*\s*[:：·・.\-–—]?\s*/u;
const PRONOUN_GUARD = /(你|我|他|她|它|这|那|该|此|每|各|某|其|谁|什么|怎么)/u;

function splitLines(content: string): DocLine[] {
  return content.split(/\r?\n/u).map((text, index) => ({ text, line: index + 1 }));
}

function parseHeadings(lines: readonly DocLine[]): Heading[] {
  const headings: Heading[] = [];
  for (const item of lines) {
    const match = HEADING_PATTERN.exec(item.text);
    if (match === null) continue;
    const hashes = match[1];
    const title = match[2];
    if (hashes === undefined || title === undefined) continue;
    headings.push({ text: item.text, line: item.line, level: hashes.length, title: title.trim() });
  }
  return headings;
}

function stripMarkdown(value: string): string {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/(\*\*|__)(.+?)\1/gu, "$2")
    .replace(/[*_`~]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function basenameOf(path: string): string {
  const slash = path.lastIndexOf("/");
  const file = slash === -1 ? path : path.slice(slash + 1);
  return file.endsWith(".md") ? file.slice(0, -3) : file;
}

function toParsedDoc(input: BookDocInput): ParsedDoc {
  const lines = splitLines(input.content);
  return { path: input.path, basename: basenameOf(input.path), lines, headings: parseHeadings(lines) };
}

/**
 * 行的作用域 = 其上方最近的"分节标题"(命中 scopeKind 关键字的二级含以上标题)。
 * 实体名小节(如「## 萧炎」)本身不是分节,要穿透回真正的分节(如「角色档案」),
 * 否则其下方的别名行/加粗行会被误判为无作用域而漏抽。
 * 三级标题归属其二级节;兜底用文件名。
 */
function scopeForLine(headings: readonly Heading[], line: number, basename: string): string {
  for (let index = headings.length - 1; index >= 0; index -= 1) {
    const heading = headings[index];
    if (heading === undefined || heading.line >= line || heading.level > 2) continue;
    if (scopeKind(heading.title) !== "other") return heading.title;
  }
  return basename;
}

/** 行内节判定:具体类别优先于场景——混排节不产出场景。 */
function scopeKind(scope: string): ScopeKind {
  if (/伏笔|埋点|悬念/u.test(scope)) return "foreshadow";
  if (/关系/u.test(scope)) return "relation";
  if (/时间线|剧情时间|大事记|编年|时间轴/u.test(scope)) return "timeline";
  if (/角色|人物|档案|势力|门派|家族|组织|宗门|帮派|世界观|地理|地点|力量体系|境界|功法|修炼|规则|铁律/u.test(scope)) return "entity";
  if (/场景|剧情|情节|大纲|章节|分幕|正文/u.test(scope)) return "scene";
  return "other";
}

function inferEntityType(scopeText: string): EntityType {
  if (/角色|人物/u.test(scopeText)) return "character";
  if (/势力|门派|家族|组织|宗门|帮派/u.test(scopeText)) return "faction";
  if (/地理|地点|地图|地域/u.test(scopeText)) return "location";
  if (/力量体系|境界|功法|修炼|金手指|系统/u.test(scopeText)) return "power";
  if (/规则|铁律|戒律/u.test(scopeText)) return "rule";
  return "concept";
}

function validName(name: string): boolean {
  if (name.length === 0 || name.length > MAX_ENTITY_NAME_LENGTH) return false;
  if (NAME_PUNCT.test(name) || PRONOUN_GUARD.test(name)) return false;
  if (/[第卷章节]\s*\d|\d+\s*[章节卷回]/u.test(name)) return false;
  return true;
}

function cleanEvidence(text: string): string {
  return text.trim().slice(0, MAX_EVIDENCE_TEXT_LENGTH);
}

function listContent(text: string): string | undefined {
  const match = LIST_PATTERN.exec(text);
  const item = match?.[1];
  return item === undefined || item === "" ? undefined : item;
}

function splitAliases(value: string): string[] {
  return value
    .split(/[、，,／/｜|;；\s]+/u)
    .map((alias) => alias.trim())
    .filter((alias) => alias.length > 0 && alias.length <= MAX_ALIAS_LENGTH);
}

function pushUnique(target: string[], value: string): void {
  if (!target.includes(value)) target.push(value);
}

export function extractEntities(docs: readonly BookDocInput[]): AnalysisEntity[] {
  const entities: AnalysisEntity[] = [];
  for (const input of docs.map(toParsedDoc)) {
    let current = -1;
    for (const item of input.lines) {
      const heading = input.headings.find((entry) => entry.line === item.line);
      if (heading !== undefined && heading.level >= 2) {
        current = -1;
        if (scopeKind(scopeForLine(input.headings, item.line, input.basename)) !== "entity") continue;
        const cleaned = stripMarkdown(heading.title);
        if (SECTION_TITLES.test(cleaned) || GROUP_TITLES.test(cleaned)) continue;
        // 「## 萧炎(主角)」:括号内顺手收为别名。
        const paren = /[（(]([^)）]{1,12})[)）]\s*$/u.exec(cleaned);
        const name = (paren === null ? cleaned : cleaned.slice(0, paren.index).trim());
        if (!validName(name)) continue;
        const aliases: string[] = [];
        if (paren !== null && paren[1] !== undefined) pushUnique(aliases, paren[1].trim());
        entities.push({
          name,
          type: inferEntityType(`${scopeForLine(input.headings, item.line, input.basename)} ${input.basename}`),
          aliases,
          evidence: [{ path: input.path, line: item.line }],
          evidenceText: cleanEvidence(item.text)
        });
        current = entities.length - 1;
        continue;
      }
      if (scopeKind(scopeForLine(input.headings, item.line, input.basename)) !== "entity") continue;
      const text = stripMarkdown(item.text);
      const bold = /[-*+]\s*\*\*(.+?)\*\*/u.exec(item.text);
      if (bold !== null && bold[1] !== undefined) {
        const name = stripMarkdown(bold[1]);
        if (!validName(name) || SECTION_TITLES.test(name)) continue;
        entities.push({
          name,
          type: inferEntityType(`${scopeForLine(input.headings, item.line, input.basename)} ${input.basename}`),
          aliases: [],
          evidence: [{ path: input.path, line: item.line }],
          evidenceText: cleanEvidence(item.text)
        });
        current = entities.length - 1;
        continue;
      }
      const aliasMatch = new RegExp(`(?:${ALIAS_KEYWORDS.join("|")})\\s*[:：]\\s*(.+)`, "u").exec(text);
      if (aliasMatch !== null && aliasMatch[1] !== undefined && current >= 0) {
        const entity = entities[current];
        if (entity === undefined) continue;
        const merged = [...entity.aliases];
        for (const alias of splitAliases(aliasMatch[1])) pushUnique(merged, alias);
        entities[current] = { ...entity, aliases: merged };
      }
    }
  }
  return entities;
}

interface RelationDraft {
  readonly from: string;
  readonly to: string;
  readonly kind: string;
}

function parseRelationLine(text: string): RelationDraft | undefined {
  const patterns = [DASH_RELATION, YU_SHI_RELATION, SHI_DE_RELATION];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match === null) continue;
    const from = match[1]?.trim();
    const to = match[2]?.trim();
    const kind = match[3]?.trim().replace(/[。；;.\s]+$/u, "");
    if (from === undefined || to === undefined || kind === undefined) continue;
    if (!validName(from) || !validName(to)) continue;
    if (kind.length === 0 || kind.length > MAX_KIND_LENGTH || NAME_PUNCT.test(kind)) continue;
    return { from, to, kind };
  }
  return undefined;
}

export function extractRelations(docs: readonly BookDocInput[]): AnalysisRelation[] {
  const relations: AnalysisRelation[] = [];
  for (const input of docs.map(toParsedDoc)) {
    for (const item of input.lines) {
      if (item.text.trim().length > MAX_RELATION_LINE_LENGTH) continue;
      if (scopeKind(scopeForLine(input.headings, item.line, input.basename)) !== "relation") continue;
      const content = listContent(item.text);
      // 只认列表行:段落散文不做关系抽取,避免误报。
      if (content === undefined) continue;
      const draft = parseRelationLine(stripMarkdown(content));
      if (draft === undefined) continue;
      relations.push({
        ...draft,
        evidence: [{ path: input.path, line: item.line }],
        evidenceText: cleanEvidence(item.text)
      });
    }
  }
  return relations;
}

// —— B3 时间线确定性排序 ——
// 「第N章/幕/回/节」序数提取:label 优先于 at(label 是记录主体,at 是时间注记)。
// 中文数字只支持整数合成(零〇一两 + 十百千权位,无「万」);分数/小数等不认识的写法
// 整体放弃返回 undefined,绝不猜值(宁可漏报不误报)。自由文本时间(幼年/少年)无自然序,
// 不强行排序——强行排序反而误导。
const CHAPTER_ORDINAL_PATTERN = /第\s*([0-9〇零一二三四五六七八九十百千两]+)\s*[章幕回节]/u;

const CN_DIGIT_VALUES: Readonly<Record<string, number>> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9
};
const CN_UNIT_VALUES: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 };

/** 中文/阿拉伯数字 → 数值;含未知字符返回 undefined,不猜。范围 0-9999。 */
function chineseNumeralToNumber(text: string): number | undefined {
  if (/^\d+$/u.test(text)) return Number(text);
  let total = 0;
  let section = 0;
  let sawDigit = false;
  for (const char of text) {
    const digit = CN_DIGIT_VALUES[char];
    const unit = CN_UNIT_VALUES[char];
    if (digit !== undefined) {
      section = section * 10 + digit;
      sawDigit = true;
    } else if (unit !== undefined) {
      // 「十」起头无系数默认 1(十=10,十二=12);权位段合成后并入 total。
      section = (section === 0 ? 1 : section) * unit;
      total += section;
      section = 0;
    } else {
      return undefined;
    }
  }
  return sawDigit ? total + section : undefined;
}

/** 时间线项的章序序数:label 优先,其次 at;都提不到为 undefined。 */
function timelineChapterOrdinal(item: AnalysisTimelineItem): number | undefined {
  for (const text of [item.label, item.at]) {
    if (text === undefined) continue;
    const numeral = CHAPTER_ORDINAL_PATTERN.exec(text)?.[1];
    if (numeral === undefined) continue;
    const value = chineseNumeralToNumber(numeral);
    if (value !== undefined) return value;
  }
  return undefined;
}

export function extractTimeline(docs: readonly BookDocInput[]): AnalysisTimelineItem[] {
  const items: AnalysisTimelineItem[] = [];
  for (const input of docs.map(toParsedDoc)) {
    for (const item of input.lines) {
      if (scopeKind(scopeForLine(input.headings, item.line, input.basename)) !== "timeline") continue;
      const content = listContent(item.text);
      if (content === undefined) continue;
      const text = stripMarkdown(content).replace(/[。；;\s]+$/u, "");
      if (text.length === 0 || text.length > MAX_LABEL_LENGTH) continue;
      // 先配对括号式「（时间：幼年）」,再兜底裸「时间：幼年」。
      const parenMatch = AT_PAREN_PATTERN.exec(text);
      const bareMatch = parenMatch === null ? AT_BARE_PATTERN.exec(text) : null;
      const matched = parenMatch ?? bareMatch;
      const at = matched?.[1]?.trim();
      const label = (matched === null ? text : text.replace(matched[0], "").replace(/[（）()]/gu, "").replace(/\s+/gu, " ").trim());
      if (label.length === 0) continue;
      items.push({
        label,
        ...(at === undefined || at === "" ? {} : { at }),
        evidence: [{ path: input.path, line: item.line }],
        evidenceText: cleanEvidence(item.text)
      });
    }
  }
  // B3:确定性排序——可提取章序的按序数升序在前,同序数保持文档相对顺序(显式 index 平局,
  // 不依赖运行时排序稳定性);无序数的保持文档序排在后面。
  return items
    .map((item, index) => ({ item, index, ordinal: timelineChapterOrdinal(item) }))
    .sort((left, right) => {
      if (left.ordinal !== undefined && right.ordinal !== undefined) {
        return left.ordinal !== right.ordinal ? left.ordinal - right.ordinal : left.index - right.index;
      }
      if (left.ordinal !== undefined) return -1;
      if (right.ordinal !== undefined) return 1;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}

function foreshadowStatus(text: string): ForeshadowStatus {
  if (RESOLVED_KEYWORDS.some((keyword) => text.includes(keyword))) return "resolved";
  if (PLANTED_KEYWORDS.some((keyword) => text.includes(keyword))) return "planted";
  return "open";
}

function statusParenPattern(): RegExp {
  const keywords = [...RESOLVED_KEYWORDS, ...PLANTED_KEYWORDS, "回收", "揭晓", "填坑", "收束"];
  return new RegExp(`[（(]\\s*[^)）]*(${keywords.join("|")})[^)）]*[)）]\\s*$`, "u");
}

/** 剥离裸状态后缀(「退婚之耻已回收」→标题「退婚之耻」):裸后缀是 status 信号,不是标题本体。 */
function stripBareStatusSuffix(title: string): string {
  const keywords = [...RESOLVED_KEYWORDS, ...PLANTED_KEYWORDS];
  for (const keyword of keywords.sort((left, right) => right.length - left.length)) {
    if (title.endsWith(keyword) && title.length > keyword.length) {
      return title.slice(0, -keyword.length).replace(/[，,、·・\s]+$/u, "");
    }
  }
  return title;
}

function cleanForeshadowTitle(text: string): string {
  const stripped = stripMarkdown(text).replace(FORESHADOW_MARKER, "").replace(statusParenPattern(), "").replace(/[。；;\s]+$/u, "").trim();
  return stripBareStatusSuffix(stripped);
}

export function extractForeshadows(docs: readonly BookDocInput[]): AnalysisForeshadow[] {
  const foreshadows: AnalysisForeshadow[] = [];
  for (const input of docs.map(toParsedDoc)) {
    for (const item of input.lines) {
      if (scopeKind(scopeForLine(input.headings, item.line, input.basename)) !== "foreshadow") continue;
      const heading = input.headings.find((entry) => entry.line === item.line);
      if (heading !== undefined) {
        // 伏笔小节只认三级(含)以下标题:二级标题是节本身(如"伏笔地图")。
        if (heading.level < 3) continue;
        const title = cleanForeshadowTitle(heading.title);
        if (title.length === 0 || title.length > MAX_TITLE_LENGTH) continue;
        foreshadows.push({
          title,
          status: foreshadowStatus(heading.title),
          evidence: [{ path: input.path, line: item.line }],
          evidenceText: cleanEvidence(item.text)
        });
        continue;
      }
      const content = listContent(item.text);
      if (content === undefined) continue;
      const stripped = stripMarkdown(content);
      const title = cleanForeshadowTitle(content);
      if (title.length === 0 || title.length > MAX_TITLE_LENGTH) continue;
      foreshadows.push({
        title,
        status: foreshadowStatus(stripped),
        ...(stripped === title ? {} : { note: stripped.slice(0, MAX_EVIDENCE_TEXT_LENGTH) }),
        evidence: [{ path: input.path, line: item.line }],
        evidenceText: cleanEvidence(item.text)
      });
    }
  }
  return foreshadows;
}

export function extractScenes(docs: readonly BookDocInput[]): AnalysisScene[] {
  const scenes: AnalysisScene[] = [];
  for (const input of docs.map(toParsedDoc)) {
    // 场景的归属看"文档级主题"(文件名 + 一级标题),不看最近二级节:
    // 混排文档(如"剧情与伏笔.md")里场景小节常跟在伏笔节之后,最近节会误判为伏笔。
    // 文档级主题里场景优先:含"剧情/场景"即视为剧情文档,不被"伏笔"二字抢占。
    const docTheme = `${input.basename} ${input.headings.filter((heading) => heading.level === 1).map((heading) => heading.title).join(" ")}`;
    if (!/剧情|场景|情节|大纲|章节|分幕|正文/u.test(docTheme)) continue;
    for (const heading of input.headings) {
      // 场景只认二级小节:三级多为节内细分,不做场景;再用 SCENE_BLOCKLIST 踢掉
      // 「时间线/伏笔地图」等同级分节标题。
      if (heading.level !== 2) continue;
      const title = stripMarkdown(heading.title);
      if (title.length === 0 || title.length > MAX_TITLE_LENGTH || SCENE_BLOCKLIST.test(title)) continue;
      scenes.push({
        title,
        evidence: [{ path: input.path, line: heading.line }],
        evidenceText: cleanEvidence(heading.text)
      });
    }
  }
  return scenes;
}

/** 同名实体跨文件合并:别名与证据累加,类型取首次命中。 */
export function mergeEntities(entities: readonly AnalysisEntity[]): AnalysisEntity[] {
  const merged = new Map<string, AnalysisEntity>();
  for (const entity of entities) {
    const existing = merged.get(entity.name);
    if (existing === undefined) {
      merged.set(entity.name, { ...entity, aliases: [...entity.aliases], evidence: [...entity.evidence] });
      continue;
    }
    const aliases = [...existing.aliases];
    for (const alias of entity.aliases) pushUnique(aliases, alias);
    merged.set(entity.name, { ...existing, aliases, evidence: [...existing.evidence, ...entity.evidence] });
  }
  return [...merged.values()];
}

// —— 批次 C:别名等价归并与疑似清单 ——

/** 把 source 并入 target(正名):source.name 与其别名进 target.aliases(去重),evidence 累加,记录 mergedFrom。 */
function mergeIntoTarget(target: AnalysisEntity, source: AnalysisEntity): AnalysisEntity {
  const aliases = [...target.aliases];
  pushUnique(aliases, source.name);
  for (const alias of source.aliases) pushUnique(aliases, alias);
  return {
    ...target,
    aliases,
    evidence: [...target.evidence, ...source.evidence],
    mergedFrom: [...(target.mergedFrom ?? []), source.name]
  };
}

/**
 * 别名等价归并:X 的某别名等于 Y 的 name(X≠Y)→ X 并入 Y——Y 的名字被 X 当别名指到,
 * 视为同一实体的另一处表述,保留 Y.name,吸收 X.name/X.aliases 进 Y.aliases。
 * 互指(双向都满足字面条件)取「Y 先出现」的方向消歧:保留文档序更早的名字,
 * 与 mergeEntities「类型取首次命中」的首次优先精神一致。
 * 迭代到不动点(新吸收的别名可能再命中别的正名);absorbed 集合保证一轮内每实体
 * 至多被并入一次——环路不会死循环,自并(别名含自身 name)直接跳过。
 */
export function mergeAliasEquivalents(entities: readonly AnalysisEntity[]): AnalysisEntity[] {
  let current: AnalysisEntity[] = [...entities];
  for (;;) {
    const position = new Map(current.map((entity, index) => [entity.name, index] as const));
    const absorbed = new Set<number>();
    let changed = false;
    // 按 X 的数组序扫描:每个未被吸收的 X 至多并入一个 Y(别名首个命中);Y 可原位聚合多个 X。
    for (let xIndex = 0; xIndex < current.length; xIndex += 1) {
      if (absorbed.has(xIndex)) continue;
      const source = current[xIndex];
      if (source === undefined) continue;
      for (const alias of source.aliases) {
        const yIndex = position.get(alias);
        if (yIndex === undefined || yIndex === xIndex || absorbed.has(yIndex)) continue;
        const target = current[yIndex];
        if (target === undefined) continue;
        // 互指消歧:target 也把 source.name 列为别名且 target 在后 → 跳过本方向,
        // 由 target 作为 source 的反向在同一轮执行(反向同样满足字面条件)。
        if (target.aliases.includes(source.name) && yIndex > xIndex) continue;
        current[yIndex] = mergeIntoTarget(target, source);
        absorbed.add(xIndex);
        changed = true;
        break;
      }
    }
    if (!changed) return current;
    current = current.filter((_, index) => !absorbed.has(index));
  }
}

const SUSPICION_MIN_NAME_LENGTH = 3;
const SUSPICION_MAX_EDIT_DISTANCE = 1;

/** 莱文斯坦编辑距离(实体名 ≤16 字,DP 全量足够,不做近似)。 */
function editDistance(left: string, right: string): number {
  let previous: number[] = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const currentRow: number[] = [row];
    for (let col = 1; col <= right.length; col += 1) {
      const substitute = (previous[col - 1] ?? 0) + (left[row - 1] === right[col - 1] ? 0 : 1);
      currentRow.push(Math.min((previous[col] ?? 0) + 1, (currentRow[col - 1] ?? 0) + 1, substitute));
    }
    previous = currentRow;
  }
  return previous[right.length] ?? 0;
}

/**
 * 疑似清单:同 type、双方名长 ≥3、编辑距离 ≤1、不同名的实体对。
 * 只提示不合并——距离 1 的近名可能是刻意区分(宁漏不误),交由人工确认。
 * evidence 取双方首条证据;双方缺证据的提取器不会产出,防御性跳过。
 */
export function findSuspiciousPairs(entities: readonly AnalysisEntity[]): SuspiciousPair[] {
  const pairs: SuspiciousPair[] = [];
  for (let aIndex = 0; aIndex < entities.length; aIndex += 1) {
    const a = entities[aIndex];
    if (a === undefined || a.name.length < SUSPICION_MIN_NAME_LENGTH) continue;
    for (let bIndex = aIndex + 1; bIndex < entities.length; bIndex += 1) {
      const b = entities[bIndex];
      if (b === undefined || b.name.length < SUSPICION_MIN_NAME_LENGTH || a.type !== b.type) continue;
      if (editDistance(a.name, b.name) > SUSPICION_MAX_EDIT_DISTANCE) continue;
      const evidenceA = a.evidence[0];
      const evidenceB = b.evidence[0];
      if (evidenceA === undefined || evidenceB === undefined) continue;
      pairs.push({ a: a.name, b: b.name, type: a.type, evidence: [evidenceA, evidenceB] });
    }
  }
  return pairs;
}

// —— 纵深:覆盖率指标 ——

export interface EmptySection {
  readonly path: string;
  readonly line: number;
  readonly title: string;
}

export interface CoverageReport {
  /** 有明确 scope 且非分组容器的二级分节总数。 */
  readonly sections: number;
  /** 其中行区间内产出过任何记录证据的分节数。 */
  readonly extracted: number;
  readonly empty: readonly EmptySection[];
}

/**
 * 覆盖率:「有分节但未产出任何记录的节」清单,与失败清单互补。
 * 节 scope 用 scopeForLine(标题行) 判定——与抽取器看待该行的口径完全同源:
 * 实体子节(如「## 云岚宗」)穿透回父分节(如「势力」)同样计入统计范围;
 * 仅排除 GROUP_TITLES 容器节(角色/势力等分组标题只是子节挂载点,计入会把空容器误报为漏抽);
 * 节区间 = [标题行, 下一个 level≤2 标题行),三级小节归属其二级节;
 * 命中判定 = 区间内存在任一记录证据行(标题行自产的记录也算)——合并实体的累加证据
 * 跨节时,任一行落入即算该节有产出。
 */
export function computeCoverage(docs: readonly BookDocInput[], evidence: readonly EvidenceRef[]): CoverageReport {
  let sections = 0;
  let extracted = 0;
  const empty: EmptySection[] = [];
  for (const input of docs.map(toParsedDoc)) {
    const docLines = new Set(
      evidence.filter((item) => item.path === input.path).map((item) => item.line)
    );
    for (const heading of input.headings) {
      const title = stripMarkdown(heading.title);
      if (heading.level !== 2 || GROUP_TITLES.test(title)) continue;
      if (scopeKind(scopeForLine(input.headings, heading.line, input.basename)) === "other") continue;
      sections += 1;
      // 区间终点:本标题之后最近的 level≤2 标题(一级分节收束二级节);无则到文档尾。
      const boundary = input.headings
        .filter((entry) => entry.line > heading.line && entry.level <= 2)
        .reduce((min, entry) => Math.min(min, entry.line), Number.POSITIVE_INFINITY);
      const hasHit = [...docLines].some((line) => line >= heading.line && line < boundary);
      if (hasHit) {
        extracted += 1;
      } else {
        empty.push({ path: input.path, line: heading.line, title });
      }
    }
  }
  return { sections, extracted, empty };
}
