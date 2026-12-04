export const OH_STORY_PRODUCTION_TOOL_NAME = "oh_story_production";

export const PRODUCTION_INTENT_ACTIONS = [
  "open_section",
  "focus_target",
  "set_sequence",
  "track_job"
] as const;

export const PRODUCTION_INTENT_SECTIONS = ["shots", "assets", "tasks", "sequence", "canvas"] as const;
// music:配乐/音频适配器(comfyui-music、minimax-music)与 image/video 同走 track_job;
// 此前缺 music 会导致 Agent 无法追踪音乐任务,产量面板的 music 行恒为空。
export const PRODUCTION_INTENT_JOB_KINDS = ["image", "video", "composition", "music"] as const;

export type ProductionIntentAction = typeof PRODUCTION_INTENT_ACTIONS[number];
export type ProductionIntentSection = typeof PRODUCTION_INTENT_SECTIONS[number];
export type ProductionIntentJobKind = typeof PRODUCTION_INTENT_JOB_KINDS[number];

export interface ProductionIntentArgs {
  readonly action: ProductionIntentAction;
  readonly episode: string;
  readonly section?: ProductionIntentSection | undefined;
  readonly targetId?: string | undefined;
  readonly shotIds?: readonly string[] | undefined;
  readonly jobId?: string | undefined;
  readonly jobKind?: ProductionIntentJobKind | undefined;
  readonly expectedOutputs?: number | undefined;
  /** Agent track 时声明的确认产出文件名;工作台按 token 语义做确认前关联提示。 */
  readonly outputs?: readonly string[] | undefined;
  readonly prompt?: string | undefined;
}

export type ValidatedProductionIntent =
  | {
      readonly action: "open_section";
      readonly episode: string;
      readonly section: ProductionIntentSection;
    }
  | {
      readonly action: "focus_target";
      readonly episode: string;
      readonly targetId: string;
      readonly section?: ProductionIntentSection | undefined;
    }
  | {
      readonly action: "set_sequence";
      readonly episode: string;
      readonly shotIds: readonly string[];
    }
  | {
      readonly action: "track_job";
      readonly episode: string;
      readonly jobId: string;
      readonly targetId: string;
      readonly jobKind: ProductionIntentJobKind;
      readonly expectedOutputs?: number | undefined;
      /** Agent 声明的产出文件名;工作台用它做确认前关联提示与成果计数。 */
      readonly outputs?: readonly string[] | undefined;
      readonly prompt?: string | undefined;
    };

function requiredText(value: string | undefined, field: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new Error(`oh_story_production ${field} is required for this action.`);
  if (normalized.length > 512) throw new Error(`oh_story_production ${field} is too long.`);
  return normalized;
}

/** Validate the cross-runtime UI intent without reading or mutating workspace state. */
export function validateProductionIntent<A extends ProductionIntentAction>(
  args: ProductionIntentArgs & { readonly action: A }
): Extract<ValidatedProductionIntent, { readonly action: A }>;
export function validateProductionIntent(args: ProductionIntentArgs): ValidatedProductionIntent;
export function validateProductionIntent(args: ProductionIntentArgs): ValidatedProductionIntent {
  const episode = args.episode.trim().replaceAll("\\", "/").replace(/\/$/u, "");
  if (!/^剧集\/EP\d{3,}$/u.test(episode)) {
    throw new Error("oh_story_production episode must use the creator path form 剧集/EP001.");
  }
  if (args.action === "open_section") {
    if (args.section === undefined) throw new Error("oh_story_production section is required for open_section.");
    return { action: args.action, episode, section: args.section };
  }
  if (args.action === "focus_target") {
    return { action: args.action, episode, targetId: requiredText(args.targetId, "targetId"), section: args.section };
  }
  if (args.action === "set_sequence") {
    const shotIds = args.shotIds?.map((value) => value.trim()).filter((value) => value !== "") ?? [];
    if (shotIds.length === 0) throw new Error("oh_story_production shotIds must contain at least one shot for set_sequence.");
    if (shotIds.length > 500 || new Set(shotIds).size !== shotIds.length || shotIds.some((value) => !/^SHOT-[A-Z0-9-]+$/u.test(value))) {
      throw new Error("oh_story_production shotIds must be unique canonical SHOT-* identifiers.");
    }
    return { action: args.action, episode, shotIds };
  }
  // Leave expectedOutputs/prompt undefined when the caller omits them: track_job re-registers a job the
  // workbench already created, and defaulting here would silently reset a batch's count to 1.
  const expectedOutputs = args.expectedOutputs;
  if (expectedOutputs !== undefined && (!Number.isInteger(expectedOutputs) || expectedOutputs < 1 || expectedOutputs > 500)) {
    throw new Error("oh_story_production expectedOutputs must be an integer between 1 and 500.");
  }
  if (args.jobKind === undefined) throw new Error("oh_story_production jobKind is required for track_job.");
  // outputs 运行时来自 JSON,先逐项断言 string 再 trim:非串直接报校验错,不抛 TypeError。
  const rawOutputs = args.outputs as readonly unknown[] | undefined;
  const outputs = rawOutputs?.map((value) => typeof value === "string" ? value.trim() : "").filter((value) => value !== "");
  if (rawOutputs !== undefined && (outputs === undefined || outputs.length === 0 || outputs.length > 16 || outputs.length !== rawOutputs.length)) {
    throw new Error("oh_story_production outputs must be 1-16 non-empty filename strings.");
  }
  const prompt = args.prompt?.trim();
  return {
    action: args.action,
    episode,
    jobId: requiredText(args.jobId, "jobId"),
    targetId: requiredText(args.targetId, "targetId"),
    jobKind: args.jobKind,
    expectedOutputs,
    ...(outputs === undefined ? {} : { outputs }),
    prompt: prompt === "" ? undefined : prompt
  };
}
