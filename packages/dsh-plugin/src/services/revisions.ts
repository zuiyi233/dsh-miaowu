/**
 * 稿件分支（Prose Git v1）：章节目录级的轻量分支、变更集、三方合并检查与显式应用。
 * 分支只保存被改章节的 base/当前文本，基线在首次提交时锁定；合并不自动解决冲突。
 */
import { createHash } from "node:crypto";
import type { WorkspaceRealm } from "../workspace-route.js";
import { listNames, readText } from "./chapter-gate.js";
import {
  REVISION_SCHEMA_VERSION,
  type RevisionApplyResult,
  type RevisionBranch,
  type RevisionBranchSummary,
  type RevisionMergePreview
} from "./revisions-contract.js";

const ROOT = ".oh-story/revisions";
const MAX_BRANCHES = 30;
const MAX_CHANGES = 50;
const MAX_TEXT = 128 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const NAME_PATTERN = /^[\p{L}\p{N}_-]{1,40}$/u;

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function safeDir(book: string): string {
  return book.replace(/[\\/:*?"<>|]/gu, "_").replace(/^\.+$/u, "_").slice(0, 80) || "book";
}

function branchPath(book: string, name: string): string {
  return `${ROOT}/${safeDir(book)}/${hash(name).slice(0, 16)}.json`;
}

function normalizeBook(bookInput: string): string {
  const book = bookInput.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  if (book === "") throw new Error("book 必须非空");
  return book;
}

function validateName(name: string): string {
  if (!NAME_PATTERN.test(name) || name === "main") throw new Error("分支名只允许 1–40 个字母、数字、下划线、连字符或汉字，且不能叫 main");
  return name;
}

function validatePath(book: string, pathInput: string): string {
  const path = pathInput.trim().replaceAll("\\", "/").replace(/^\/+/u, "");
  if (!path.startsWith(`${book}/正文/`) || !path.endsWith(".md") || path.split("/").includes("..")) {
    throw new Error(`只能修改 ${book}/正文/ 下的 .md 文件`);
  }
  return path;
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

async function readBranchText(realm: WorkspaceRealm, path: string): Promise<string | null> {
  try {
    const target = await realm.fs.resolve(path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return null;
    const info = await realm.fs.stat(target);
    if (info === undefined || info.type !== "file") return null;
    return new TextDecoder("utf-8").decode(await realm.fs.readBytes(target, undefined, MAX_FILE_BYTES));
  } catch {
    return null;
  }
}

async function readBranch(realm: WorkspaceRealm, book: string, name: string): Promise<RevisionBranch> {
  const path = branchPath(book, name);
  const text = await readBranchText(realm, path);
  if (text === null) throw new Error(`分支 ${name} 不存在`);
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`分支 ${name} 的记录已损坏`);
  }
  const record = value as Partial<RevisionBranch>;
  if (record.schemaVersion !== REVISION_SCHEMA_VERSION || record.book !== book || record.name !== name || !Array.isArray(record.changes)) {
    throw new Error(`分支 ${name} 的记录不匹配`);
  }
  return record as RevisionBranch;
}

function summaryOf(branch: RevisionBranch): RevisionBranchSummary {
  return {
    name: branch.name,
    status: branch.status,
    createdAt: branch.createdAt,
    updatedAt: branch.updatedAt,
    files: branch.changes.length,
    mergedAt: branch.mergedAt,
    abandonedAt: branch.abandonedAt
  };
}

async function listBranchNames(realm: WorkspaceRealm, book: string): Promise<string[]> {
  const dir = `${ROOT}/${safeDir(book)}`;
  try {
    const target = await realm.fs.resolve(dir, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) return [];
    return (await realm.fs.listDir(target)).map((entry) => entry.name).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
}

export async function listRevisionBranches(realm: WorkspaceRealm, bookInput: string): Promise<{ readonly book: string; readonly branches: readonly RevisionBranchSummary[] }> {
  const book = normalizeBook(bookInput);
  const branches: RevisionBranchSummary[] = [];
  for (const file of (await listBranchNames(realm, book)).sort()) {
    const path = `${ROOT}/${safeDir(book)}/${file}`;
    const text = await readBranchText(realm, path);
    if (text === null) continue;
    try {
      const record = JSON.parse(text) as RevisionBranch;
      if (record.book === book && record.schemaVersion === REVISION_SCHEMA_VERSION && record.name !== undefined) branches.push(summaryOf(record));
    } catch (error) {
      console.error(`revisions: 跳过损坏分支 ${path}`, error);
    }
  }
  return { book, branches: branches.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)) };
}

export async function createRevisionBranch(realm: WorkspaceRealm, input: { readonly book: string; readonly name: string }): Promise<RevisionBranchSummary> {
  const book = normalizeBook(input.book);
  const name = validateName(input.name.trim());
  const existing = await listBranchNames(realm, book);
  if (existing.length >= MAX_BRANCHES) throw new Error(`分支数量超过上限 ${String(MAX_BRANCHES)}`);
  const branchExists = (await listRevisionBranches(realm, book)).branches.some((branch) => branch.name === name);
  if (branchExists) throw new Error(`分支 ${name} 已存在`);
  const baseHashes: Record<string, string> = {};
  const names = (await listNames(realm, `${book}/正文`)).filter((entry) => entry.endsWith(".md")).sort().slice(0, 500);
  for (const file of names) {
    const path = `${book}/正文/${file}`;
    const text = await readText(realm, path);
    if (text !== null) baseHashes[path] = hash(text);
  }
  const now = new Date().toISOString();
  const branch: RevisionBranch = {
    schemaVersion: REVISION_SCHEMA_VERSION,
    book,
    name,
    status: "open",
    createdAt: now,
    updatedAt: now,
    baseHashes,
    changes: []
  };
  await writeJson(realm, branchPath(book, name), branch);
  return summaryOf(branch);
}

export async function commitRevisionBranch(realm: WorkspaceRealm, input: {
  readonly book: string;
  readonly name: string;
  readonly changes: readonly { readonly path: string; readonly content: string }[];
}): Promise<RevisionBranchSummary> {
  const book = normalizeBook(input.book);
  const name = validateName(input.name.trim());
  if (input.changes.length === 0 || input.changes.length > 20) throw new Error("一次提交需要 1–20 个章节文件");
  const branch = await readBranch(realm, book, name);
  if (branch.status !== "open") throw new Error(`分支 ${name} 已 ${branch.status}，不能再提交`);
  const changes = [...branch.changes];
  const now = new Date().toISOString();
  for (const change of input.changes) {
    const path = validatePath(book, change.path);
    if (new TextEncoder().encode(change.content).length > MAX_TEXT) throw new Error(`${path} 超过 128 KiB 上限`);
    const existingIndex = changes.findIndex((entry) => entry.path === path);
    const existing = existingIndex >= 0 ? changes[existingIndex]! : undefined;
    const current = await readText(realm, path);
    const baseText = existing?.baseText ?? current ?? "";
    const baseAt = existing?.baseAt ?? now;
    const next = { path, baseText, baseAt, text: change.content, updatedAt: now };
    if (existingIndex >= 0) changes[existingIndex] = next;
    else changes.push(next);
  }
  if (changes.length > MAX_CHANGES) throw new Error(`分支变更文件超过上限 ${String(MAX_CHANGES)}`);
  const updated: RevisionBranch = { ...branch, changes, updatedAt: now };
  await writeJson(realm, branchPath(book, name), updated);
  return summaryOf(updated);
}

export async function previewRevisionMerge(realm: WorkspaceRealm, input: { readonly book: string; readonly name: string }): Promise<RevisionMergePreview> {
  const book = normalizeBook(input.book);
  const name = validateName(input.name.trim());
  const branch = await readBranch(realm, book, name);
  const clean: RevisionMergePreview["clean"][number][] = [];
  const unchanged: string[] = [];
  const conflicts: RevisionMergePreview["conflicts"][number][] = [];
  for (const change of branch.changes) {
    const main = (await readText(realm, change.path)) ?? "";
    if (change.text === change.baseText) {
      unchanged.push(change.path);
      continue;
    }
    if (main === change.baseText) {
      clean.push({ path: change.path, base: change.baseText, text: change.text });
      continue;
    }
    if (main === change.text) {
      unchanged.push(change.path);
      continue;
    }
    conflicts.push({ path: change.path, base: change.baseText, main, branch: change.text });
  }
  const result = clean.length === 0 && conflicts.length === 0 ? "empty" : conflicts.length > 0 ? "conflict" : "clean";
  return { book, branch: name, clean, unchanged, conflicts, result };
}

export async function applyRevisionMerge(realm: WorkspaceRealm, input: {
  readonly book: string;
  readonly name: string;
  readonly confirm: boolean;
  readonly choices?: Readonly<Record<string, "branch" | "main">> | undefined;
}): Promise<RevisionApplyResult> {
  if (input.confirm !== true) throw new Error("应用合并需要 confirm: true");
  const book = normalizeBook(input.book);
  const name = validateName(input.name.trim());
  const branch = await readBranch(realm, book, name);
  if (branch.status !== "open") throw new Error(`分支 ${name} 已 ${branch.status}，不能合并`);
  const preview = await previewRevisionMerge(realm, { book, name });
  const choices = input.choices ?? {};
  const unresolved = preview.conflicts.filter((entry) => choices[entry.path] === undefined).map((entry) => entry.path);
  if (unresolved.length > 0) throw new Error(`有 ${String(unresolved.length)} 个冲突未选择方案：${unresolved.join("、")}`);
  const writes: { path: string; text: string; expected: string }[] = preview.clean.map((entry) => ({ path: entry.path, text: entry.text, expected: entry.base }));
  const kept: string[] = [];
  for (const conflict of preview.conflicts) {
    if (choices[conflict.path] === "branch") writes.push({ path: conflict.path, text: conflict.branch, expected: conflict.main });
    else kept.push(conflict.path);
  }
  const written: string[] = [];
  for (const write of writes) {
    const current = (await readText(realm, write.path)) ?? "";
    if (current !== write.expected) throw new Error(`${write.path} 在预览后又被修改，拒绝覆盖`);
  }
  for (const write of writes) {
    const target = await realm.fs.resolve(write.path, { cwd: realm.cwd });
    if (!realm.fs.contains(realm.root, target)) throw new Error(`${write.path} 不在工作区内`);
    await realm.fs.writeText(
      target,
      write.text,
      undefined,
      undefined,
      realm.sandboxPolicy.resolve({ session: realm.agent.session })
    );
    written.push(write.path);
  }
  const now = new Date().toISOString();
  const updated: RevisionBranch = { ...branch, status: "merged", mergedAt: now, updatedAt: now };
  await writeJson(realm, branchPath(book, name), updated);
  return { book, branch: name, written, kept };
}

export async function abandonRevisionBranch(realm: WorkspaceRealm, input: { readonly book: string; readonly name: string; readonly confirm: boolean }): Promise<RevisionBranchSummary> {
  if (input.confirm !== true) throw new Error("放弃分支需要 confirm: true");
  const book = normalizeBook(input.book);
  const name = validateName(input.name.trim());
  const branch = await readBranch(realm, book, name);
  if (branch.status !== "open") throw new Error(`分支 ${name} 已 ${branch.status}，不能放弃`);
  const now = new Date().toISOString();
  const updated: RevisionBranch = { ...branch, status: "abandoned", abandonedAt: now, updatedAt: now };
  await writeJson(realm, branchPath(book, name), updated);
  return summaryOf(updated);
}
