/**
 * 写后自动记录（auto-review）：章节保存后，记录本章指标与命中的伏笔候选。
 *
 * 设计边界：只写 `.oh-story/auto-review/`，不改 `foreshadows.json`、不回滚正文；
 * 伏笔命中只是「候选」，作者在面板确认后才应落库。一致性规则仍由「一致性」面板按需跑。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { onWorkspaceWrite } from "./registry.js";

export const AUTO_REVIEW_DIR = ".oh-story/auto-review";
export const AUTO_REVIEW_SCHEMA_VERSION = 1;
const MAX_CONTENT = 2 * 1024 * 1024;

export interface ForeshadowCandidate {
  readonly id: string;
  readonly title: string;
  readonly line: number;
}

export interface AutoReviewRecord {
  readonly schemaVersion: number;
  readonly chapterPath: string;
  readonly chars: number;
  readonly paragraphMedian: number;
  readonly dialogueRatio: number;
  readonly foreshadowCandidates: readonly ForeshadowCandidate[];
  readonly warnings: readonly string[];
}

function isChapterPath(path: string): boolean {
  return /(^|\/)正文\/[^/]+\.md$/u.test(path);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** 纯函数：从正文与伏笔清单算本次记录，便于测试。 */
export function buildAutoReview(
  chapterPath: string,
  content: string,
  foreshadows: readonly { readonly id: string; readonly title: string }[]
): AutoReviewRecord {
  const text = content.slice(0, MAX_CONTENT);
  const paragraphs = text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== "");
  const paragraphLengths = paragraphs.map((line) => (line.match(/[\u4e00-\u9fff]/gu) ?? []).length).filter((value) => value > 0);
  const chars = (text.match(/[\u4e00-\u9fff]/gu) ?? []).length;
  const quoted = [...text.matchAll(/[“「]([^”」]{1,400})[”」]/gu)].map((match) => match[1]).join("");
  const dialogueChars = (quoted.match(/[\u4e00-\u9fff]/gu) ?? []).length;
  const lines = text.split(/\r?\n/u);
  const candidates: ForeshadowCandidate[] = [];
  for (const item of foreshadows) {
    const title = item.title.trim();
    if (title.length < 2) continue;
    const index = lines.findIndex((line) => line.includes(title));
    if (index >= 0) candidates.push({ id: item.id, title, line: index + 1 });
  }
  const warnings: string[] = [];
  if (chars === 0) warnings.push("本章没有中文字符，跳过指标记录。");
  if (chars > 0 && chars < 1500) warnings.push(`本章只有 ${chars} 字，明显短于常规章节。`);
  return {
    schemaVersion: AUTO_REVIEW_SCHEMA_VERSION,
    chapterPath,
    chars,
    paragraphMedian: Math.round(median(paragraphLengths)),
    dialogueRatio: chars > 0 ? Math.round((dialogueChars / chars) * 1000) / 10 : 0,
    foreshadowCandidates: candidates.slice(0, 50),
    warnings
  };
}

function parseForeshadows(text: string | null): { id: string; title: string }[] {
  if (!text) return [];
  try {
    const payload = JSON.parse(text) as { items?: unknown };
    if (!Array.isArray(payload.items)) return [];
    const out: { id: string; title: string }[] = [];
    for (const item of payload.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (typeof record.title !== "string" || record.title.trim() === "") continue;
      out.push({ id: typeof record.id === "string" ? record.id : "", title: record.title });
    }
    return out;
  } catch {
    return [];
  }
}

async function readWorkspaceText(realm: WorkspaceRealm, relative: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(relative, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, 512 * 1024);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

/** 读取伏笔清单并写一份本章记录；失败只留痕，不影响保存。 */
export async function reviewChapter(realm: WorkspaceRealm, chapterPath: string, content: string): Promise<AutoReviewRecord | null> {
  if (!isChapterPath(chapterPath)) return null;
  if (content.length > MAX_CONTENT) return null;
  const foreseeText = await readWorkspaceText(realm, ".oh-story/foreshadows.json");
  const record = buildAutoReview(chapterPath, content, parseForeshadows(foreseeText));
  const book = chapterPath.split("/")[0] ?? "";
  const file = `${AUTO_REVIEW_DIR}/${book || "_workspace"}/latest.json`;
  try {
    const target = await realm.fs.resolve(file, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return record;
    await realm.fs.writeText(
      target,
      `${JSON.stringify(record, null, 2)}\n`,
      undefined,
      undefined,
      realm.sandboxPolicy.resolve({ session: realm.agent.session })
    );
  } catch (error) {
    console.error(`[oh-story-auto-review] 记录写入失败(${file}):`, error);
  }
  return record;
}

onWorkspaceWrite((event) => {
  void reviewChapter(event.realm, event.path, event.content);
});
