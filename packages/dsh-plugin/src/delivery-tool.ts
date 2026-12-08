import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { checkDeliveryFormat, exportDelivery } from "./services/delivery-export.js";
import { DELIVERY_FORMATS, DELIVERY_PLATFORMS } from "./services/delivery-contract.js";

export const OH_STORY_DELIVERY_TOOL_NAME = "oh_story_delivery";
export const OH_STORY_DELIVERY_OPS = ["check", "export"] as const;

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryDeliveryTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_DELIVERY_TOOL_NAME,
    description: "Novel delivery export and platform format check. op=\"check\" validates the book's chapters for a platform (qidian/fanqie/qimao/jjwxc/zhihu); op=\"export\" writes EPUB 3, DOCX or TXT into {book}/发布/ without overwriting existing files. Export requires confirm=true.",
    parameters: {
      op: { type: "string", required: true, enum: [...OH_STORY_DELIVERY_OPS] },
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" },
      format: { type: "string", enum: [...DELIVERY_FORMATS] },
      platform: { type: "string", enum: [...DELIVERY_PLATFORMS] },
      cover: { type: "string", description: "EPUB 可选封面：工作区相对路径，PNG/JPEG，≤5MB。" },
      metadata: { type: "object", additionalProperties: true, description: "可选元数据：title/author/description/language。" },
      fromChapter: { type: "integer", description: "可选起始章号。" },
      toChapter: { type: "integer", description: "可选结束章号。" },
      volume: { type: "string", description: "可选分卷标签，写入产物文件名。" },
      confirm: { type: "boolean" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          message: { type: "string", required: true },
          path: { type: "string" },
          status: { type: "string" }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: (args) => args.op === "check",
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_delivery requires a calling DSH Agent.");
      const realm = await realmForAgent(exec.agent);
      const book = String(args.book ?? "");
      if (args.op === "check") {
        const check = await checkDeliveryFormat(realm, { book, platform: args.platform });
        return {
          status: check.status,
          message: [
            `<oh-story-delivery op="check" status="${check.status}" platform="${check.platform}">`,
            `${check.platformLabel} · ${String(check.chapters)} 章 / ${String(check.totalChars)} 字`,
            ...check.items.map((item) => `- [${item.status}] ${item.chapter === undefined ? "" : `${item.chapter}：`}${item.message}`),
            "</oh-story-delivery>"
          ].join("\n")
        };
      }
      const result = await exportDelivery(realm, {
        book,
        format: args.format,
        platform: args.platform,
        cover: args.cover,
        metadata: args.metadata,
        fromChapter: args.fromChapter,
        toChapter: args.toChapter,
        volume: args.volume,
        confirm: args.confirm
      });
      return {
        path: result.path,
        message: [
          `<oh-story-delivery op="export" format="${result.format}">`,
          `已写入 ${result.path}（${String(result.bytes)} 字节，${String(result.chapters)} 章）。`,
          ...(result.check === null ? [] : [`格式检查：${result.check.platformLabel} ${result.check.status}`]),
          "</oh-story-delivery>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryDeliveryTool(context: Context): void {
  context.tools.register(createOhStoryDeliveryTool());
}
