import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { buildBookPlan, buildBookPlanImpact } from "./services/book-plan.js";

export const OH_STORY_BOOK_PLAN_TOOL_NAME = "oh_story_book_plan";

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryBookPlanTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_BOOK_PLAN_TOOL_NAME,
    description: "Read-only whole-book task graph. Omit chapter for per-chapter tasks compiled from the book gate, due foreshadows and open threads; pass chapter for the downstream impact of editing it. It writes nothing.",
    parameters: {
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" },
      chapter: { type: "integer", description: "章号；传入则返回该章改动对后续章节的影响。" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          status: { type: "string", required: true, enum: ["clear", "ready", "blocked"] },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_book_plan requires a calling DSH Agent.");
      const realm = await realmForAgent(exec.agent);
      const plan = await buildBookPlan(realm, String(args.book ?? ""));
      if (args.chapter !== undefined) {
        const impact = buildBookPlanImpact(plan, Number(args.chapter));
        return {
          status: "ready" as const,
          message: [
            `<oh-story-book-plan-impact book="${impact.book}" chapter="${String(impact.chapter)}" affected="${String(impact.affected.length)}">`,
            ...impact.affected.slice(0, 30).map((entry) => `- 第 ${String(entry.chapter)} 章：${entry.reasons.join("；")}`),
            impact.note,
            "</oh-story-book-plan-impact>"
          ].join("\n")
        };
      }
      const status = plan.totals.blocked > 0 ? "blocked" as const : plan.totals.ready > 0 ? "ready" as const : "clear" as const;
      return {
        status,
        message: [
          `<oh-story-book-plan book="${plan.book}" status="${status}">`,
          `章节 ${String(plan.totals.chapters)}：完成 ${String(plan.totals.done)} / 待办 ${String(plan.totals.ready)} / 阻止 ${String(plan.totals.blocked)}。`,
          ...plan.next.map((chapter) => `- 第 ${String(chapter.chapter)} 章 ${chapter.title} [${chapter.status}]：${chapter.tasks.map((task) => task.title).join("；") || "无任务"}`),
          plan.note,
          "</oh-story-book-plan>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryBookPlanTool(context: Context): void {
  context.tools.register(createOhStoryBookPlanTool());
}
