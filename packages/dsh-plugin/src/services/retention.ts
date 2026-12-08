/**
 * 留存体检：确定性的开篇钩子 / 对白密度 / 段落长度 / 结尾钩子启发式打分。
 * 不读取读者数据，也不替代人工试读；结果用于排序需要先改的章节。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { listNames, ordinalOf, readText } from "./chapter-gate.js";
import { RETENTION_SCHEMA_VERSION, type RetentionChapter, type RetentionPayload, type RetentionStatus } from "./retention-contract.js";

const MAX_CHAPTERS = 300;
const ACTION = /[推抓跑喊撞拔冲扔踢扑拽摔抢夺追逃劈砍刺]/u;
const QUESTION = /[？?]/u;
const ELLIPSIS = /(…|\.\.\.|——)/u;
const DIALOGUE = /[“”「」『』"]/gu;

function compactLength(value: string): number {
  return value.replace(/\s+/gu, "").length;
}

function paragraphsOf(text: string): string[] {
  return text.split(/\n\s*\n/gu).map((item) => item.trim()).filter((item) => item !== "");
}

function statusOf(score: number): RetentionStatus {
  return score >= 70 ? "pass" : score >= 50 ? "warn" : "fail";
}

function inspect(chapter: number, chapterPath: string, text: string): RetentionChapter {
  const paragraphs = paragraphsOf(text);
  const chars = compactLength(text);
  const dialogueMarks = (text.match(DIALOGUE) ?? []).length;
  const dialogueRatio = chars === 0 ? 0 : Math.min(1, (dialogueMarks / 2) * 2 / Math.max(1, chars / 40));
  const averageParagraph = paragraphs.length === 0 ? 0 : Math.round(chars / paragraphs.length);
  const opening = paragraphs.find((item) => compactLength(item) >= 20) ?? paragraphs[0] ?? "";
  const closing = paragraphs.at(-1) ?? "";
  const reasons: string[] = [];
  let score = 0;
  if (DIALOGUE.test(opening)) { score += 20; reasons.push("开篇有对白"); }
  else if (QUESTION.test(opening)) { score += 15; reasons.push("开篇有疑问"); }
  else if (ACTION.test(opening)) { score += 10; reasons.push("开篇有动作"); }
  else reasons.push("开篇缺钩子");
  DIALOGUE.lastIndex = 0;
  if (dialogueRatio >= 0.15 && dialogueRatio <= 0.6) { score += 20; reasons.push("对白密度适中"); }
  else if (dialogueRatio > 0.03) { score += 10; reasons.push("对白偏少"); }
  else reasons.push("几乎没有对白");
  if (averageParagraph <= 180) { score += 15; reasons.push("段落易读"); }
  else if (averageParagraph <= 260) { score += 8; reasons.push("段落偏长"); }
  else reasons.push("段落过长");
  if (QUESTION.test(closing) || ELLIPSIS.test(closing)) { score += 20; reasons.push("结尾留钩子"); }
  else if (compactLength(closing) <= 80) { score += 10; reasons.push("结尾短句"); }
  else reasons.push("结尾偏平");
  if (chars >= 1500 && chars <= 5000) { score += 15; reasons.push("篇幅合适"); }
  else if (chars >= 800 && chars <= 8000) { score += 10; reasons.push("篇幅可接受"); }
  else reasons.push(chars < 800 ? "篇幅过短" : "篇幅过长");
  return {
    chapter,
    chapterPath,
    chars,
    paragraphs: paragraphs.length,
    dialogueRatio: Math.round(dialogueRatio * 100) / 100,
    averageParagraph,
    hook: DIALOGUE.test(opening) ? "dialogue" : QUESTION.test(opening) ? "question" : ACTION.test(opening) ? "action" : "none",
    ending: QUESTION.test(closing) || ELLIPSIS.test(closing) ? "hook" : compactLength(closing) <= 80 ? "short" : "flat",
    score,
    status: statusOf(score),
    reasons
  };
}

export async function buildRetentionReport(realm: WorkspaceRealm, bookInput: string): Promise<RetentionPayload> {
  const book = String(bookInput ?? "").trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  if (book === "") throw new Error("book 必须非空");
  const names = (await listNames(realm, `${book}/正文`))
    .filter((name) => name.endsWith(".md"))
    .sort((left, right) => (ordinalOf(left) ?? 0) - (ordinalOf(right) ?? 0))
    .slice(0, MAX_CHAPTERS);
  const chapters: RetentionChapter[] = [];
  for (const name of names) {
    const chapter = ordinalOf(name);
    if (chapter === null) continue;
    const text = await readText(realm, `${book}/正文/${name}`);
    if (text === null) continue;
    chapters.push(inspect(chapter, `${book}/正文/${name}`, text));
  }
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const chapter of chapters) counts[chapter.status] += 1;
  const averageScore = chapters.length === 0 ? 0 : Math.round(chapters.reduce((sum, chapter) => sum + chapter.score, 0) / chapters.length);
  return {
    schemaVersion: RETENTION_SCHEMA_VERSION,
    checkedAt: new Date().toISOString(),
    book,
    chapters,
    counts,
    averageScore,
    note: "启发式评分，只用于排序；不代表真实读者留存，也不替代人工试读。"
  };
}
