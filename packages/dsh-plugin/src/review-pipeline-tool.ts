import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { buildReviewPipeline, recordReviewFeedback } from "./services/review-pipeline.js";

export const OH_STORY_REVIEW_PIPELINE_TOOL_NAME = "oh_story_review_pipeline";

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

export function createOhStoryReviewPipelineTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_REVIEW_PIPELINE_TOOL_NAME,
    description: "Merged review queue for one chapter: deterministic rule findings plus open semantic findings, ranked by level, confidence, recurrence and author feedback. Use feedback with a reason to down-rank false positives; it never deletes review records.",
    parameters: {
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" },
      chapter: { type: "integer", description: "章号；省略则检查当前最新章。" },
      feedback_key: { type: "string", description: "要登记反馈的 finding key；只在登记反馈时传。" },
      feedback_reason: { type: "string", enum: ["false-positive", "wont-fix", "style", "deferred"], description: "反馈原因。" },
      feedback_note: { type: "string", description: "可选备注，最多 300 字。" }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          status: { type: "string", required: true, enum: ["ok", "clear", "attention"] },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_review_pipeline requires a calling DSH Agent.");
      const realm = await realmForAgent(exec.agent);
      const chapter = args.chapter === undefined ? undefined : Number(args.chapter);
      if (typeof args.feedback_key === "string" && args.feedback_key !== "") {
        if (typeof args.feedback_reason !== "string") throw new Error("登记反馈需要 feedback_reason");
        const record = await recordReviewFeedback(realm, {
          book: String(args.book ?? ""),
          chapter,
          key: args.feedback_key,
          reason: args.feedback_reason,
          note: typeof args.feedback_note === "string" ? args.feedback_note : undefined,
          confirm: true
        });
        return { status: "ok" as const, message: `已登记反馈 ${record.reason}：${record.key}` };
      }
      const pipeline = await buildReviewPipeline(realm, { book: String(args.book ?? ""), chapter });
      const status = pipeline.items.some((item) => item.level === "P1") ? "attention" as const : pipeline.items.length > 0 ? "attention" as const : "clear" as const;
      return {
        status,
        message: [
          `<oh-story-review-pipeline book="${pipeline.book}" chapter="${pipeline.chapterPath ?? ""}" status="${status}">`,
          `规则 ${String(pipeline.stageCounts.rule)} / 语义 ${String(pipeline.stageCounts.semantic)}；已登记反馈 ${String(pipeline.feedbackCount)}。`,
          ...pipeline.items.slice(0, 15).map((item) => `- [${item.level} ${item.stage} conf=${item.confidence.toFixed(2)}] ${item.message}（${item.evidence[0]?.path ?? ""}:${String(item.evidence[0]?.line ?? 0)}）`),
          pipeline.note,
          "</oh-story-review-pipeline>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryReviewPipelineTool(context: Context): void {
  context.tools.register(createOhStoryReviewPipelineTool());
}
