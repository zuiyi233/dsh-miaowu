import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import {
  abandonRevisionBranch,
  applyRevisionMerge,
  commitRevisionBranch,
  createRevisionBranch,
  listRevisionBranches,
  previewRevisionMerge
} from "./services/revisions.js";

export const OH_STORY_REVISIONS_TOOL_NAME = "oh_story_prose_branch";

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryRevisionsTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_REVISIONS_TOOL_NAME,
    description: "Chapter-level prose branches. list/create inspect or open a branch; commit writes chapter changes into the branch only; preview checks a three-way merge without writing; apply requires confirm and an explicit choice for every conflict; abandon closes an unused branch. It never edits the main manuscript before apply.",
    parameters: {
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" },
      action: { type: "string", required: true, enum: ["list", "create", "commit", "preview", "apply", "abandon"], description: "要执行的分支动作。" },
      name: { type: "string", description: "分支名；list 之外必填。" },
      changes: {
        type: "array",
        description: "commit 时的章节改动：path 必须是 {book}/正文/*.md，content 为完整正文。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            path: { type: "string", required: true },
            content: { type: "string", required: true }
          }
        }
      },
      choices: {
        type: "array",
        description: "apply 时每个冲突的选择：branch 用分支稿，main 保留主稿。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            path: { type: "string", required: true },
            choice: { type: "string", required: true, enum: ["branch", "main"] }
          }
        }
      },
      confirm: { type: "boolean", description: "apply/abandon 必须为 true。" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          status: { type: "string", required: true, enum: ["ok", "clean", "conflict", "empty"] },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_prose_branch requires a calling DSH Agent.");
      const realm = await realmForAgent(exec.agent);
      const book = String(args.book ?? "");
      const name = String(args.name ?? "").trim();
      const action = String(args.action ?? "");
      const changes = Array.isArray(args.changes)
        ? args.changes.map((entry) => {
          const record = entry as { readonly path?: unknown; readonly content?: unknown };
          return { path: typeof record.path === "string" ? record.path : "", content: typeof record.content === "string" ? record.content : "" };
        })
        : [];
      const choices = Object.fromEntries(
        (Array.isArray(args.choices) ? args.choices : []).flatMap((entry) => {
          const record = entry as { readonly path?: unknown; readonly choice?: unknown };
          return typeof record.path === "string" && (record.choice === "branch" || record.choice === "main")
            ? [[record.path, record.choice] as const]
            : [];
        })
      );
      if (action === "list") {
        const result = await listRevisionBranches(realm, book);
        return {
          status: "ok" as const,
          message: [
            `<oh-story-prose-branches book="${result.book}" count="${String(result.branches.length)}">`,
            ...result.branches.map((branch) => `- ${branch.name} [${branch.status}] ${String(branch.files)} 个文件，更新于 ${branch.updatedAt}`),
            "</oh-story-prose-branches>"
          ].join("\n")
        };
      }
      if (action === "create") {
        const branch = await createRevisionBranch(realm, { book, name });
        return { status: "ok" as const, message: `已创建分支 ${branch.name}。` };
      }
      if (action === "commit") {
        const branch = await commitRevisionBranch(realm, { book, name, changes });
        return { status: "ok" as const, message: `已提交 ${String(branch.files)} 个章节文件到分支 ${branch.name}。` };
      }
      if (action === "preview") {
        const preview = await previewRevisionMerge(realm, { book, name });
        return {
          status: preview.result,
          message: [
            `<oh-story-prose-merge branch="${preview.branch}" result="${preview.result}">`,
            `可直接合并 ${String(preview.clean.length)}，冲突 ${String(preview.conflicts.length)}，无变化 ${String(preview.unchanged.length)}。`,
            ...preview.conflicts.map((conflict) => `- 冲突：${conflict.path}`),
            "</oh-story-prose-merge>"
          ].join("\n")
        };
      }
      if (action === "apply") {
        const result = await applyRevisionMerge(realm, { book, name, confirm: args.confirm === true, choices });
        return { status: "ok" as const, message: `已应用分支 ${result.branch}：写入 ${String(result.written.length)}，保留主稿 ${String(result.kept.length)}。` };
      }
      if (action === "abandon") {
        const branch = await abandonRevisionBranch(realm, { book, name, confirm: args.confirm === true });
        return { status: "ok" as const, message: `已放弃分支 ${branch.name}。` };
      }
      throw new Error(`未知 action：${action}`);
    }
  });
}

export function registerOhStoryRevisionsTool(context: Context): void {
  context.tools.register(createOhStoryRevisionsTool());
}
