/**
 * 写作上下文包：把本章蓝图、上一章结尾、到期伏笔、基准参数与未关闭的语义审阅
 * 组装成一段可直接喂给模型的文本，同时给出可点击的关联条目。只读，不写任何文件。
 */
import type { WorkspaceRealm } from "../workspace-route.js";

const MAX_TOTAL = 14_000;
const PREVIOUS_TAIL = 1_200;
const BLUEPRINT_SECTION = 1_800;
const MAX_FINDINGS = 6;

export type ChapterRelationKind = "blueprint" | "previous" | "foreshadow" | "benchmark" | "finding" | "setting";

export interface ChapterRelationItem {
  readonly kind: ChapterRelationKind;
  readonly title: string;
  readonly detail: string;
  readonly path?: string | undefined;
  readonly line?: number | undefined;
  readonly fingerprint?: string | undefined;
  readonly status?: string | undefined;
  readonly due?: boolean | undefined;
}

export interface ChapterContextPacket {
  readonly book: string;
  readonly chapter: number;
  readonly text: string;
  readonly sections: readonly string[];
  readonly items: readonly ChapterRelationItem[];
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, 512 * 1024);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function listNames(realm: WorkspaceRealm, path: string): Promise<string[]> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    return (await realm.fs.listDir(target)).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

function ordinalOf(name: string): number | null {
  const match = name.match(/第\s*(\d+)\s*章/u);
  return match ? Number(match[1]) : null;
}

function text(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return fallback;
}

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n…（已截断）`;
}

function lineOf(haystack: string, needle: string): number {
  const index = haystack.indexOf(needle);
  return index < 0 ? 0 : haystack.slice(0, index).split(/\r?\n/u).length;
}

function blueprintSection(text: string, chapter: number): string | null {
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => new RegExp(`^#{2,3}\\s*第\\s*${String(chapter)}\\s*章`, "u").test(line));
  if (start < 0) return null;
  const out = [lines[start] ?? ""];
  for (const line of lines.slice(start + 1)) {
    if (/^#{2,3}\s*第\s*\d+\s*章/u.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

function foreshadowDue(record: Record<string, unknown>, chapter: number): boolean {
  const planned = record.plannedPayoffChapter;
  if (typeof planned !== "string") return false;
  const digits = planned.match(/\d+/u)?.[0];
  return digits !== undefined && Number(digits) === chapter;
}

function evidenceOf(record: Record<string, unknown>): { path: string; line: number } | null {
  if (!Array.isArray(record.evidence)) return null;
  for (const entry of record.evidence) {
    if (typeof entry !== "object" || entry === null) continue;
    const item = entry as { path?: unknown; line?: unknown };
    if (typeof item.path === "string" && item.path !== "") {
      return { path: item.path, line: typeof item.line === "number" && Number.isFinite(item.line) ? item.line : 1 };
    }
  }
  return null;
}

async function loadForeshadows(
  realm: WorkspaceRealm,
  book: string,
  chapter: number
): Promise<{ text: string; item: ChapterRelationItem }[]> {
  const raw = await readText(realm, ".oh-story/foreshadows.json");
  if (raw === null) return [];
  try {
    const payload = JSON.parse(raw) as { items?: unknown };
    if (!Array.isArray(payload.items)) return [];
    const out: { text: string; item: ChapterRelationItem }[] = [];
    for (const item of payload.items) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      const status = typeof record.status === "string" ? record.status : "planned";
      if (status !== "planned" && status !== "planted") continue;
      const owner = typeof record.book === "string" && record.book !== ""
        ? record.book
        : typeof record.chapter === "string" && record.chapter.includes("/")
          ? record.chapter.split("/").slice(0, -2).join("/")
          : "";
      if (owner !== "" && owner !== book && !owner.endsWith(`/${book}`) && !book.endsWith(`/${owner}`)) continue;
      const due = foreshadowDue(record, chapter);
      const label = `${due ? "【本章计划回收】" : ""}${text(record.id)} ${text(record.title)}（${status}）${typeof record.description === "string" ? `：${clip(record.description, 120)}` : ""}`;
      const evidence = evidenceOf(record);
      out.push({
        text: label,
        item: {
          kind: "foreshadow",
          title: `${text(record.id)} ${text(record.title)}`.trim(),
          detail: typeof record.description === "string" ? clip(record.description, 160) : status,
          path: evidence?.path,
          line: evidence?.line,
          status,
          due
        }
      });
      if (out.length >= 12) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function loadFindings(realm: WorkspaceRealm, book: string): Promise<{ text: string; item: ChapterRelationItem }[]> {
  const out: { text: string; item: ChapterRelationItem }[] = [];
  const roots = [".oh-story/semantic-review/consistency", ".oh-story/semantic-review/blueprint"];
  const stack: { path: string; depth: number }[] = roots.map((root) => ({ path: root, depth: 6 }));
  while (stack.length > 0 && out.length < MAX_FINDINGS) {
    const current = stack.pop();
    if (current === undefined || current.depth < 0) continue;
    for (const name of await listNames(realm, current.path)) {
      const path = `${current.path}/${name}`;
      const info = await realm.fs.resolve(path, { cwd: realm.cwd }).then((target) => realm.fs.stat(target)).catch(() => undefined);
      if (info?.type === "directory") {
        stack.push({ path, depth: current.depth - 1 });
        continue;
      }
      if (!name.endsWith(".json")) continue;
      const raw = await readText(realm, path);
      if (raw === null) continue;
      try {
        const record = JSON.parse(raw) as { target?: unknown; findings?: unknown };
        if (typeof record.target !== "string") continue;
        if (!record.target.startsWith(`${book}/正文/`) && !record.target.startsWith(`${book}/大纲/`)) continue;
        if (!Array.isArray(record.findings)) continue;
        for (const finding of record.findings) {
          if (typeof finding !== "object" || finding === null) continue;
          const entry = finding as Record<string, unknown>;
          if (entry.dismissed === true) continue;
          const status = typeof entry.status === "string" ? entry.status : "open";
          if (status === "fixed" || status === "verified" || status === "dismissed") continue;
          const level = text(entry.level, "P?");
          const category = text(entry.category);
          const message = text(entry.message);
          const evidence = text(entry.evidence);
          out.push({
            text: `${level} ${category}：${message}（证据：${clip(evidence, 80)}）`,
            item: {
              kind: "finding",
              title: `${level} ${category}`,
              detail: `${message}${evidence === "" ? "" : `（证据：${clip(evidence, 80)}）`}`,
              path: record.target,
              line: typeof entry.line === "number" && Number.isFinite(entry.line) ? entry.line : 1,
              fingerprint: typeof entry.fingerprint === "string" ? entry.fingerprint : undefined,
              status
            }
          });
          if (out.length >= MAX_FINDINGS) break;
        }
      } catch {
        // 坏记录跳过。
      }
    }
  }
  return out;
}

async function loadBaseline(realm: WorkspaceRealm): Promise<{ text: string; path: string } | null> {
  const slugs = await listNames(realm, ".oh-story/benchmark");
  for (const slug of slugs) {
    const path = `.oh-story/benchmark/${slug}/基准参数.json`;
    const raw = await readText(realm, path);
    if (raw === null) continue;
    try {
      const payload = JSON.parse(raw) as Record<string, unknown>;
      const numberText = (value: unknown): string => typeof value === "number" ? String(value) : "?";
      const range = Array.isArray(payload.payoffRange) ? payload.payoffRange.join("–") : "?";
      const main = typeof payload.main === "string" ? payload.main : "?";
      return {
        text: `章长约 ${numberText(payload.chapterChars)} 字；爽点每 ${numberText(payload.payoffEvery)} 章（区间 ${range}）；卷长约 ${numberText(payload.volumeChapters)} 章；主对标 ${main}`,
        path
      };
    } catch {
      continue;
    }
  }
  return null;
}

export async function buildChapterContext(realm: WorkspaceRealm, book: string, chapter: number): Promise<ChapterContextPacket> {
  if (book === "" || !Number.isFinite(chapter) || chapter < 1) throw new Error("book 与 chapter 都必须有效");
  const chapters = (await listNames(realm, `${book}/正文`)).filter((name) => name.endsWith(".md"));
  const previousName = chapters
    .filter((name) => (ordinalOf(name) ?? 0) < chapter)
    .sort((a, b) => (ordinalOf(b) ?? 0) - (ordinalOf(a) ?? 0))[0] ?? null;
  const sections: string[] = [`# 第 ${String(chapter)} 章写作上下文：${book}`];
  const items: ChapterRelationItem[] = [];

  const blueprints = (await listNames(realm, `${book}/大纲`)).filter((name) => name.endsWith(".md"));
  let blueprint: string | null = null;
  for (const name of blueprints) {
    const source = await readText(realm, `${book}/大纲/${name}`);
    if (source === null) continue;
    const section = blueprintSection(source, chapter);
    if (section !== null) {
      blueprint = `来源：${book}/大纲/${name}\n${clip(section, BLUEPRINT_SECTION)}`;
      const heading = section.split(/\r?\n/u)[0] ?? "";
      items.push({
        kind: "blueprint",
        title: heading.trim() === "" ? "本章蓝图" : heading.replace(/^#+\s*/u, ""),
        detail: clip(section.replace(/^#+\s*/u, ""), 180),
        path: `${book}/大纲/${name}`,
        line: lineOf(source, heading) || 1
      });
      break;
    }
  }
  sections.push("", "## 本章蓝图", blueprint ?? "（没有找到本章蓝图/细纲；先跑 /writing-ops 生成草案或让作者确认细纲）");

  const previous = previousName === null ? null : await readText(realm, `${book}/正文/${previousName}`);
  if (previous !== null && previousName !== null) {
    const tail = previous.slice(-PREVIOUS_TAIL);
    items.push({
      kind: "previous",
      title: "上一章结尾",
      detail: clip(tail, 180),
      path: `${book}/正文/${previousName}`,
      line: previous.split(/\r?\n/u).length
    });
  }
  sections.push("", "## 上一章结尾", previous === null
    ? "（这是第一章，没有上一章）"
    : `来源：${book}/正文/${previousName}\n…${clip(previous.slice(-PREVIOUS_TAIL), PREVIOUS_TAIL)}`);

  const foreshadows = await loadForeshadows(realm, book, chapter);
  sections.push("", "## 伏笔", foreshadows.length === 0 ? "（没有 planned/planted 伏笔）" : foreshadows.map((entry) => `- ${entry.text}`).join("\n"));
  items.push(...foreshadows.map((entry) => entry.item));

  const baseline = await loadBaseline(realm);
  sections.push("", "## 基准参数", baseline?.text ?? "（没有 .oh-story/benchmark/*/基准参数.json；用本书 文风.md 或默认值）");
  if (baseline !== null) {
    items.push({ kind: "benchmark", title: "基准参数", detail: baseline.text, path: baseline.path, line: 1 });
  }

  const findings = await loadFindings(realm, book);
  sections.push("", "## 未关闭的语义审阅", findings.length === 0 ? "（无）" : findings.map((entry) => `- ${entry.text}`).join("\n"));
  items.push(...findings.map((entry) => entry.item));

  const settings = (await listNames(realm, `${book}/设定`)).filter((name) => name.endsWith(".md"));
  sections.push("", "## 可读的设定文件", settings.length === 0 ? "（没有 设定/）" : settings.slice(0, 30).map((name) => `- ${book}/设定/${name}`).join("\n"));
  items.push(...settings.slice(0, 30).map((name) => ({
    kind: "setting" as const,
    title: name,
    detail: "设定文件",
    path: `${book}/设定/${name}`,
    line: 1
  })));

  sections.push("", "> 只使用结构与设定，不搬运对标书原文；本章写完按收尾链提交语义审阅与伏笔判断。");

  return { book, chapter, sections, text: clip(sections.join("\n"), MAX_TOTAL), items };
}
