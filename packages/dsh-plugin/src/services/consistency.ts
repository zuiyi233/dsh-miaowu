import type { WorkspaceRealm } from "../workspace-route.js";
import { WorkspaceHttpError } from "../workspace-route.js";
import {
  CONSISTENCY_RULESET_VERSION,
  CONSISTENCY_SCHEMA_VERSION,
  type ConsistencyCheckOptions,
  type ConsistencyReport,
  type ConsistencySnoozeInput,
  type ConsistencySnoozeResult,
} from "./consistency-contract.js";

/** Placeholder until the deterministic rule engine lands. */
export async function checkConsistency(
  realm: WorkspaceRealm,
  options: ConsistencyCheckOptions = {}
): Promise<ConsistencyReport> {
  void realm;
  void options;
  await Promise.resolve();
  return {
    schemaVersion: CONSISTENCY_SCHEMA_VERSION,
    rulesetVersion: CONSISTENCY_RULESET_VERSION,
    generatedAt: new Date().toISOString(),
    readOnly: true,
    book: {
      title: "",
      root: "",
      settingFiles: 0,
      entities: 0,
      relations: 0,
      timeline: 0,
      trackingStateRevision: null,
      trackingLastChapter: null
    },
    chapter: null,
    chapters: [],
    findings: [],
    counts: { P1: 0, P2: 0, snoozed: 0 },
    skipped: ["尚未实现。"]
  };
}

export async function snoozeConsistencyFinding(
  realm: WorkspaceRealm,
  input: ConsistencySnoozeInput
): Promise<ConsistencySnoozeResult> {
  void realm;
  void input;
  await Promise.resolve();
  throw new WorkspaceHttpError(501, "一致性忽略规则尚未实现。");
}
