/**
 * 设定台账：把角色/地点/势力/规则/时间线从 markdown 里抽成可校验的结构化状态。
 *
 * 模型提交必须带逐字证据；插件只校验证据、引用与格式，不替模型判断剧情。
 * 台账写 `.oh-story/state/{book}.json`，不覆盖作者的 `设定/` 文档。
 */
import { createHash } from "node:crypto";
import type { WorkspaceRealm } from "../workspace-route.js";
import { extractEntities, extractRelations, type BookDocInput } from "./analysis-extract.js";
import { captureAnchor, resolveAnchor, type AnchorState } from "./evidence-anchor.js";
import {
  STATE_ENTITY_STATUSES,
  STATE_ENTITY_TYPES,
  STATE_LEDGER_SCHEMA_VERSION,
  STATE_RELATION_STATUSES,
  STATE_RULE_SCOPES,
  STATE_RULE_STATUSES,
  type StateEntity,
  type StateEntityStatus,
  type StateEntityType,
  type StateEvent,
  type StateEvidence,
  type StateLedger,
  type StateLedgerDraft,
  type StateLedgerPayload,
  type StateLedgerVersion,
  type StateRelation,
  type StateRelationStatus,
  type StateRule,
  type StateRuleScope,
  type StateRuleStatus
} from "./state-ledger-contract.js";

const MAX_FILE_BYTES = 512 * 1024;
const MAX_ENTITIES = 200;
const MAX_RELATIONS = 400;
const MAX_RULES = 200;
const MAX_EVENTS = 1000;
const MAX_EVIDENCE = 6;
const MAX_QUOTE = 400;
const MAX_NAME = 60;
const MAX_FIELD = 300;

const PREFIX: Readonly<Record<StateEntityType, string>> = {
  character: "char",
  location: "loc",
  faction: "faction",
  rule: "rule",
  item: "item",
  concept: "concept"
};

export interface StateEvidenceInput {
  readonly path: string;
  readonly quote: string;
}

export interface StateEntityInput {
  readonly id?: string | undefined;
  readonly type: StateEntityType;
  readonly name: string;
  readonly aliases?: readonly string[] | undefined;
  readonly status?: StateEntityStatus | undefined;
  readonly firstChapter?: number | undefined;
  readonly lastChapter?: number | undefined;
  readonly fields?: Readonly<Record<string, string>> | undefined;
  readonly evidence: readonly StateEvidenceInput[];
}

export interface StateRelationInput {
  readonly id?: string | undefined;
  readonly from: string;
  readonly to: string;
  readonly kind: string;
  readonly sinceChapter?: number | undefined;
  readonly status?: StateRelationStatus | undefined;
  readonly evidence: readonly StateEvidenceInput[];
}

export interface StateRuleInput {
  readonly id?: string | undefined;
  readonly title: string;
  readonly scope?: StateRuleScope | undefined;
  readonly status?: StateRuleStatus | undefined;
  readonly evidence: readonly StateEvidenceInput[];
}

export interface StateEventInput {
  readonly id?: string | undefined;
  readonly chapter: number;
  readonly storyTime?: string | undefined;
  readonly participants?: readonly string[] | undefined;
  readonly location?: string | undefined;
  readonly summary: string;
  readonly evidence: readonly StateEvidenceInput[];
}

export interface StateSubmitInput {
  readonly book: unknown;
  readonly entities?: readonly StateEntityInput[] | undefined;
  readonly relations?: readonly StateRelationInput[] | undefined;
  readonly rules?: readonly StateRuleInput[] | undefined;
  readonly events?: readonly StateEventInput[] | undefined;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isEntityType(value: unknown): value is StateEntityType {
  return typeof value === "string" && (STATE_ENTITY_TYPES as readonly string[]).includes(value);
}

function isEntityStatus(value: unknown): value is StateEntityStatus {
  return typeof value === "string" && (STATE_ENTITY_STATUSES as readonly string[]).includes(value);
}

function isRelationStatus(value: unknown): value is StateRelationStatus {
  return typeof value === "string" && (STATE_RELATION_STATUSES as readonly string[]).includes(value);
}

function isRuleStatus(value: unknown): value is StateRuleStatus {
  return typeof value === "string" && (STATE_RULE_STATUSES as readonly string[]).includes(value);
}

function isRuleScope(value: unknown): value is StateRuleScope {
  return typeof value === "string" && (STATE_RULE_SCOPES as readonly string[]).includes(value);
}

function relativePath(value: unknown): string {
  const path = asString(value).trim().replaceAll("\\", "/").replace(/\/{2,}/gu, "/").replace(/^\/+|\/+$/gu, "");
  if (path === "" || /^[A-Za-z]:/u.test(path) || path.split("/").includes("..")) {
    throw new Error("路径必须是工作区相对路径");
  }
  return path;
}

function bookOf(value: unknown): string {
  return relativePath(value);
}

function ledgerPath(book: string): string {
  return `.oh-story/state/${book}.json`;
}

async function readText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info === undefined || info.type !== "file") return null;
    const bytes = await realm.fs.readBytes(target, undefined, MAX_FILE_BYTES);
    return new TextDecoder("utf-8").decode(bytes);
  } catch {
    return null;
  }
}

async function writeJson(realm: WorkspaceRealm, path: string, value: unknown): Promise<void> {
  const target = await realm.fs.resolve(path, { cwd: realm.cwd });
  if (!realm.fs.contains(realm.root, target)) throw new Error(`${path} 不在工作区内`);
  await realm.fs.writeText(
    target,
    `${JSON.stringify(value, null, 2)}\n`,
    undefined,
    undefined,
    realm.sandboxPolicy.resolve({ session: realm.agent.session })
  );
}

async function listNames(realm: WorkspaceRealm, path: string): Promise<string[]> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    return (await realm.fs.listDir(target)).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

function normalizeEvidence(value: unknown): StateEvidence | null {
  const record = asRecord(value);
  if (record === undefined) return null;
  const path = asString(record.path);
  if (path === "") return null;
  return {
    path,
    line: typeof record.line === "number" && Number.isFinite(record.line) ? record.line : 1,
    quote: asString(record.quote),
    anchorHash: asString(record.anchorHash) || undefined,
    status: record.status === "moved" || record.status === "stale" ? record.status : record.status === "current" ? "current" : undefined,
    resolvedPath: asString(record.resolvedPath) || undefined
  };
}

function normalizeEvidenceList(value: unknown): StateEvidence[] {
  return Array.isArray(value)
    ? value.map(normalizeEvidence).filter((entry): entry is StateEvidence => entry !== null)
    : [];
}

function normalizeEntity(value: unknown): StateEntity | null {
  const record = asRecord(value);
  if (record === undefined || !isEntityType(record.type)) return null;
  const id = asString(record.id);
  const name = asString(record.name);
  if (id === "" || name === "") return null;
  const aliases = Array.isArray(record.aliases) ? record.aliases.filter((item): item is string => typeof item === "string") : [];
  const fields = asRecord(record.fields);
  return {
    id,
    type: record.type,
    name,
    aliases,
    status: isEntityStatus(record.status) ? record.status : "active",
    firstChapter: typeof record.firstChapter === "number" ? record.firstChapter : undefined,
    lastChapter: typeof record.lastChapter === "number" ? record.lastChapter : undefined,
    fields: fields === undefined
      ? {}
      : Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    evidence: normalizeEvidenceList(record.evidence),
    source: record.source === "manual" || record.source === "draft" ? record.source : "model",
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0
  };
}

function normalizeRelation(value: unknown): StateRelation | null {
  const record = asRecord(value);
  if (record === undefined) return null;
  const id = asString(record.id);
  const from = asString(record.from);
  const to = asString(record.to);
  const kind = asString(record.kind);
  if (id === "" || from === "" || to === "" || kind === "") return null;
  return {
    id,
    from,
    to,
    kind,
    sinceChapter: typeof record.sinceChapter === "number" ? record.sinceChapter : undefined,
    status: isRelationStatus(record.status) ? record.status : "active",
    evidence: normalizeEvidenceList(record.evidence),
    source: record.source === "manual" ? "manual" : "model",
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0
  };
}

function normalizeRule(value: unknown): StateRule | null {
  const record = asRecord(value);
  if (record === undefined) return null;
  const id = asString(record.id);
  const title = asString(record.title);
  if (id === "" || title === "") return null;
  return {
    id,
    title,
    scope: isRuleScope(record.scope) ? record.scope : "world",
    status: isRuleStatus(record.status) ? record.status : "active",
    evidence: normalizeEvidenceList(record.evidence),
    source: record.source === "manual" ? "manual" : "model",
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0
  };
}

function normalizeEvent(value: unknown): StateEvent | null {
  const record = asRecord(value);
  if (record === undefined) return null;
  const id = asString(record.id);
  const summary = asString(record.summary);
  if (id === "" || summary === "" || typeof record.chapter !== "number") return null;
  return {
    id,
    chapter: record.chapter,
    storyTime: asString(record.storyTime) || undefined,
    participants: Array.isArray(record.participants) ? record.participants.filter((item): item is string => typeof item === "string") : [],
    location: asString(record.location) || undefined,
    summary,
    evidence: normalizeEvidenceList(record.evidence),
    source: record.source === "manual" ? "manual" : "model",
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0
  };
}

function emptyLedger(book: string): StateLedger {
  return {
    schemaVersion: STATE_LEDGER_SCHEMA_VERSION,
    book,
    entities: [],
    relations: [],
    rules: [],
    events: [],
    updatedAt: new Date(0).toISOString()
  };
}

export async function loadStateLedger(realm: WorkspaceRealm, bookInput: unknown): Promise<StateLedger> {
  const book = bookOf(bookInput);
  const raw = await readText(realm, ledgerPath(book));
  if (raw === null) return emptyLedger(book);
  try {
    const payload = asRecord(JSON.parse(raw));
    if (payload === undefined) return emptyLedger(book);
    const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
    return {
      schemaVersion: STATE_LEDGER_SCHEMA_VERSION,
      book,
      entities: list(payload.entities).map(normalizeEntity).filter((item): item is StateEntity => item !== null),
      relations: list(payload.relations).map(normalizeRelation).filter((item): item is StateRelation => item !== null),
      rules: list(payload.rules).map(normalizeRule).filter((item): item is StateRule => item !== null),
      events: list(payload.events).map(normalizeEvent).filter((item): item is StateEvent => item !== null),
      updatedAt: asString(payload.updatedAt)
    };
  } catch {
    return emptyLedger(book);
  }
}

async function resolveEvidenceList(
  realm: WorkspaceRealm,
  evidence: readonly StateEvidence[],
  cache: Map<string, AnchorState>
): Promise<StateEvidence[]> {
  const out: StateEvidence[] = [];
  for (const entry of evidence) {
    const key = `${entry.path}\n${entry.quote}\n${String(entry.line)}`;
    let resolved = cache.get(key);
    if (resolved === undefined) {
      resolved = await resolveAnchor(realm, {
        path: entry.path,
        quote: entry.quote,
        line: entry.line,
        hash: entry.anchorHash
      });
      cache.set(key, resolved);
    }
    out.push({ ...entry, line: resolved.line, status: resolved.status, resolvedPath: resolved.path });
  }
  return out;
}

export async function listStateLedger(realm: WorkspaceRealm, bookInput: unknown): Promise<StateLedgerPayload> {
  const ledger = await loadStateLedger(realm, bookInput);
  const cache = new Map<string, AnchorState>();
  const entities: StateEntity[] = [];
  for (const entity of ledger.entities) entities.push({ ...entity, evidence: await resolveEvidenceList(realm, entity.evidence, cache) });
  const relations: StateRelation[] = [];
  for (const relation of ledger.relations) relations.push({ ...relation, evidence: await resolveEvidenceList(realm, relation.evidence, cache) });
  const rules: StateRule[] = [];
  for (const rule of ledger.rules) rules.push({ ...rule, evidence: await resolveEvidenceList(realm, rule.evidence, cache) });
  const events: StateEvent[] = [];
  for (const event of ledger.events) events.push({ ...event, evidence: await resolveEvidenceList(realm, event.evidence, cache) });
  const allEvidence = [...entities, ...relations, ...rules, ...events].flatMap((item) => item.evidence);
  return {
    ...ledger,
    entities,
    relations,
    rules,
    events,
    directory: `.oh-story/state`,
    totals: {
      entities: entities.length,
      activeEntities: entities.filter((entity) => entity.status === "active").length,
      relations: relations.length,
      rules: rules.length,
      events: events.length,
      staleEvidence: allEvidence.filter((evidence) => evidence.status === "stale").length
    }
  };
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

function makeId(prefix: string, value: string): string {
  return `${prefix}-${shortHash(value)}`;
}

/** 供草案生成/应用复用同一套稳定 id 规则。 */
export function stateEntityIdFor(type: StateEntityType, name: string): string {
  return makeId(PREFIX[type], `${type}
${name.trim()}`);
}

function entityId(input: StateEntityInput): string {
  const provided = asString(input.id).trim();
  if (/^[a-z]+-[a-z0-9-]{4,40}$/u.test(provided)) return provided;
  return makeId(PREFIX[input.type], `${input.type}\n${input.name.trim()}`);
}

async function evidenceFor(
  realm: WorkspaceRealm,
  inputs: readonly StateEvidenceInput[]
): Promise<StateEvidence[]> {
  const out: StateEvidence[] = [];
  const seen = new Set<string>();
  for (const input of inputs.slice(0, MAX_EVIDENCE)) {
    const path = relativePath(input.path);
    const quote = asString(input.quote).trim();
    if (quote === "" || quote.length > MAX_QUOTE) throw new Error(`证据引用必须非空且不超过 ${MAX_QUOTE} 字`);
    const key = `${path}\n${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = await readText(realm, path);
    if (text === null) throw new Error(`读不到证据文件：${path}`);
    const anchor = captureAnchor(text, quote);
    if (anchor.line === 0) throw new Error(`证据没有出现在 ${path} 里，必须逐字引用`);
    out.push({ path, line: anchor.line, quote, anchorHash: anchor.contextHash, status: "current" });
  }
  if (out.length === 0) throw new Error("至少需要一条逐字证据");
  return out;
}

function mergeEvidence(before: readonly StateEvidence[], next: readonly StateEvidence[]): StateEvidence[] {
  const out = [...before];
  for (const entry of next) {
    if (!out.some((current) => current.path === entry.path && current.quote === entry.quote)) out.push(entry);
  }
  return out.slice(0, MAX_EVIDENCE * 2);
}

function normalizeAliases(value: readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return [...new Set(value.map((item) => item.trim()).filter((item) => item !== "" && item.length <= MAX_NAME))].slice(0, 20);
}

function normalizeFields(value: Readonly<Record<string, string>> | undefined): Record<string, string> {
  if (value === undefined) return {};
  return Object.fromEntries(Object.entries(value)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length <= MAX_FIELD)
    .slice(0, 20));
}

export async function submitStateLedger(
  realm: WorkspaceRealm,
  input: StateSubmitInput
): Promise<{ readonly entities: number; readonly relations: number; readonly rules: number; readonly events: number }> {
  const book = bookOf(input.book);
  const before = await loadStateLedger(realm, book);
  const now = Date.now();
  const entities = [...before.entities];
  let entityCount = 0;
  for (const item of input.entities ?? []) {
    if (!isEntityType(item.type)) throw new Error(`实体类型非法：${String(item.type)}`);
    const name = asString(item.name).trim();
    if (name === "" || name.length > MAX_NAME) throw new Error(`实体名必须非空且不超过 ${MAX_NAME} 字`);
    const id = entityId(item);
    const evidence = await evidenceFor(realm, item.evidence);
    const index = entities.findIndex((entity) => entity.id === id);
    if (index >= 0) {
      const current = entities[index]!;
      entities[index] = {
        ...current,
        name,
        aliases: [...new Set([...current.aliases, ...normalizeAliases(item.aliases)])].slice(0, 20),
        status: isEntityStatus(item.status) ? item.status : current.status,
        firstChapter: item.firstChapter ?? current.firstChapter,
        lastChapter: item.lastChapter ?? current.lastChapter,
        fields: { ...current.fields, ...normalizeFields(item.fields) },
        evidence: mergeEvidence(current.evidence, evidence),
        source: "model",
        updatedAt: now
      };
    } else {
      entities.push({
        id,
        type: item.type,
        name,
        aliases: normalizeAliases(item.aliases),
        status: isEntityStatus(item.status) ? item.status : "active",
        firstChapter: item.firstChapter,
        lastChapter: item.lastChapter,
        fields: normalizeFields(item.fields),
        evidence,
        source: "model",
        updatedAt: now
      });
    }
    entityCount += 1;
  }
  if (entities.length > MAX_ENTITIES) throw new Error(`实体上限 ${MAX_ENTITIES}`);

  const ids = new Set(entities.map((entity) => entity.id));
  const relations = [...before.relations];
  let relationCount = 0;
  for (const item of input.relations ?? []) {
    const from = asString(item.from);
    const to = asString(item.to);
    const kind = asString(item.kind).trim();
    if (!ids.has(from) || !ids.has(to)) throw new Error(`关系引用了不存在的实体：${from} / ${to}`);
    if (from === to) throw new Error("关系两端不能是同一实体");
    if (kind === "") throw new Error("关系 kind 不能为空");
    const id = asString(item.id).trim() || makeId("rel", `${from}\n${to}\n${kind}`);
    const evidence = await evidenceFor(realm, item.evidence);
    const index = relations.findIndex((relation) => relation.id === id);
    if (index >= 0) {
      relations[index] = {
        ...relations[index]!,
        from,
        to,
        kind,
        sinceChapter: item.sinceChapter ?? relations[index]!.sinceChapter,
        status: isRelationStatus(item.status) ? item.status : relations[index]!.status,
        evidence: mergeEvidence(relations[index]!.evidence, evidence),
        source: "model",
        updatedAt: now
      };
    } else {
      relations.push({
        id,
        from,
        to,
        kind,
        sinceChapter: item.sinceChapter,
        status: isRelationStatus(item.status) ? item.status : "active",
        evidence,
        source: "model",
        updatedAt: now
      });
    }
    relationCount += 1;
  }
  if (relations.length > MAX_RELATIONS) throw new Error(`关系上限 ${MAX_RELATIONS}`);

  const rules = [...before.rules];
  let ruleCount = 0;
  for (const item of input.rules ?? []) {
    const title = asString(item.title).trim();
    if (title === "" || title.length > MAX_NAME) throw new Error(`规则标题必须非空且不超过 ${MAX_NAME} 字`);
    const id = asString(item.id).trim() || makeId("rule", title);
    const evidence = await evidenceFor(realm, item.evidence);
    const index = rules.findIndex((rule) => rule.id === id);
    if (index >= 0) {
      rules[index] = {
        ...rules[index]!,
        title,
        scope: isRuleScope(item.scope) ? item.scope : rules[index]!.scope,
        status: isRuleStatus(item.status) ? item.status : rules[index]!.status,
        evidence: mergeEvidence(rules[index]!.evidence, evidence),
        source: "model",
        updatedAt: now
      };
    } else {
      rules.push({
        id,
        title,
        scope: isRuleScope(item.scope) ? item.scope : "world",
        status: isRuleStatus(item.status) ? item.status : "active",
        evidence,
        source: "model",
        updatedAt: now
      });
    }
    ruleCount += 1;
  }
  if (rules.length > MAX_RULES) throw new Error(`规则上限 ${MAX_RULES}`);

  const events = [...before.events];
  let eventCount = 0;
  for (const item of input.events ?? []) {
    if (!Number.isInteger(item.chapter) || item.chapter < 1) throw new Error("事件 chapter 必须是正整数");
    const summary = asString(item.summary).trim();
    if (summary === "" || summary.length > MAX_FIELD) throw new Error(`事件摘要必须非空且不超过 ${MAX_FIELD} 字`);
    const participants = (item.participants ?? []).filter((id) => ids.has(id));
    if ((item.participants ?? []).length !== participants.length) throw new Error("事件引用了不存在的参与者");
    const id = asString(item.id).trim() || makeId("evt", `${String(item.chapter)}\n${summary}`);
    const evidence = await evidenceFor(realm, item.evidence);
    const index = events.findIndex((event) => event.id === id);
    if (index >= 0) {
      events[index] = {
        ...events[index]!,
        chapter: item.chapter,
        storyTime: item.storyTime ?? events[index]!.storyTime,
        participants,
        location: item.location ?? events[index]!.location,
        summary,
        evidence: mergeEvidence(events[index]!.evidence, evidence),
        source: "model",
        updatedAt: now
      };
    } else {
      events.push({
        id,
        chapter: item.chapter,
        storyTime: item.storyTime,
        participants,
        location: item.location,
        summary,
        evidence,
        source: "model",
        updatedAt: now
      });
    }
    eventCount += 1;
  }
  if (events.length > MAX_EVENTS) throw new Error(`事件上限 ${MAX_EVENTS}`);

  const ledger: StateLedger = {
    schemaVersion: STATE_LEDGER_SCHEMA_VERSION,
    book,
    entities,
    relations,
    rules,
    events: events.sort((left, right) => left.chapter - right.chapter),
    updatedAt: new Date(now).toISOString()
  };
  await snapshotLedger(realm, book);
  await writeJson(realm, ledgerPath(book), ledger);
  return { entities: entityCount, relations: relationCount, rules: ruleCount, events: eventCount };
}

export async function setStateEntityStatus(
  realm: WorkspaceRealm,
  input: { readonly book: unknown; readonly id: unknown; readonly action: unknown; readonly confirm: unknown }
): Promise<{ readonly id: string; readonly status: StateEntityStatus }> {
  if (input.confirm !== true) throw new Error("修改台账实体需要 confirm: true");
  const book = bookOf(input.book);
  const id = asString(input.id);
  if (id === "") throw new Error("id 不能为空");
  const ledger = await loadStateLedger(realm, book);
  const index = ledger.entities.findIndex((entity) => entity.id === id);
  if (index < 0) throw new Error(`没有找到实体：${id}`);
  const status: StateEntityStatus = input.action === "activate" ? "active" : "archived";
  const entities = ledger.entities.map((entity, position) => position === index ? { ...entity, status, updatedAt: Date.now() } : entity);
  await snapshotLedger(realm, book);
  await writeJson(realm, ledgerPath(book), { ...ledger, entities, updatedAt: new Date().toISOString() });
  return { id, status };
}

const SETTING_DIRS = ["设定", "追踪"];

async function settingMarkdownPaths(realm: WorkspaceRealm, dir: string, depth = 0): Promise<string[]> {
  if (depth > 3) return [];
  const out: string[] = [];
  for (const name of await listNames(realm, dir)) {
    const path = `${dir}/${name}`;
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    const info = await realm.fs.stat(target).catch(() => undefined);
    if (info?.type === "directory") {
      out.push(...await settingMarkdownPaths(realm, path, depth + 1));
      if (out.length >= 80) break;
      continue;
    }
    if (name.endsWith(".md")) out.push(path);
    if (out.length >= 80) break;
  }
  return out;
}

async function settingDocs(realm: WorkspaceRealm, book: string): Promise<BookDocInput[]> {
  const docs: BookDocInput[] = [];
  for (const dir of SETTING_DIRS) {
    for (const path of (await settingMarkdownPaths(realm, `${book}/${dir}`)).slice(0, 80)) {
      const content = await readText(realm, path);
      if (content === null) continue;
      docs.push({ path, content, bytes: content.length, version: "" });
    }
  }
  return docs;
}

function safeBook(book: string): string {
  return book.replaceAll("/", "~");
}

function draftPath(book: string): string {
  return `.oh-story/state/drafts/${safeBook(book)}.json`;
}

function historyDir(book: string): string {
  return `.oh-story/state/history/${safeBook(book)}`;
}

async function snapshotLedger(realm: WorkspaceRealm, book: string): Promise<void> {
  const raw = await readText(realm, ledgerPath(book));
  if (raw === null) return;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return; }
  const id = new Date().toISOString().replace(/[:.]/gu, "-");
  await writeJson(realm, `${historyDir(book)}/${id}.json`, parsed);
}

export async function listStateLedgerVersions(realm: WorkspaceRealm, bookInput: unknown): Promise<StateLedgerVersion[]> {
  const book = bookOf(bookInput);
  const names = (await listNames(realm, historyDir(book))).filter((name) => name.endsWith(".json")).sort().reverse().slice(0, 50);
  const versions: StateLedgerVersion[] = [];
  for (const name of names) {
    const raw = await readText(realm, `${historyDir(book)}/${name}`);
    if (raw === null) continue;
    try {
      const payload = JSON.parse(raw) as Partial<StateLedger>;
      versions.push({
        id: name.replace(/\.json$/u, ""),
        at: typeof payload.updatedAt === "string" ? payload.updatedAt : name.replace(/\.json$/u, ""),
        entities: Array.isArray(payload.entities) ? payload.entities.length : 0,
        relations: Array.isArray(payload.relations) ? payload.relations.length : 0,
        rules: Array.isArray(payload.rules) ? payload.rules.length : 0,
        events: Array.isArray(payload.events) ? payload.events.length : 0
      });
    } catch {
      // 坏版本跳过。
    }
  }
  return versions;
}

export async function rollbackStateLedger(
  realm: WorkspaceRealm,
  input: { readonly book: unknown; readonly version: unknown; readonly confirm: unknown }
): Promise<StateLedgerVersion[]> {
  if (input.confirm !== true) throw new Error("回滚台账需要 confirm: true");
  const book = bookOf(input.book);
  const version = asString(input.version).trim();
  if (!/^[0-9TZ_.-]+$/u.test(version)) throw new Error("version 必须是历史版本 id");
  const raw = await readText(realm, `${historyDir(book)}/${version}.json`);
  if (raw === null) throw new Error(`没有历史版本：${version}`);
  let payload: StateLedger;
  try { payload = JSON.parse(raw) as StateLedger; } catch { throw new Error("历史版本不是合法 JSON"); }
  if (payload.book !== book || payload.schemaVersion !== STATE_LEDGER_SCHEMA_VERSION) throw new Error("历史版本与当前书不匹配");
  await snapshotLedger(realm, book);
  await writeJson(realm, ledgerPath(book), payload);
  return listStateLedgerVersions(realm, book);
}

export async function createStateLedgerDraft(realm: WorkspaceRealm, bookInput: unknown): Promise<StateLedgerDraft> {
  const book = bookOf(bookInput);
  const docs = await settingDocs(realm, book);
  const draftEntities: StateLedgerDraft["entities"][number][] = [];
  const seen = new Set<string>();
  for (const item of extractEntities(docs).slice(0, 40)) {
    const type: StateEntityType = item.type === "power" ? "rule" : item.type;
    if (!STATE_ENTITY_TYPES.includes(type)) continue;
    const name = item.name.trim();
    if (name === "") continue;
    const id = stateEntityIdFor(type, name);
    if (seen.has(id)) continue;
    seen.add(id);
    const quote = item.evidenceText.trim().slice(0, 300);
    if (quote === "") continue;
    draftEntities.push({
      id, type, name, aliases: item.aliases.slice(0, 10),
      evidence: item.evidence.slice(0, 3).map((ref) => ({ path: ref.path, line: ref.line, quote }))
    });
  }
  const byName = new Map(draftEntities.map((entity) => [entity.name, entity]));
  const draftRelations: StateLedgerDraft["relations"][number][] = [];
  for (const item of extractRelations(docs).slice(0, 40)) {
    const from = byName.get(item.from.trim());
    const to = byName.get(item.to.trim());
    if (from === undefined || to === undefined || from.id === to.id) continue;
    const quote = item.evidenceText.trim().slice(0, 300);
    if (quote === "") continue;
    draftRelations.push({
      id: makeId("rel", `${from.id}\n${to.id}\n${item.kind}`),
      from: from.id,
      to: to.id,
      kind: item.kind,
      evidence: item.evidence.slice(0, 3).map((ref) => ({ path: ref.path, line: ref.line, quote }))
    });
  }
  const draft: StateLedgerDraft = {
    schemaVersion: STATE_LEDGER_SCHEMA_VERSION,
    book,
    createdAt: new Date().toISOString(),
    status: "pending",
    entities: draftEntities,
    relations: draftRelations
  };
  await writeJson(realm, draftPath(book), draft);
  return draft;
}

export async function loadStateLedgerDraft(realm: WorkspaceRealm, bookInput: unknown): Promise<StateLedgerDraft | null> {
  const book = bookOf(bookInput);
  const raw = await readText(realm, draftPath(book));
  if (raw === null) return null;
  try {
    const payload = JSON.parse(raw) as StateLedgerDraft;
    if (payload.book !== book || !Array.isArray(payload.entities) || !Array.isArray(payload.relations)) return null;
    return payload;
  } catch {
    return null;
  }
}

function draftSubmitInput(draft: StateLedgerDraft): StateSubmitInput {
  return {
    book: draft.book,
    entities: draft.entities.map((entity) => ({
      id: entity.id, type: entity.type, name: entity.name, aliases: entity.aliases,
      evidence: entity.evidence.map((item) => ({ path: item.path, line: item.line, quote: item.quote }))
    })),
    relations: draft.relations.map((relation) => ({
      id: relation.id, from: relation.from, to: relation.to, kind: relation.kind,
      evidence: relation.evidence.map((item) => ({ path: item.path, line: item.line, quote: item.quote }))
    }))
  };
}

export async function applyStateLedgerDraft(
  realm: WorkspaceRealm,
  input: { readonly book: unknown; readonly confirm: unknown }
): Promise<{ readonly entities: number; readonly relations: number; readonly rules: number; readonly events: number }> {
  if (input.confirm !== true) throw new Error("应用草案需要 confirm: true");
  const draft = await loadStateLedgerDraft(realm, input.book);
  if (draft === null || draft.status !== "pending") throw new Error("没有待确认的台账草案");
  const result = await submitStateLedger(realm, draftSubmitInput(draft));
  await writeJson(realm, draftPath(draft.book), { ...draft, status: "applied", appliedAt: new Date().toISOString() });
  return result;
}

export async function rejectStateLedgerDraft(
  realm: WorkspaceRealm,
  input: { readonly book: unknown; readonly reason?: unknown; readonly confirm: unknown }
): Promise<void> {
  if (input.confirm !== true) throw new Error("驳回草案需要 confirm: true");
  const draft = await loadStateLedgerDraft(realm, input.book);
  if (draft === null || draft.status !== "pending") throw new Error("没有待确认的台账草案");
  await writeJson(realm, draftPath(draft.book), {
    ...draft,
    status: "rejected",
    rejectedAt: new Date().toISOString(),
    reason: asString(input.reason).slice(0, 200)
  });
}

export async function prepareStateLedger(
  realm: WorkspaceRealm,
  input: { readonly book: unknown; readonly chapterPath?: unknown }
): Promise<{ readonly message: string }> {
  const book = bookOf(input.book);
  const chapterPath = asString(input.chapterPath).trim() === "" ? undefined : relativePath(input.chapterPath);
  const ledger = await loadStateLedger(realm, book);
  const docs = await settingDocs(realm, book);
  const draftEntities = extractEntities(docs).slice(0, 24);
  const draftRelations = extractRelations(docs).slice(0, 16);
  const chapterText = chapterPath === undefined ? null : await readText(realm, chapterPath);
  const lines = [
    `<oh-story-state book="${book}">`,
    "这是设定台账的提取。只记录能被正文/设定逐字证据支持的角色、地点、势力、规则、事件；不补编、不推测。",
    "提交用 op:\"submit\"；实体、关系、规则、事件都至少带一条 evidence（path + quote），插件会校验引用并计算行号。",
    "关系两端必须是已存在的实体 id；事件参与者必须是实体 id。改名不换 id，别名放 aliases。",
    "",
    "## 当前台账",
    ...(ledger.entities.length === 0 ? ["（空）"] : [
      `实体 ${String(ledger.entities.length)} 个：`,
      ...ledger.entities.slice(0, 40).map((entity) => `- ${entity.id} ${entity.name}（${entity.type}/${entity.status}）`)
    ]),
    "",
    "## 设定/追踪里的候选（未写入，需你判断）",
    ...(draftEntities.length === 0 ? ["（没有可提取的候选）"] : draftEntities.map((entity) =>
      `- ${entity.type} ${entity.name}${entity.aliases.length > 0 ? `（别名：${entity.aliases.join("、")}）` : ""}${entity.evidence[0] === undefined ? "" : ` — ${entity.evidence[0].path}:${String(entity.evidence[0].line)}`}`
    )),
    ...(draftRelations.length === 0 ? [] : ["", "候选关系：", ...draftRelations.map((relation) =>
      `- ${relation.from} → ${relation.to}：${relation.kind}${relation.evidence[0] === undefined ? "" : ` — ${relation.evidence[0].path}:${String(relation.evidence[0].line)}`}`
    )]),
    ...(chapterText === null ? [] : ["", `## 待提取章节：${chapterPath ?? ""}`, chapterText.slice(0, 8000)]),
    "</oh-story-state>"
  ];
  return { message: lines.join("\n") };
}
