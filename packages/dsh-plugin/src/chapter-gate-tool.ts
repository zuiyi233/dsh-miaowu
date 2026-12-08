import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { buildChapterGate } from "./services/chapter-gate.js";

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
    description: "Read-only completion gate for one novel chapter. Returns pass/warn/block with reasons: open P1 findings, stale evidence, tracking behind, missing semantic review, due/overdue foreshadows, stale benchmark. Use it before declaring a chapter complete; it writes nothing.",
    parameters: {
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" },
      chapter: { type: "integer", required: true, description: "章号，如 12。" }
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
