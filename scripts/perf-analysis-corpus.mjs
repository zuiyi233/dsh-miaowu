// 拆书解析基准语料合成器:生成「拆文库/<书>/」固定规模文档树(10 书 × 100 md),
// 覆盖 角色档案/关系/时间线/伏笔/剧情 五类节,内容带 analysis-extract.ts 各规则
// 的真实抽取锚点(实体标题+别名+加粗、关系三式、时间线括号式、伏笔状态标记、场景二级标题)。
// 由 scripts/perf-scale.mjs 与其测试共用;解析由 perf-analysis-helper.ts 跑真实 parseBookTree。
// 全部内容确定性生成(无随机),保证语料可复用(marker 校验)且各次测量输入一致。

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const ANALYSIS_LIBRARY_ROOT = "拆文库";
export const ANALYSIS_BOOK_COUNT = 10;

// 每书文档配比固定为 100:角色档案 30 / 关系 25 / 时间线 20 / 伏笔 15 / 剧情梗概 10。
export const ANALYSIS_DOC_PLAN = [
  { kind: "角色档案", count: 30 },
  { kind: "关系", count: 25 },
  { kind: "时间线", count: 20 },
  { kind: "伏笔", count: 15 },
  { kind: "剧情梗概", count: 10 }
];
export const ANALYSIS_DOCS_PER_BOOK = ANALYSIS_DOC_PLAN.reduce((total, plan) => total + plan.count, 0);

// 人名池:40 个两字名 = 姓(10)循环 × 名(40)取位,互不重名;均不含代词守卫与标点字符,
// 能通过 analysis-extract.ts 的 validName 校验。
const ANALYSIS_SURNAMES = "墨洛苏云萧顾沈白江林";
const ANALYSIS_GIVENS = "衍清澜辞策寒川砚秋月行舟归晚雪烟照野棠溪岚汐松竹梅兰鹤霜萤钟灵秀芜桑苗蓬远泽深宿";

const ANALYSIS_TITLES = ["剑主", "医仙", "刀客", "琴师", "棋圣", "书生", "酒翁", "谷主"];
const ANALYSIS_ALIAS_BANK = ["剑主", "北渊旧人", "药谷圣手", "宗门叛徒", "江湖散人", "皇朝密探", "古族后裔", "雪岭隐者"];
const ANALYSIS_RELATION_KINDS = ["师徒", "宿敌", "同门", "道侣", "挚友", "主仆", "血仇", "同盟"];
const ANALYSIS_EVENTS = ["雪岭初醒", "药谷拜师", "叛出宗门", "北渊会盟", "剑挑九宗", "血战丹台", "古镜共鸣", "魔潮压境"];
const ANALYSIS_YEARS = ["一", "二", "三", "四", "五", "六", "七", "八"];
// 伏笔标题;状态后缀与 analysis-extract.ts 的 RESOLVED/PLANTED 关键词一致。
const ANALYSIS_FORESHADOWS = ["古镜残片来历", "雪岭地宫钥匙", "洛清身世之谜", "断剑重铸之日", "宗门血案真凶", "北渊古图残卷", "丹台旧怨", "古族盟约"];
const ANALYSIS_RESOLVED_MARKS = ["已揭晓", "已回收"];
const ANALYSIS_PLANTED_MARKS = ["待回收", "未回收"];

export function analysisBookName(index) {
  return `合成书-${String(index).padStart(2, "0")}`;
}

export function analysisName(bookIndex, index) {
  return `${ANALYSIS_SURNAMES.charAt(index % ANALYSIS_SURNAMES.length)}${ANALYSIS_GIVENS.charAt(index)}`;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function pick(bank, seed) {
  return bank[((seed % bank.length) + bank.length) % bank.length];
}

// 填充散文行:纯 CJK 句子,不带列表/加粗/标题/别名/时间标记,保证不触发任何抽取规则,
// 只增加真实解析器要逐行扫描的正则负载。
function fillerLine(seed, line) {
  const chars = [];
  let cursor = (seed * 13 + line * 7) % CJK_FILLER_BANK.length;
  for (let offset = 0; offset < 40; offset += 1) {
    chars.push(CJK_FILLER_BANK[(cursor + offset) % CJK_FILLER_BANK.length]);
  }
  return `${chars.join("")}。`;
}

const CJK_FILLER_BANK =
  "夜色沉沉风起云涌山门未闭灯火摇曳少年提剑穿过长街旧梦如潮往事成灰无人知晓江湖路远故人难寻檐下听雨纸上落墨春去秋来花开花谢窗前低语命运翻覆山河寂静明月照见归途";

// 每个角色档案文档:1 个独有人物 + 3 个全书巡演人物(同名跨文件 → mergeEntities 合并路径)。
function characterDoc(bookIndex, ordinal) {
  const uniqueIndex = 4 + ordinal;
  const recurring = [0, 2, 4].map((offset) => (bookIndex + ordinal + offset) % 5);
  const lines = [`# 角色档案素材 ${pad2(ordinal)}`, "", "## 角色档案", ""];
  for (const index of [uniqueIndex, ...recurring]) {
    const name = analysisName(bookIndex, index);
    lines.push(
      `### ${name}（${pick(ANALYSIS_TITLES, index + ordinal)}）`,
      `- 别名：${pick(ANALYSIS_ALIAS_BANK, index + ordinal)}、${pick(ANALYSIS_ALIAS_BANK, index + ordinal + 3)}`,
      `- **${name}** ${pick(ANALYSIS_EVENTS, index + ordinal)}之后声名渐起。`,
      fillerLine(bookIndex * 100 + ordinal, index * 2),
      fillerLine(bookIndex * 100 + ordinal, index * 2 + 1),
      ""
    );
  }
  for (let line = 0; line < 8; line += 1) lines.push(fillerLine(bookIndex * 100 + ordinal, line + 100));
  return `${lines.join("\n")}\n`;
}

// 关系文档:关系三式(破折号+括号 / A 与 B 是 C / A 是 B 的 C)各取若干,均在「## 关系网」节内。
function relationDoc(bookIndex, ordinal) {
  const cast = [0, 1, 2, 3, 4].map((index) => analysisName(bookIndex, index));
  const lines = [`# 人物关系网 ${pad2(ordinal)}`, "", "## 关系网", ""];
  for (let step = 0; step < 8; step += 1) {
    const left = cast[(ordinal + step) % 5];
    const right = cast[(ordinal + step + 1) % 5];
    const third = cast[(ordinal + step + 2) % 5];
    const kind = pick(ANALYSIS_RELATION_KINDS, ordinal + step);
    if (step % 4 === 0) lines.push(`- ${left} — ${right}（${kind}）`);
    else if (step % 4 === 1) lines.push(`- ${left} 与 ${right} 是 ${kind}`);
    else if (step % 4 === 2) lines.push(`- ${right} 是 ${left} 的 ${kind}`);
    else {
      lines.push(`- ${third} — ${left}（${kind}）`);
      lines.push(fillerLine(bookIndex * 100 + ordinal, step));
    }
  }
  for (let line = 0; line < 8; line += 1) lines.push(fillerLine(bookIndex * 100 + ordinal, line + 100));
  return `${lines.join("\n")}\n`;
}

function timelineDoc(bookIndex, ordinal) {
  const lines = [`# 时间线总览 ${pad2(ordinal)}`, "", "## 时间线", ""];
  for (let step = 0; step < 8; step += 1) {
    const index = step < 4 ? (ordinal + step) % 5 : 4 + ((ordinal + step) % 30);
    const name = analysisName(bookIndex, index);
    const year = pick(ANALYSIS_YEARS, ordinal + step);
    lines.push(`- ${name} ${pick(ANALYSIS_EVENTS, ordinal + step)}（时间：第${year}年）`);
    if (step % 4 === 3) lines.push(fillerLine(bookIndex * 100 + ordinal, step));
  }
  for (let line = 0; line < 8; line += 1) lines.push(fillerLine(bookIndex * 100 + ordinal, line + 100));
  return `${lines.join("\n")}\n`;
}

// 伏笔文档:三级标题带状态括号(resolved 信号),列表行带裸状态后缀(planted 信号,顺带产出 note)。
function foreshadowDoc(bookIndex, ordinal) {
  const lines = [`# 伏笔清单 ${pad2(ordinal)}`, "", "## 伏笔清单", ""];
  for (let step = 0; step < 4; step += 1) {
    const title = pick(ANALYSIS_FORESHADOWS, ordinal * 2 + step);
    lines.push(`### ${title}（${pick(ANALYSIS_RESOLVED_MARKS, step)}）`);
  }
  lines.push("");
  for (let step = 0; step < 4; step += 1) {
    const title = pick(ANALYSIS_FORESHADOWS, ordinal * 2 + step + 1);
    lines.push(`- ${title}${pick(ANALYSIS_PLANTED_MARKS, step)}`);
    if (step % 2 === 1) lines.push(fillerLine(bookIndex * 100 + ordinal, step));
  }
  for (let line = 0; line < 8; line += 1) lines.push(fillerLine(bookIndex * 100 + ordinal, line + 100));
  return `${lines.join("\n")}\n`;
}

// 剧情文档:二级标题即场景(文档级主题含「剧情」),每幕两行散文(场景节不产实体)。
function sceneDoc(bookIndex, ordinal) {
  const lines = [`# 剧情梗概 ${pad2(ordinal)}`, ""];
  for (let step = 0; step < 6; step += 1) {
    const actor = analysisName(bookIndex, (ordinal + step) % 5);
    lines.push(
      `## 第${pick(ANALYSIS_YEARS, step)}幕 ${pick(ANALYSIS_EVENTS, ordinal + step)}`,
      `${actor}于乱局之中再遇旧识，前尘恩怨随夜色一并翻起。`,
      fillerLine(bookIndex * 100 + ordinal, step),
      ""
    );
  }
  return `${lines.join("\n")}\n`;
}

export function analysisDoc(bookIndex, kind, ordinal) {
  if (kind === "角色档案") return characterDoc(bookIndex, ordinal);
  if (kind === "关系") return relationDoc(bookIndex, ordinal);
  if (kind === "时间线") return timelineDoc(bookIndex, ordinal);
  if (kind === "伏笔") return foreshadowDoc(bookIndex, ordinal);
  if (kind === "剧情梗概") return sceneDoc(bookIndex, ordinal);
  throw new Error(`unknown analysis doc kind: ${kind}`);
}

// 分 8 路并发写一本书的 100 个文档。
async function writeBookDocs(bookDir, docs) {
  let cursor = 0;
  const workers = Array.from({ length: 8 }, async () => {
    while (cursor < docs.length) {
      const doc = docs[cursor];
      cursor += 1;
      await writeFile(path.join(bookDir, doc.name), doc.content, "utf8");
    }
  });
  await Promise.all(workers);
}

export async function generateAnalysisCorpus(root) {
  for (let book = 1; book <= ANALYSIS_BOOK_COUNT; book += 1) {
    const bookDir = path.join(root, ANALYSIS_LIBRARY_ROOT, analysisBookName(book));
    await mkdir(bookDir, { recursive: true });
    const docs = [];
    for (const plan of ANALYSIS_DOC_PLAN) {
      for (let ordinal = 1; ordinal <= plan.count; ordinal += 1) {
        docs.push({ name: `${plan.kind}-${pad2(ordinal)}.md`, content: analysisDoc(book, plan.kind, ordinal) });
      }
    }
    await writeBookDocs(bookDir, docs);
  }
  return { books: ANALYSIS_BOOK_COUNT, files: ANALYSIS_BOOK_COUNT * ANALYSIS_DOCS_PER_BOOK };
}
