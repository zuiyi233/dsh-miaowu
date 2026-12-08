import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import {
  pendingForeshadowItems,
  submitForeshadowJudgments,
  type ForeshadowJudgmentInput
} from "./services/auto-review.js";
import type { WorkspaceRealm } from "./workspace-route.js";

export const OH_STORY_FORESHADOW_REVIEW_TOOL_NAME = "oh_story_foreshadow_review";

export const OH_STORY_FORESHADOW_REVIEW_OPS = ["prepare", "submit"] as const;
export type OhStoryForeshadowReviewOp = (typeof OH_STORY_FORESHADOW_REVIEW_OPS)[number];

const MAX_CHAPTER_CHARS = 60_000;

/** 与 task-tool.ts 同款：直接从调用 Agent 构建 realm，子 Agent 亦可提交。 */
async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

function requireChapter(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error("chapter 必须是工作区相对的章节路径（如 书名/正文/第1章.md）。");
  return value.trim().replaceAll("\\", "/");
}

function prepareText(chapterPath: string, items: readonly { id: string; title: string; description?: string | undefined; status: string; plannedPayoffChapter?: string | undefined }[], chapterText: string | null): string {
  const lines = [
    `<oh-story-foreshadow-review chapter="${chapterPath}">`,
    `待核对伏笔（${items.length}）：`,
    ...(items.length === 0
      ? ["- 无：清单里没有 planned/planted 条目。"]
      : items.map((item) => `- ${item.id || "(无 id)"} ${item.title}（${item.status}${item.plannedPayoffChapter ? `，计划回收：${item.plannedPayoffChapter}` : ""}）${item.description ? `：${item.description}` : ""}`)),
    "",
    "判断要求：逐条按语义读本章，而不是按标题字面匹配。",
    "- planted：本章自然埋入了该伏笔（人物、物件、承诺、线索、规则都可）。",
    "- echoed：本章呼应或兑现了已埋的伏笔。",
    "- absent：本章确实没有出现。",
    "planted/echoed 必须给出本章原文的逐字引用作为 evidence（不要概括）；插件会校验引用确实在本章里。",
    "判断完调用本工具 op:\"submit\" 提交；提交只形成候选，作者确认后才会改 foreshadows.json。",
    ...(chapterText === null ? [] : ["", "本章正文：", chapterText])
  ];
  return lines.join("\n");
}

export function createOhStoryForeshadowReviewTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_FORESHADOW_REVIEW_TOOL_NAME,
    description: "Model-driven foreshadow review for one saved chapter. Call op=\"prepare\" to read the pending foreshadow list and the chapter text, judge each item semantically (not by title or keyword matching), then call op=\"submit\" with per-item verdicts and verbatim evidence quotes. The plugin validates that each quote exists in the chapter and records candidates only; it never changes foreshadows.json without the author's confirmation.",
    parameters: {
      op: { type: "string", required: true, enum: [...OH_STORY_FORESHADOW_REVIEW_OPS], description: "prepare 读取待核对伏笔与正文；submit 提交模型判断。" },
      chapter: { type: "string", required: true, description: "工作区相对的章节路径，如 长夜行/正文/第1章 雨夜.md。" },
      includeText: { type: "boolean", description: "prepare 时是否附带正文，默认 true。" },
      judgments: {
        type: "array",
        description: "submit 时的逐条判断。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string", description: "伏笔 id；没有 id 时可改用 title。" },
            title: { type: "string", description: "按标题精确匹配清单条目。" },
            kind: { type: "string", required: true, enum: ["planted", "echoed", "absent"] },
            evidence: { type: "string", description: "planted/echoed 必填：本章原文逐字引用。" },
            note: { type: "string", description: "判断理由，可选。" },
            confidence: { type: "string", enum: ["high", "medium", "low"] }
          }
        }
      }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          op: { type: "string", required: true, enum: [...OH_STORY_FORESHADOW_REVIEW_OPS] },
          message: { type: "string", required: true },
          chapterPath: { type: "string" },
          pending: { type: "integer" },
          submittedPath: { type: "string" }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_foreshadow_review requires a calling DSH Agent.");
      if (!OH_STORY_FORESHADOW_REVIEW_OPS.includes(args.op)) throw new Error(`未知 oh_story_foreshadow_review 操作：${String(args.op)}`);
      const chapterPath = requireChapter(args.chapter);
      const realm = await realmForAgent(exec.agent);
      if (args.op === "prepare") {
        const items = await pendingForeshadowItems(realm, chapterPath);
        let chapterText: string | null = null;
        if (args.includeText !== false) {
          try {
            const target = await realm.fs.resolve(chapterPath, { cwd: realm.cwd });
            if (!realm.fs.contains(realm.root, target)) throw new Error("章节不在工作区内");
            const bytes = await realm.fs.readBytes(target, undefined, MAX_CHAPTER_CHARS * 4);
            chapterText = new TextDecoder("utf-8").decode(bytes).slice(0, MAX_CHAPTER_CHARS);
          } catch {
            chapterText = null;
          }
        }
        return {
          op: args.op,
          chapterPath,
          pending: items.length,
          message: prepareText(chapterPath, items, chapterText)
        };
      }
      const judgments = (args.judgments ?? []) as readonly ForeshadowJudgmentInput[];
      if (judgments.length === 0) throw new Error("submit 需要 judgments 数组");
      const result = await submitForeshadowJudgments(realm, chapterPath, judgments);
      const accepted = result.accepted.map((item) => `- ${item.id || item.title}：${item.kind}（第 ${item.line} 行）`);
      const rejected = result.rejected.map((item) => `- ${item.id}：${item.reason}`);
      return {
        op: args.op,
        chapterPath,
        pending: 0,
        submittedPath: result.submittedPath,
        message: [
          `<oh-story-foreshadow-review-result chapter="${chapterPath}">`,
          `已记录 ${result.accepted.length} 条候选（absent ${result.absent} 条），写入 ${result.submittedPath}。`,
          ...(accepted.length > 0 ? ["", "候选：", ...accepted] : []),
          ...(rejected.length > 0 ? ["", "未接受：", ...rejected] : []),
          "foreshadows.json 未改动；请作者在面板确认后落库。",
          "</oh-story-foreshadow-review-result>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryForeshadowReviewTool(context: Context): void {
  context.tools.register(createOhStoryForeshadowReviewTool());
}
