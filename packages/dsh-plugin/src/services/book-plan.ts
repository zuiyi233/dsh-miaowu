/**
 * 全书编舞器：把全书门禁、未回收伏笔与跨章线索编译成逐章任务链。
 * 只读计划与影响分析；导出 Markdown 必须显式 confirm，写 `.oh-story/book-plan/{book}.md`。
 */
import type { WorkspaceRealm } from "../workspace-route.js";
import { buildBookGate } from "./chapter-gate.js";
import type { Foreshadow } from "./foreshadows.js";
import { loadForeshadows } from "./foreshadows.js";
import { listThreads } from "./threads.js";
import {
  BOOK_PLAN_SCHEMA_VERSION,
  type BookPlanChapter,
  type BookPlanChapterStatus,
  type BookPlanExportResult,
  type BookPlanImpact,
  type BookPlanPayload,
  type BookPlanTask
} from "./book-plan-contract.js";

const FORESHADOW_MAX_BYTES = 2 * 1024 * 1024;
const PLAN_DIR = ".oh-story/book-plan";

function safeBook(book: string): string {
  return book.replace(/[\\/:*?"<>|]/gu, "_").replace(/^\.+$/u, "_").slice(0, 80) || "book";
}

function chapterLabel(value: string | undefined): number | null {
  if (value === undefined) return null;
  const digits = value.match(/\d+/u)?.[0];
  return digits === undefined ? null : Number(digits);
}

function foreshadowTasks(book: string, chapter: number, items: readonly Foreshadow[]): BookPlanTask[] {
  return items
    .filter((item) => item.status === "planned" || item.status === "planted")
    .filter((item) => item.book === undefined || item.book === "" || item.book === book)
    .filter((item) => chapterLabel(item.plannedPayoffChapter) === chapter)
    .map((item) => ({
      id: `foreshadow-${String(chapter)}-${item.id}`,
      kind: "foreshadow" as const,
      title: `回收伏笔：${item.title}`,
      status: "open" as const,
      detail: `计划第 ${String(chapter)} 章回收`
    }));
}

function threadTasks(
  chapter: number,
  items: readonly { id: string; title: string; status: string; plannedCloseChapter?: string | undefined }[]
): BookPlanTask[] {
  return items
    .filter((item) => item.status === "open")
    .filter((item) => chapterLabel(item.plannedCloseChapter) === chapter)
    .map((item) => ({
      id: `thread-${String(chapter)}-${item.id}`,
      kind: "thread" as const,
      title: `关闭线索：${item.title}`,
      status: "open" as const,
      detail: `计划第 ${String(chapter)} 章关闭`
    }));
}

function statusOf(tasks: readonly BookPlanTask[], gateStatus: "pass" | "warn" | "block"): BookPlanChapterStatus {
  if (gateStatus === "block" || tasks.some((task) => task.status === "blocked")) return "blocked";
  if (gateStatus === "warn" || tasks.length > 0) return "ready";
  return "done";
}

export async function buildBookPlan(realm: WorkspaceRealm, bookInput: string): Promise<BookPlanPayload> {
  const book = bookInput.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  if (book === "") throw new Error("book 必须非空");
  const gate = await buildBookGate(realm, book);
  const foreshadows = await loadForeshadows(realm, FORESHADOW_MAX_BYTES);
  let threads: readonly { id: string; title: string; status: string; plannedCloseChapter?: string | undefined }[] = [];
  try {
    threads = (await listThreads(realm, { book })).items;
  } catch (error) {
    console.error("book plan: 线索台账读取失败，按空处理", error);
    threads = [];
  }
  const chapters: BookPlanChapter[] = gate.chapters.map((entry) => {
    const tasks: BookPlanTask[] = [];
    if (entry.status !== "pass") {
      tasks.push({
        id: `gate-${String(entry.chapter)}`,
        kind: "gate",
        title: entry.status === "block" ? "处理门禁阻止项" : "复核门禁提醒项",
        status: entry.status === "block" ? "blocked" : "open",
        detail: `${String(entry.reasons)} 项原因`
      });
    }
    tasks.push(...foreshadowTasks(book, entry.chapter, foreshadows));
    tasks.push(...threadTasks(entry.chapter, threads));
    const blockers = tasks.filter((task) => task.status === "blocked").map((task) => task.title);
    const name = entry.chapterPath.split("/").at(-1) ?? entry.chapterPath;
    return {
      chapter: entry.chapter,
      title: name.replace(/\.md$/u, ""),
      chapterPath: entry.chapterPath,
      status: statusOf(tasks, entry.status),
      gateStatus: entry.status,
      tasks,
      blockers
    };
  });
  const totals = { chapters: chapters.length, done: 0, ready: 0, blocked: 0 };
  for (const chapter of chapters) totals[chapter.status] += 1;
  return {
    schemaVersion: BOOK_PLAN_SCHEMA_VERSION,
    builtAt: new Date().toISOString(),
    book,
    chapters,
    totals,
    next: chapters.filter((chapter) => chapter.status !== "done").slice(0, 10),
    note: "计划只读编译自门禁、伏笔与线索；不自动改写，也不替代作者判断。"
  };
}

export function buildBookPlanImpact(plan: BookPlanPayload, chapterInput: number): BookPlanImpact {
  const chapter = Number(chapterInput);
  if (!Number.isInteger(chapter) || chapter < 1) throw new Error("chapter 必须是正整数");
  const target = plan.chapters.find((entry) => entry.chapter === chapter);
  if (target === undefined) throw new Error(`第 ${String(chapter)} 章不在计划中`);
  const later = plan.chapters.filter((entry) => entry.chapter > chapter);
  const affected = later.map((entry) => {
    const reasons = ["后续章节需重跑门禁"];
    if (entry.tasks.some((task) => task.kind === "foreshadow")) reasons.push("跨章伏笔回收");
    if (entry.tasks.some((task) => task.kind === "thread")) reasons.push("跨章线索关闭");
    if (entry.gateStatus === "block") reasons.push("该章当前已被门禁阻止");
    return { chapter: entry.chapter, chapterPath: entry.chapterPath, reasons };
  });
  return {
    book: plan.book,
    chapter,
    affected,
    note: "影响分析按章节顺序与任务类型估算；正文实际改动范围仍需作者确认。"
  };
}

export function renderBookPlanMarkdown(plan: BookPlanPayload): string {
  const lines = [
    `# ${plan.book} 全书任务链`,
    "",
    `- 生成时间：${plan.builtAt}`,
    `- 章节：${String(plan.totals.chapters)}（完成 ${String(plan.totals.done)} / 待办 ${String(plan.totals.ready)} / 阻止 ${String(plan.totals.blocked)}）`,
    `- 说明：${plan.note}`,
    "",
    "## 下一步",
    "",
    ...(plan.next.length === 0
      ? ["- 没有待办章节。"]
      : plan.next.map((chapter) => `- 第 ${String(chapter.chapter)} 章 ${chapter.title} [${chapter.status}] ${chapter.tasks.map((task) => task.title).join("；") || "无任务"}`)),
    "",
    "## 逐章任务",
    ""
  ];
  for (const chapter of plan.chapters) {
    lines.push(`### 第 ${String(chapter.chapter)} 章 ${chapter.title}`);
    lines.push("");
    lines.push(`- 状态：${chapter.status}（门禁 ${chapter.gateStatus}）`);
    if (chapter.tasks.length === 0) lines.push("- 任务：无");
    else for (const task of chapter.tasks) lines.push(`- [${task.status}] ${task.title}：${task.detail}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export async function exportBookPlan(realm: WorkspaceRealm, bookInput: string, confirm: boolean): Promise<BookPlanExportResult> {
  if (confirm !== true) throw new Error("导出全书任务链需要 confirm: true");
  const plan = await buildBookPlan(realm, bookInput);
  const path = `${PLAN_DIR}/${safeBook(plan.book)}.md`;
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error(`${path} 不在工作区内`);
  const content = renderBookPlanMarkdown(plan);
  await realm.fs.writeText(target, content, undefined, undefined, realm.sandboxPolicy.resolve({ session: realm.agent.session }));
  return { path, bytes: new TextEncoder().encode(content).length, chapters: plan.chapters.length };
}
