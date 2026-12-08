import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { listThreads, submitThreads, type ThreadInput } from "./services/threads.js";
import { THREAD_TYPES } from "./services/threads-contract.js";

export const OH_STORY_THREADS_TOOL_NAME = "oh_story_threads";
export const OH_STORY_THREADS_OPS = ["prepare", "submit"] as const;

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryThreadsTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_THREADS_TOOL_NAME,
    description: "Cross-chapter thread ledger for a novel: op=\"prepare\" lists open suspense/emotion/info/promise threads (including read-only foreshadow projections); op=\"submit\" records model-found threads with verbatim evidence quotes from chapter files. The plugin validates each quote and stores the ledger in .oh-story/threads.json; it never edits chapters or foreshadow status. Use it when the author asks what promises are still open across chapters, or after reading chapters to register a cross-chapter responsibility.",
    parameters: {
      op: { type: "string", required: true, enum: [...OH_STORY_THREADS_OPS] },
      book: { type: "string", description: "可选的工作区相对书目录，如 长夜行；submit 时写入该书的归属。" },
      items: {
        type: "array",
        description: "submit 时的线索；每条至少一条能在文件里逐字找到的 evidence。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            title: { type: "string", required: true, description: "一句可识别的线索名，如 铜钥匙的来历。" },
            type: { type: "string", required: true, enum: [...THREAD_TYPES], description: "suspense 悬念 / emotion 情感 / info 信息 / promise 承诺。" },
            description: { type: "string", description: "这条线索为什么还没关闭、读者在等什么。" },
            openedChapter: { type: "string", description: "埋下它的章，如 第3章 或 正文/第3章 门后.md。" },
            plannedCloseChapter: { type: "string", description: "计划回收的章，可留空。" },
            importance: { type: "integer", description: "1–5，5 最重要；默认 3。" },
            evidence: {
              type: "array",
              description: "逐字证据；path 为工作区相对路径。",
              items: {
                type: "object",
                additionalProperties: false,
                properties: {
                  path: { type: "string", required: true },
                  quote: { type: "string", required: true }
                }
              }
            }
          }
        }
      }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          op: { type: "string", required: true, enum: [...OH_STORY_THREADS_OPS] },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_threads requires a calling DSH Agent.");
      if (!OH_STORY_THREADS_OPS.includes(args.op)) throw new Error(`未知操作：${String(args.op)}`);
      const realm = await realmForAgent(exec.agent);
      if (args.op === "prepare") {
        const payload = await listThreads(realm, { status: "open", book: args.book });
        const lines = [
          `<oh-story-threads book="${String(args.book ?? "")}">`,
          "这是跨章线索台账。逐条判断哪些悬念/情感/信息/承诺仍未关闭；不要按关键词匹配，也不要重复登记伏笔投影。",
          "提交用 op:\"submit\"；每条至少带一条能在文件里逐字找到的 evidence（path + quote），插件会校验引用与行号。",
          ...(payload.items.length === 0 ? ["", "（当前没有未关闭的线索）"] : ["", ...payload.items.map((item) =>
            `- [${item.type}] ${item.title}${item.openedChapter === undefined ? "" : `（起于 ${item.openedChapter}）`}${item.plannedCloseChapter === undefined ? "" : `（计划 ${item.plannedCloseChapter} 回收）`}${item.source === "foreshadow" ? "（伏笔投影）" : ""}`
          )]),
          "</oh-story-threads>"
        ];
        return { op: args.op, message: lines.join("\n") };
      }
      const inputs = (args.items ?? []) as readonly ThreadInput[];
      const result = await submitThreads(realm, inputs, args.book);
      return {
        op: args.op,
        message: [
          `<oh-story-threads-result created="${String(result.created)}" updated="${String(result.updated)}">`,
          `已写入 .oh-story/threads.json：新增 ${String(result.created)} 条，更新 ${String(result.updated)} 条。`,
          "章节与伏笔状态都未改动；作者可在「线索台账」面板查看、跳证据行或关闭。",
          "</oh-story-threads-result>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryThreadsTool(context: Context): void {
  context.tools.register(createOhStoryThreadsTool());
}
