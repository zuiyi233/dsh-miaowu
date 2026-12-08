import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Context } from "@deepseek-ai/cordis";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";
import type { WorkspaceRealm } from "./workspace-route.js";
import { createStateLedgerDraft, prepareStateLedger, submitStateLedger } from "./services/state-ledger.js";
import { STATE_ENTITY_TYPES } from "./services/state-ledger-contract.js";

export const OH_STORY_STATE_TOOL_NAME = "oh_story_state";
export const OH_STORY_STATE_OPS = ["prepare", "draft", "submit"] as const;

async function realmForAgent(agent: Agent): Promise<WorkspaceRealm> {
  const cwd = agent.session.header.cwd;
  if (cwd === undefined) throw new Error("当前 DSH 会话没有工作目录。");
  const fs = agent.ctx.get("fs");
  const sandboxPolicy = agent.ctx.get("sandboxPolicy");
  if (fs === undefined || sandboxPolicy === undefined) throw new Error("DSH 文件系统当前不可用。");
  return { agent, fs, sandboxPolicy, cwd, root: await fs.resolve(cwd) };
}

const EVIDENCE_SCHEMA = {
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
} as const;

export function createOhStoryStateTool(): ToolDefinition {
  return defineTool({
    name: OH_STORY_STATE_TOOL_NAME,
    description: "Structured state ledger for a novel: characters, locations, factions, rules and timeline events with stable ids and verbatim evidence. op=\"prepare\" lists the current ledger plus rule-based candidates from 设定/ and optionally one chapter's text; op=\"draft\" writes .oh-story/state/drafts/{book}.json for author review; op=\"submit\" upserts entries after validating every evidence quote, relation endpoint and event participant. Writes .oh-story/state/{book}.json; never edits chapters or 设定/ files.",
    parameters: {
      op: { type: "string", required: true, enum: [...OH_STORY_STATE_OPS] },
      book: { type: "string", required: true, description: "工作区相对书目录，如 长夜行。" },
      chapterPath: { type: "string", description: "prepare 时可选的本章路径，用于把正文放进提取上下文。" },
      entities: {
        type: "array",
        description: "submit 时的实体；改别名不换 id。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string" },
            type: { type: "string", required: true, enum: [...STATE_ENTITY_TYPES] },
            name: { type: "string", required: true },
            aliases: { type: "array", items: { type: "string" } },
            status: { type: "string", enum: ["active", "dead", "missing", "sealed", "archived"] },
            firstChapter: { type: "integer" },
            lastChapter: { type: "integer" },
            fields: { type: "object", additionalProperties: true },
            evidence: { ...EVIDENCE_SCHEMA, required: true }
          }
        }
      },
      relations: {
        type: "array",
        description: "submit 时的关系；from/to 必须是实体 id。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string" },
            from: { type: "string", required: true },
            to: { type: "string", required: true },
            kind: { type: "string", required: true },
            sinceChapter: { type: "integer" },
            status: { type: "string", enum: ["active", "broken", "secret"] },
            evidence: { ...EVIDENCE_SCHEMA, required: true }
          }
        }
      },
      rules: {
        type: "array",
        description: "submit 时的世界/势力/角色规则。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string" },
            title: { type: "string", required: true },
            scope: { type: "string", enum: ["world", "faction", "character"] },
            status: { type: "string", enum: ["active", "broken", "retired"] },
            evidence: { ...EVIDENCE_SCHEMA, required: true }
          }
        }
      },
      events: {
        type: "array",
        description: "submit 时的时间线事件；participants 必须是实体 id。",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string" },
            chapter: { type: "integer", required: true },
            storyTime: { type: "string" },
            participants: { type: "array", items: { type: "string" } },
            location: { type: "string" },
            summary: { type: "string", required: true },
            evidence: { ...EVIDENCE_SCHEMA, required: true }
          }
        }
      }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          op: { type: "string", required: true, enum: [...OH_STORY_STATE_OPS] },
          message: { type: "string", required: true }
        }
      },
      render: (_args, value) => [{ type: "text", text: value.message }]
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (exec.agent === undefined) throw new Error("oh_story_state requires a calling DSH Agent.");
      if (!OH_STORY_STATE_OPS.includes(args.op)) throw new Error(`未知操作：${String(args.op)}`);
      const realm = await realmForAgent(exec.agent);
      if (args.op === "prepare") {
        const prepared = await prepareStateLedger(realm, { book: args.book, chapterPath: args.chapterPath });
        return { op: args.op, message: prepared.message };
      }
      if (args.op === "draft") {
        const draft = await createStateLedgerDraft(realm, args.book);
        return {
          op: args.op,
          message: [
            `<oh-story-state-draft book="${draft.book}" status="${draft.status}">`,
            `已生成 .oh-story/state/drafts：实体 ${String(draft.entities.length)}、关系 ${String(draft.relations.length)}。`,
            "草案未写入台账；作者可在「设定台账」面板应用或驳回，应用前会再校验逐字证据。",
            "</oh-story-state-draft>"
          ].join("\n")
        };
      }
      const result = await submitStateLedger(realm, {
        book: args.book,
        entities: (args.entities ?? []).map((entity) => ({
          ...entity,
          fields: entity.fields === undefined
            ? undefined
            : Object.fromEntries(Object.entries(entity.fields).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value) ?? ""]))
        })),
        relations: args.relations ?? [],
        rules: args.rules ?? [],
        events: args.events ?? []
      });
      return {
        op: args.op,
        message: [
          `<oh-story-state-result book="${String(args.book ?? "")}">`,
          `已写入 .oh-story/state：实体 ${String(result.entities)}、关系 ${String(result.relations)}、规则 ${String(result.rules)}、事件 ${String(result.events)}。`,
          "正文与 设定/ 未改动；作者可在「设定台账」面板查看、停用或跳证据。",
          "</oh-story-state-result>"
        ].join("\n")
      };
    }
  });
}

export function registerOhStoryStateTool(context: Context): void {
  context.tools.register(createOhStoryStateTool());
}
