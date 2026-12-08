import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { buildRetentionReport } from "./services/retention.js";

export const OH_STORY_RETENTION_TOOL_NAME = "oh_story_retention";

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryRetentionTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_RETENTION_TOOL_NAME,
    description: "Read-only retention check for one book: deterministic heuristics for opening hooks, dialogue density, paragraph length, ending hooks and chapter length. Returns a score per chapter plus the lowest-scoring chapters; it reads no reader data and writes nothing.",
    parameters: {
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          status: { type: "string", required: true, enum: ["pass", "warn", "fail"] },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_retention requires a calling DSH Agent.");
      const report = await buildRetentionReport(await realmForAgent(exec.agent), args.book);
      const status: "pass" | "warn" | "fail" = report.counts.fail > 0 ? "fail" : report.counts.warn > 0 ? "warn" : "pass";
      const lowest = [...report.chapters].sort((left, right) => left.score - right.score).slice(0, 10);
      return {
        status,
        message: [
          `<oh-story-retention book="${report.book}" status="${status}" average="${String(report.averageScore)}">`,
          `通过 ${String(report.counts.pass)} / 提醒 ${String(report.counts.warn)} / 需改 ${String(report.counts.fail)}；平均 ${String(report.averageScore)} 分。`,
          ...lowest.map((chapter) => `- 第 ${String(chapter.chapter)} 章 ${String(chapter.score)} 分：${chapter.reasons.join("；")}（${chapter.chapterPath}）`),
          report.note,
          "</oh-story-retention>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryRetentionTool(context: Context): void {
  context.tools.register(createOhStoryRetentionTool());
}
