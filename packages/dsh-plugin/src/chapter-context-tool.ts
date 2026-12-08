import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import { buildChapterContext } from "./services/chapter-context.js";
import type { WorkspaceRealm } from "./workspace-route.js";

export const OH_STORY_CHAPTER_CONTEXT_TOOL_NAME = "oh_story_chapter_context";

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryChapterContextTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_CHAPTER_CONTEXT_TOOL_NAME,
    description: "Assemble a read-only writing context packet for one chapter: its blueprint/细纲 section, the previous chapter tail, due foreshadows, benchmark parameters, open semantic review findings and the list of 设定 files. Use it before drafting a chapter so benchmark parameters and foreshadows are in context; it writes nothing.",
    parameters: {
      book: { type: "string", required: true, description: "工作区相对的书目录，如 长夜行 或 拆文库/长夜行。" },
      chapter: { type: "integer", required: true, description: "要写的章号，如 12。" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          book: { type: "string", required: true },
          chapter: { type: "integer", required: true },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_chapter_context requires a calling DSH Agent.");
      const book = String(args.book ?? "").trim().replaceAll("\\", "/").replace(/\/+$/u, "");
      if (book === "") throw new Error("book 必须是非空的工作区相对路径");
      const realm = await realmForAgent(exec.agent);
      const packet = await buildChapterContext(realm, book, Number(args.chapter));
      return { book: packet.book, chapter: packet.chapter, message: packet.text };
    }
  });
}

export function registerOhStoryChapterContextTool(context: Context): void {
  context.tools.register(createOhStoryChapterContextTool());
}
