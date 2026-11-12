/**
 * 一致性检查 v2 的第三证据源：本书同名拆书 sidecar（`.oh-story/analysis/<书名>.json`）。
 *
 * 边界（务必保持）：
 * - 只读**文件名与本书一致**的 sidecar；其他书的 sidecar 绝不读取（跨书误报红线）。
 * - 只读，绝不写；文件缺失是常态（没拆过书），静默返回 null。
 * - 只在可读且 `schemaVersion` 匹配 STATE_SCHEMA_VERSION 时启用；损坏/过期/超限只记
 *   skipped 说明后降级，不新增报错、不阻塞设定/追踪规则（v1 的两类数据源照常工作）。
 * - sidecar 产出的证据一律标 `source: "sidecar"`；别名歧义索引是它唯一的消费者，
 *   地点冲突索引不吸收 sidecar 的 location 实体（类型判定是启发式的，宁可漏报不误报）。
 */
import type { EntityType } from "./analysis.js";
import {
  basenameOf,
  isRecord,
  readWorkspaceText,
  stripInlineMarkdown,
  validAlias,
  validEntityName
} from "./consistency-index.js";
import type { ConsistencyEvidence } from "./consistency-contract.js";
import { STATE_SCHEMA_VERSION } from "./state-contract.js";
import type { WorkspaceRealm } from "../workspace-route.js";

/** 与 analysis.ts 的 ANALYSIS_ROOT 对齐（本地复制避免反向依赖 analysis 路由层）。 */
const ANALYSIS_SIDECAR_ROOT = ".oh-story/analysis";

const SIDECAR_ENTITY_TYPES: readonly EntityType[] = [
  "character", "faction", "location", "power", "rule", "concept"
];

/** 本书拆书 sidecar 解析出的实体（宽松过滤、宁漏不误）；别名用于扩展别名歧义索引。 */
export interface SidecarEntityInput {
  readonly name: string;
  readonly type: EntityType;
  readonly aliases: readonly { alias: string; evidence: ConsistencyEvidence }[];
  readonly evidence: readonly ConsistencyEvidence[];
}

export interface AnalysisSidecarSource {
  /** sidecar 文件的工作区相对路径（降级说明与证据回退用）。 */
  readonly path: string;
  readonly entities: readonly SidecarEntityInput[];
  readonly relationCount: number;
}

/** sidecar 实体证据：优先透传自带 evidence[0]（拆书源文档行），缺省回退 sidecar 文件；一律标 source。 */
function evidenceFromSidecar(raw: unknown, sidecarPath: string): ConsistencyEvidence {
  if (Array.isArray(raw) && isRecord(raw[0])) {
    const first = raw[0];
    const path = first["path"];
    const line = first["line"];
    if (typeof path === "string" && path !== "" && typeof line === "number"
      && Number.isInteger(line) && line >= 1) {
      return { path, line, source: "sidecar" };
    }
  }
  return { path: sidecarPath, line: 1, source: "sidecar" };
}

function sidecarEntityAliases(raw: unknown, sidecarPath: string): {
  alias: string;
  evidence: ConsistencyEvidence;
}[] {
  if (!Array.isArray(raw)) return [];
  const result: { alias: string; evidence: ConsistencyEvidence }[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = stripInlineMarkdown(item).replace(/[（(].*$/u, "").trim();
    if (!validAlias(cleaned)) continue;
    result.push({ alias: cleaned, evidence: { path: sidecarPath, line: 1, source: "sidecar" } });
  }
  return result;
}

function sidecarEntities(value: Record<string, unknown>, sidecarPath: string): SidecarEntityInput[] {
  const rawEntities = value["entities"];
  if (!Array.isArray(rawEntities)) return [];
  const result: SidecarEntityInput[] = [];
  for (const item of rawEntities) {
    if (!isRecord(item)) continue;
    const name = typeof item["name"] === "string" ? item["name"].trim() : "";
    const type = item["type"];
    if (!validEntityName(name)) continue;
    if (typeof type !== "string" || !SIDECAR_ENTITY_TYPES.includes(type as EntityType)) continue;
    result.push({
      name,
      type: type as EntityType,
      aliases: sidecarEntityAliases(item["aliases"], sidecarPath),
      evidence: [evidenceFromSidecar(item["evidence"], sidecarPath)]
    });
  }
  return result;
}

/**
 * 读取本书同名拆书 sidecar（只读，绝不写）：缺失是常态（没拆过书）静默返回 null；
 * 损坏/schema 过期/超限只记 skipped 后降级，不新增报错、不阻塞设定/追踪规则。
 */
export async function readAnalysisSidecar(
  realm: WorkspaceRealm,
  root: string,
  maxBytes: number,
  skipped: string[]
): Promise<AnalysisSidecarSource | null> {
  const book = root === "" ? basenameOf(realm.cwd) : basenameOf(root);
  if (book === "") return null;
  const sidecarPath = `${ANALYSIS_SIDECAR_ROOT}/${book}.json`;
  const read = await readWorkspaceText(realm, sidecarPath, maxBytes);
  if (read.kind === "missing") return null;
  if (read.kind === "skipped") {
    skipped.push(`拆书 sidecar 已停用：${sidecarPath}（${read.reason}）。`);
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(read.content) as unknown;
  } catch {
    skipped.push(`拆书 sidecar 已停用：${sidecarPath} 不是合法 JSON，请重新解析拆文库。`);
    return null;
  }
  if (!isRecord(value)) {
    skipped.push(`拆书 sidecar 已停用：${sidecarPath} 顶层不是对象。`);
    return null;
  }
  if (value["schemaVersion"] !== STATE_SCHEMA_VERSION) {
    skipped.push(`拆书 sidecar 已停用：${sidecarPath} schemaVersion 不是 ${String(STATE_SCHEMA_VERSION)}，请重新解析拆文库。`);
    return null;
  }
  if (!Array.isArray(value["entities"]) || !Array.isArray(value["relations"])) {
    skipped.push(`拆书 sidecar 已停用：${sidecarPath} 的 entities/relations 结构不合法。`);
    return null;
  }
  return {
    path: sidecarPath,
    entities: sidecarEntities(value, sidecarPath),
    relationCount: value["relations"].length
  };
}
