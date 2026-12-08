import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { buildBookGate, buildChapterGate } from "./services/chapter-gate.js";

export const OH_STORY_CHAPTER_GATE_TOOL_NAME = "oh_story_chapter_gate";

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryChapterGateTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_CHAPTER_GATE_TOOL_NAME,
    description: "Read-only completion gate. Pass chapter for one chapter (pass/warn/block with reasons); omit chapter for a whole-book summary of every chapter. Use it before declaring a chapter or book complete; it writes nothing.",
    parameters: {
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" },
      chapter: { type: "integer", description: "章号，如 12；省略则返回全书门禁总览。" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          status: { type: "string", required: true, enum: ["pass", "warn", "block"] },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_chapter_gate requires a calling DSH Agent.");
      const realm = await realmForAgent(exec.agent);
      if (args.chapter === undefined) {
        const summary = await buildBookGate(realm, args.book);
        return {
          status: summary.status,
          message: [
            `<oh-story-book-gate book="${summary.book}" status="${summary.status}">`,
            `通过 ${String(summary.counts.pass)} / 提醒 ${String(summary.counts.warn)} / 阻止 ${String(summary.counts.block)}`,
            ...summary.chapters.filter((chapter) => chapter.status !== "pass").slice(0, 20).map((chapter) => `- 第 ${String(chapter.chapter)} 章 [${chapter.status}] ${String(chapter.reasons)} 项：${chapter.chapterPath}`),
            summary.chapters.some((chapter) => chapter.status !== "pass") ? "先处理阻止项；提醒项可人工判断。" : "全书没有未通过章节。",
            "</oh-story-book-gate>"
          ].join("\n")
        };
      }
      const gate = await buildChapterGate(realm, { book: String(args.book ?? ""), chapter: Number(args.chapter) });
      return {
        status: gate.status,
        message: [
          `<oh-story-chapter-gate chapter="${String(gate.chapter)}" status="${gate.status}">`,
          gate.chapterPath === null ? "没有找到本章正文。" : `章节：${gate.chapterPath}`,
          ...(gate.reasons.length === 0
            ? ["没有拦截项，可以标完成。"]
            : gate.reasons.map((reason) => `- [${reason.severity}] ${reason.message}`)),
          "</oh-story-chapter-gate>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryChapterGateTool(context: Context): void {
  context.tools.register(createOhStoryChapterGateTool());
}
