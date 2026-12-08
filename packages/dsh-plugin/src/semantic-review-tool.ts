import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import {
  prepareSemanticReview,
  stageSemanticFindingTask,
  submitSemanticReview,
  type SemanticFindingInput
} from "./services/semantic-review.js";
import { SEMANTIC_REVIEW_KINDS, SEMANTIC_REVIEW_LEVELS } from "./services/semantic-review-contract.js";
import type { WorkspaceRealm } from "./workspace-route.js";

export const OH_STORY_SEMANTIC_REVIEW_TOOL_NAME = "oh_story_semantic_review";
export const OH_STORY_SEMANTIC_REVIEW_OPS = ["prepare", "submit", "stage_fix"] as const;

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStorySemanticReviewTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_SEMANTIC_REVIEW_TOOL_NAME,
    description: "Model-driven semantic review for one chapter or one blueprint. op=\"prepare\" returns the target text plus rule findings and workspace context; judge semantically, then op=\"submit\" with findings that each carry a verbatim evidence quote. The plugin validates the quote and stores results under .oh-story/semantic-review/; it never edits the target or replaces the deterministic rules. Use kind=\"consistency\" for 正文/*.md and kind=\"blueprint\" for 大纲/*.md.",
    parameters: {
      op: { type: "string", required: true, enum: [...OH_STORY_SEMANTIC_REVIEW_OPS] },
      kind: { type: "string", required: true, enum: [...SEMANTIC_REVIEW_KINDS], description: "consistency 复核正文；blueprint 校验大纲。" },
      target: { type: "string", required: true, description: "工作区相对路径：consistency 用 书/正文/第X章.md，blueprint 用 书/大纲/文件.md。" },
      fingerprint: { type: "string", description: "stage_fix 时对应审阅记录里的 finding fingerprint。" },
      content: { type: "string", description: "stage_fix 时给出修复后的目标文件完整正文；有 content 才能被作者一键应用。" },
      findings: {
        type: "array",
        description: "submit 时的 findings；每条必须有目标文件里的逐字 evidence。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            level: { type: "string", required: true, enum: [...SEMANTIC_REVIEW_LEVELS] },
            category: { type: "string", required: true, description: "问题类别，如 人物位置/时间线/动机/规则/爽点。" },
            message: { type: "string", required: true, description: "一句可执行的问题描述。" },
            evidence: { type: "string", required: true, description: "目标文件里的逐字引用。" },
            suggestion: { type: "string", description: "可选修法。" }
          }
        }
      }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          op: { type: "string", required: true, enum: [...OH_STORY_SEMANTIC_REVIEW_OPS] },
          message: { type: "string", required: true },
          kind: { type: "string" },
          target: { type: "string" },
          path: { type: "string" }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_semantic_review requires a calling DSH Agent.");
      if (!OH_STORY_SEMANTIC_REVIEW_OPS.includes(args.op)) throw new Error(`未知操作：${String(args.op)}`);
      const realm = await realmForAgent(exec.agent);
      if (args.op === "prepare") {
        const { prepared, message } = await prepareSemanticReview(realm, args.kind, args.target);
        return { op: args.op, kind: prepared.kind, target: prepared.target, message };
      }
      if (args.op === "stage_fix") {
        const staged = await stageSemanticFindingTask(realm, {
          kind: args.kind,
          target: args.target,
          fingerprint: args.fingerprint,
          confirm: true,
          content: args.content
        });
        return {
          op: args.op,
          kind: args.kind,
          target: args.target,
          path: staged.candidateId,
          message: [
            `<oh-story-semantic-review-result kind="${args.kind}" target="${args.target}">`,
            `已登记待改候选：${staged.title}`,
            staged.hasContent ? "候选带修复后的完整正文，作者可在任务面板确认应用。" : "候选只有问题描述；补 content 后重新提交才能直接应用。",
            "</oh-story-semantic-review-result>"
          ].join(String.fromCharCode(10))
        };
      }
      const findings = (args.findings ?? []) as readonly SemanticFindingInput[];
      const result = await submitSemanticReview(realm, args.kind, args.target, findings);
      return {
        op: args.op,
        kind: args.kind,
        target: args.target,
        path: result.path,
        message: [
          `<oh-story-semantic-review-result kind="${args.kind}" target="${args.target}">`,
          `已记录 ${result.accepted.length} 条语义 finding，写入 ${result.path}。`,
          ...result.accepted.map((finding) => `- ${finding.level} ${finding.category}：${finding.message}（第 ${finding.line} 行${finding.status === "regressed" ? "，复发" : ""}）`),
          ...(result.rejected.length > 0 ? ["", "未接受：", ...result.rejected.map((item) => `- ${item.reason}`)] : []),
          "目标文件未改动；作者在「语义审阅」面板查看、忽略或登记待改。",
          "</oh-story-semantic-review-result>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStorySemanticReviewTool(context: Context): void {
  context.tools.register(createOhStorySemanticReviewTool());
}
