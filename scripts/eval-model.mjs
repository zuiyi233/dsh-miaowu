#!/usr/bin/env node
/* global process, fetch, AbortSignal, URL */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const modulePath = fileURLToPath(import.meta.url);
const scriptDir = path.dirname(modulePath);

export const REPORT_KIND = "model-quality";
export const REPORT_DISCLAIMER =
  "本报告来自真实 provider 运行，只检查结构约束与字面量回归，不构成模型质量评分；样本输出是模型原文，可能包含未脱敏内容，提交或分享前必须人工处理。";
export const DEFAULT_PATHS = {
  corpus: path.join(scriptDir, "eval", "model-corpus.json"),
  badcases: path.join(scriptDir, "eval", "model-badcases.json"),
};

const PROTOCOLS = new Set(["anthropic", "openai"]);
const BADCASE_STATUSES = new Set(["fixed", "open", "monitoring"]);
const EXPECTED_ASSERTIONS = new Set([
  "assertions-pass",
  "required-headings",
  "forbidden-patterns",
  "min-chars",
  "max-output-tokens",
]);
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 5000;
const DEFAULT_MAX_INPUT_TOKENS = 200_000;
const DEFAULT_OUT_PATH = path.join(".tmp", "model-report.json");
// 中文语料没有本地 tokenizer，只用字符数做保守粗估；报告不会把估算当实际值。
const ESTIMATED_TOKENS_PER_CHAR = 0.7;

const USAGE = `用法：
  node scripts/eval-model.mjs [options]

默认是 dry-run：只打印计划、样本数、预算上限和预计最大费用，不读取密钥、
不联网、不写报告。真实请求必须显式确认。

模式：
  --dry-run             显式 dry-run（默认行为）
  --run | --no-dry-run  请求真实运行；必须同时有 --confirm 或 DSH_EVAL_CONFIRM=1
  --confirm             确认真实请求（等价于 DSH_EVAL_CONFIRM=1）
  --help                显示本帮助

Provider：
  --protocol <name>     anthropic（默认）或 openai
  --base-url <url>      API 根地址；默认 anthropic=https://api.deepseek.com/anthropic，
                        openai=https://api.deepseek.com
  --model <name>        模型名（默认 deepseek-chat）
  --provider <name>     报告里的 provider 标签（默认 deepseek）

输入与输出：
  --corpus <path>       语料（默认 scripts/eval/model-corpus.json）
  --badcases <path>     badcase 清单（默认 scripts/eval/model-badcases.json）
  --no-badcases         跳过 badcase 清单（与 --badcases 互斥）
  --out <path>          报告路径（默认 .tmp/model-report.json，.tmp/ 已被 .gitignore 忽略）
  --base-report <path>  读取旧的 model-quality 报告做 persistent/regression/fixed/removed 对比

预算：
  --max-requests <n>            最多 2xx 付费响应数（默认等于样本数，含解析失败的 2xx）
  --max-input-tokens <n>        输入 token 上限（默认 200000）
  --max-output-tokens <n>       输出 token 上限（默认样本 maxOutputTokens 之和）
  --max-cost-usd <n>            费用上限（默认 0，表示不启用；启用需配置单价）
  --input-usd-per-mtok <n>      输入单价（美元 / 百万 token，默认 0）
  --output-usd-per-mtok <n>     输出单价（美元 / 百万 token，默认 0）

网络：
  --timeout-ms <n>              单次请求超时（含读取响应体，默认 60000）
  --retries <n>                 429/5xx、网络错误、2xx 后读 body 失败的重试次数（默认 2）
  --retry-delay-ms <n>          重试基础间隔（默认 500，指数退避，单次最大 5000）

密钥读取顺序（只在真实运行时读取）：
  DSH_EVAL_API_KEY -> DEEPSEEK_API_KEY -> DEEPSEEK_API_KEY_FILE

退出码：
  0  dry-run 成功，或真实运行结构检查通过
  1  真实运行存在断言失败、请求错误、fixed badcase 回归、usage 不完整或预算未跑完
  2  用法错误、输入错误或缺少确认 / 密钥

安全与计费策略：
  - 3xx 一律按失败处理（redirect: manual），不跟随重定向，避免把密钥转发到其他源；
  - 非回环地址只接受 https，http 仅允许 localhost / 127.0.0.1 / ::1；
  - --base-url 不允许包含用户名或密码（userinfo），避免 dry-run 与报告泄露凭据；
  - 收到 2xx 立即计入付费请求数并受 --max-requests 约束（含 JSON 解析失败的响应）；
  - 预算在每个响应后立即评估（含最后一个样本）：任一样本越过 token / 费用上限，
    verdict 为 incomplete-budget、退出码 1；请求前会按剩余费用粗估输入成本并夹取 max_tokens；
  - provider 未返回完整 usage 视为 incomplete-usage：停止后续付费请求、verdict 非 pass、退出码 1。

报告与确定性评测完全分离：本工具不会写入 eval-quality 的 samples / verdict。
本工具不是发布门禁，也不评价文笔、叙事质量或模型能力。`;

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

class ProviderError extends Error {
  constructor(message, { httpStatus = null, retryable = false, retryAfterMs = null } = {}) {
    super(message);
    this.name = "ProviderError";
    this.httpStatus = httpStatus;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

function invariant(condition, message) {
  if (!condition) throw new UsageError(message);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value, label) {
  invariant(typeof value === "string" && value.trim() !== "", `${label} 必须是非空字符串`);
  return value.trim();
}

function normalizeSampleId(value, label) {
  const id = nonEmptyString(value, label);
  invariant(id === value.trim(), `${label} 不能有首尾空格: "${value}"`);
  invariant(id !== "." && id !== "..", `${label} 不能是 . 或 ..`);
  invariant(
    !/[\\/:*?"<>|]/u.test(id) &&
      ![...id].some((character) => (character.codePointAt(0) ?? 0) < 32) &&
      !/[. ]$/u.test(id),
    `${label} 不是可移植的标识符: ${id}`,
  );
  return id;
}

function stringList(value, label, { allowEmpty = false } = {}) {
  invariant(Array.isArray(value), `${label} 必须是字符串数组`);
  if (!allowEmpty) invariant(value.length > 0, `${label} 不能是空数组`);
  return [...new Set(value.map((entry, index) => nonEmptyString(entry, `${label}[${index}]`)))];
}

function integerValue(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  invariant(Number.isInteger(value), `${label} 必须是整数`);
  invariant(value >= min && value <= max, `${label} 必须在 ${min} 到 ${max} 之间`);
  return value;
}

async function readJson(file, label) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new UsageError(`${label} 文件不存在: ${path.resolve(file)}`);
    }
    throw new UsageError(`无法读取 ${label}: ${path.resolve(file)} (${error.code ?? error.message})`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/u, ""));
  } catch (error) {
    throw new UsageError(`${label} 不是合法 JSON: ${path.resolve(file)} (${error.message})`);
  }
}

function defaultBaseUrl(protocol) {
  return protocol === "anthropic" ? "https://api.deepseek.com/anthropic" : "https://api.deepseek.com";
}

function endpointFor(baseUrl, protocol) {
  const suffix = protocol === "anthropic" ? "/v1/messages" : "/v1/chat/completions";
  return `${baseUrl.replace(/\/+$/u, "")}${suffix}`;
}

function countChars(text) {
  return Array.from(text.replace(/\s/gu, "")).length;
}

function normalizeHeading(value) {
  return value
    .replace(/^#{1,6}\s+/u, "")
    .replace(/\s+#+\s*$/u, "")
    .trim()
    .replace(/\s+/gu, " ");
}

function extractHeadings(text) {
  const headings = [];
  const pattern = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/gmu;
  for (const match of text.matchAll(pattern)) {
    const heading = normalizeHeading(match[2]);
    if (heading !== "") headings.push(heading);
  }
  return headings;
}

function literalMatches(text, pattern) {
  return [...text.matchAll(new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "giu"))].length;
}

function roundCost(value) {
  return Math.round(value * 1e9) / 1e9;
}

function sleep(milliseconds) {
  return delay(milliseconds);
}

// 顶层错误处理用的密钥清单：包含本次已解析出的密钥（可能来自 key 文件）与环境变量。
let activeApiKey = "";

function collectRedactionSecrets(env = process.env) {
  const values = [activeApiKey];
  for (const name of ["DSH_EVAL_API_KEY", "DEEPSEEK_API_KEY"]) {
    const value = env[name];
    if (typeof value === "string" && value.trim() !== "") values.push(value.trim());
  }
  return values.filter((value) => typeof value === "string" && value !== "");
}

export function sanitizeSecret(value, secret = "") {
  let text = String(value ?? "");
  const secrets = Array.isArray(secret) ? secret : [secret];
  for (const entry of secrets) {
    if (typeof entry !== "string" || entry === "") continue;
    text = text.split(entry).join("[redacted]");
  }
  text = text.replace(/(authorization|x-api-key)\s*[:=]\s*[^\s,;"']+/giu, "$1: [redacted]");
  return text.replace(
    /([?&](?:api[_-]?key|key|token|access_token)=)[^&\s#]+/giu,
    "$1[redacted]",
  );
}

function truncate(value, limit) {
  const text = String(value ?? "");
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

export function estimateTokens(text) {
  const chars = Array.from(String(text ?? "")).length;
  return Math.max(1, Math.ceil(chars * ESTIMATED_TOKENS_PER_CHAR));
}

export function resolveApiKey(env = process.env) {
  for (const name of ["DSH_EVAL_API_KEY", "DEEPSEEK_API_KEY"]) {
    const value = env[name];
    if (typeof value === "string" && value.trim() !== "") {
      return { key: value.trim(), source: name };
    }
  }
  const file = env.DEEPSEEK_API_KEY_FILE;
  if (typeof file === "string" && file.trim() !== "") {
    const absolute = path.resolve(file.trim());
    let text;
    try {
      text = readFileSync(absolute, "utf8");
    } catch (error) {
      throw new UsageError(
        `无法读取 DEEPSEEK_API_KEY_FILE: ${absolute} (${error.code ?? "read-error"})`,
      );
    }
    const key = text.trim();
    invariant(key !== "", "DEEPSEEK_API_KEY_FILE 内容为空");
    return { key, source: "DEEPSEEK_API_KEY_FILE" };
  }
  return { key: null, source: null };
}

function normalizeCorpusSample(raw, index) {
  const label = `model-corpus.samples[${index}]`;
  invariant(isPlainObject(raw), `${label} 必须是对象`);
  const requiredHeadings = stringList(raw.requiredHeadings, `${label}.requiredHeadings`, {
    allowEmpty: true,
  });
  const forbiddenPatterns = stringList(raw.forbiddenPatterns, `${label}.forbiddenPatterns`, {
    allowEmpty: true,
  });
  return {
    id: normalizeSampleId(raw.id, `${label}.id`),
    kind: nonEmptyString(raw.kind, `${label}.kind`),
    title: typeof raw.title === "string" && raw.title.trim() !== "" ? raw.title.trim() : raw.id,
    system: nonEmptyString(raw.system, `${label}.system`),
    prompt: nonEmptyString(raw.prompt, `${label}.prompt`),
    requiredHeadings,
    forbiddenPatterns,
    minChars: integerValue(raw.minChars, `${label}.minChars`),
    maxOutputTokens: integerValue(raw.maxOutputTokens, `${label}.maxOutputTokens`, { min: 1 }),
  };
}

export async function loadModelCorpus(file = DEFAULT_PATHS.corpus) {
  const raw = await readJson(file, "model-corpus");
  invariant(isPlainObject(raw), "model-corpus 必须是对象");
  if (raw.schemaVersion !== undefined) {
    invariant(raw.schemaVersion === 1, `model-corpus.schemaVersion 必须是 1，收到 ${raw.schemaVersion}`);
  }
  invariant(
    Array.isArray(raw.samples) && raw.samples.length > 0,
    "model-corpus.samples 必须是非空数组",
  );
  const samples = raw.samples.map((sample, index) => normalizeCorpusSample(sample, index));
  invariant(
    new Set(samples.map((sample) => sample.id)).size === samples.length,
    "model-corpus 样本 id 不能重复",
  );
  return {
    schemaVersion: 1,
    description: typeof raw.description === "string" ? raw.description : "",
    path: path.resolve(file),
    samples,
  };
}

function normalizeBadcase(raw, index, ids) {
  const label = `model-badcases.cases[${index}]`;
  invariant(isPlainObject(raw), `${label} 必须是对象`);
  const id = nonEmptyString(raw.id, `${label}.id`);
  invariant(!ids.has(id), `${label}.id 重复: ${id}`);
  ids.add(id);
  const expected = nonEmptyString(raw.expected, `${label}.expected`);
  invariant(EXPECTED_ASSERTIONS.has(expected), `${label}.expected 不受支持: ${expected}`);
  const status = nonEmptyString(raw.status, `${label}.status`);
  invariant(BADCASE_STATUSES.has(status), `${label}.status 必须是 fixed / open / monitoring`);
  return {
    id,
    kind: nonEmptyString(raw.kind, `${label}.kind`),
    promptId: nonEmptyString(raw.promptId, `${label}.promptId`),
    symptom: nonEmptyString(raw.symptom, `${label}.symptom`),
    expected,
    status,
  };
}

export async function loadModelBadcases(file, { promptIds, explicit = false } = {}) {
  let raw;
  try {
    raw = await readJson(file, "model-badcases");
  } catch (error) {
    if (!explicit && error instanceof UsageError && /文件不存在/u.test(error.message)) {
      return {
        loaded: false,
        path: path.resolve(file),
        reason: "文件不存在",
        total: 0,
        cases: [],
        skipped: [],
      };
    }
    throw error;
  }
  invariant(isPlainObject(raw), "model-badcases 必须是对象");
  invariant(raw.schemaVersion === 1, `model-badcases.schemaVersion 必须是 1，收到 ${raw.schemaVersion}`);
  invariant(Array.isArray(raw.cases), "model-badcases.cases 必须是数组");
  const ids = new Set();
  const all = raw.cases.map((entry, index) => normalizeBadcase(entry, index, ids));
  const cases = [];
  const skipped = [];
  for (const entry of all) {
    if (promptIds instanceof Set && !promptIds.has(entry.promptId)) {
      skipped.push({
        id: entry.id,
        promptId: entry.promptId,
        reason: "promptId 不在当前语料中",
      });
      continue;
    }
    cases.push(entry);
  }
  return {
    loaded: true,
    path: path.resolve(file),
    total: all.length,
    cases,
    skipped,
  };
}

export function parseArgs(argv = []) {
  const options = {
    dryRun: true,
    dryRunExplicit: false,
    live: false,
    confirm: false,
    includeBadcases: true,
    badcasesExplicit: false,
    noBadcasesExplicit: false,
    help: false,
  };
  const valueFlags = new Set([
    "protocol",
    "base-url",
    "model",
    "provider",
    "corpus",
    "badcases",
    "out",
    "base-report",
    "max-requests",
    "max-input-tokens",
    "max-output-tokens",
    "max-cost-usd",
    "input-usd-per-mtok",
    "output-usd-per-mtok",
    "timeout-ms",
    "retries",
    "retry-delay-ms",
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    if (argument === "--dry-run") {
      options.dryRun = true;
      options.dryRunExplicit = true;
      continue;
    }
    if (argument === "--run" || argument === "--no-dry-run") {
      options.live = true;
      options.dryRun = false;
      continue;
    }
    if (argument === "--confirm") {
      options.confirm = true;
      options.dryRun = false;
      continue;
    }
    if (argument === "--no-badcases") {
      options.includeBadcases = false;
      options.noBadcasesExplicit = true;
      continue;
    }
    const match = /^--([a-z][a-z-]*)(?:=(.*))?$/u.exec(argument);
    if (!match) throw new UsageError(`无法识别的参数: ${argument}`);
    const name = match[1];
    if (!valueFlags.has(name)) throw new UsageError(`无法识别的参数: ${argument}`);
    let value = match[2];
    if (value === undefined) {
      value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError(`--${name} 需要一个值`);
      }
      index += 1;
    }
    if (value === "") throw new UsageError(`--${name} 需要一个非空值`);
    options[name] = value;
    if (name === "badcases") {
      options.includeBadcases = true;
      options.badcasesExplicit = true;
    }
  }

  if (options.help) return options;
  if (options.dryRunExplicit && options.live) {
    throw new UsageError("--dry-run 与 --run/--no-dry-run 不能同时使用");
  }
  if (options.dryRunExplicit && options.confirm) {
    throw new UsageError("--dry-run 与 --confirm 不能同时使用");
  }
  if (options.noBadcasesExplicit && options.badcasesExplicit) {
    throw new UsageError("--no-badcases 与 --badcases 不能同时使用");
  }
  return options;
}

function parseNumericOptions(parsed) {
  const numeric = (name, defaultValue) => {
    if (parsed[name] === undefined) return defaultValue;
    const value = Number(parsed[name]);
    invariant(Number.isFinite(value), `--${name} 必须是数字`);
    return value;
  };
  const integer = (name, defaultValue, options = {}) => {
    if (parsed[name] === undefined && defaultValue === undefined) return undefined;
    const value = numeric(name, defaultValue);
    invariant(Number.isInteger(value), `--${name} 必须是整数`);
    invariant(value >= (options.min ?? 0), `--${name} 不能小于 ${options.min ?? 0}`);
    invariant(value <= (options.max ?? Number.MAX_SAFE_INTEGER), `--${name} 过大`);
    return value;
  };
  const nonNegative = (name, defaultValue) => {
    const value = numeric(name, defaultValue);
    invariant(value >= 0, `--${name} 不能是负数`);
    return value;
  };
  return {
    maxRequests: integer("max-requests", undefined, { min: 1 }),
    maxInputTokens: integer("max-input-tokens", DEFAULT_MAX_INPUT_TOKENS, { min: 1 }),
    maxOutputTokens: integer("max-output-tokens", undefined, { min: 1 }),
    maxCostUsd: nonNegative("max-cost-usd", 0),
    inputUsdPerMtok: nonNegative("input-usd-per-mtok", 0),
    outputUsdPerMtok: nonNegative("output-usd-per-mtok", 0),
    timeoutMs: integer("timeout-ms", DEFAULT_TIMEOUT_MS, { min: 100, max: 600_000 }),
    retries: integer("retries", DEFAULT_RETRIES, { min: 0, max: 5 }),
    retryDelayMs: integer("retry-delay-ms", DEFAULT_RETRY_DELAY_MS, {
      min: 0,
      max: MAX_RETRY_DELAY_MS,
    }),
  };
}

export function buildOptions(parsed, corpus) {
  invariant(isPlainObject(parsed), "options 必须是对象");
  invariant(parsed.help !== true, "help 模式没有 options");
  const protocol = String(parsed.protocol ?? "anthropic").toLowerCase();
  invariant(PROTOCOLS.has(protocol), `--protocol 必须是 ${[...PROTOCOLS].join(" / ")} 之一`);
  const numbers = parseNumericOptions(parsed);
  const limits = {
    maxRequests: numbers.maxRequests ?? corpus.samples.length,
    maxInputTokens: numbers.maxInputTokens,
    maxOutputTokens:
      numbers.maxOutputTokens ??
      corpus.samples.reduce((sum, sample) => sum + sample.maxOutputTokens, 0),
    maxCostUsd: numbers.maxCostUsd,
  };
  const pricing = {
    inputUsdPerMtok: numbers.inputUsdPerMtok,
    outputUsdPerMtok: numbers.outputUsdPerMtok,
    configured: numbers.inputUsdPerMtok > 0 || numbers.outputUsdPerMtok > 0,
  };
  invariant(
    !(limits.maxCostUsd > 0 && !pricing.configured),
    "启用 --max-cost-usd 需要同时提供 --input-usd-per-mtok 或 --output-usd-per-mtok",
  );
  const baseUrl = String(parsed["base-url"] ?? defaultBaseUrl(protocol)).trim();
  invariant(baseUrl !== "", "--base-url 不能为空");
  let parsedUrl;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new UsageError("--base-url 不是合法 URL");
  }
  invariant(
    parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:",
    "--base-url 只支持 http/https",
  );
  invariant(
    parsedUrl.username === "" && parsedUrl.password === "",
    "--base-url 不能包含用户名或密码（userinfo）；凭据会出现在 dry-run 输出与报告里，请改用请求头/密钥环境变量",
  );
  const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  invariant(
    parsedUrl.protocol !== "http:" || loopbackHosts.has(parsedUrl.hostname),
    "--base-url 的 http 只允许本机回环地址（localhost / 127.0.0.1 / ::1）；远程地址必须用 https，避免明文传输密钥",
  );
  return {
    protocol,
    baseUrl,
    endpoint: endpointFor(baseUrl, protocol),
    provider: nonEmptyString(parsed.provider ?? "deepseek", "--provider"),
    model: nonEmptyString(parsed.model ?? "deepseek-chat", "--model"),
    limits,
    pricing,
    timeoutMs: numbers.timeoutMs,
    retries: numbers.retries,
    retryDelayMs: numbers.retryDelayMs,
    includeBadcases: parsed.includeBadcases !== false,
    badcasesExplicit: parsed.badcasesExplicit === true,
    out: path.resolve(parsed.out ?? DEFAULT_OUT_PATH),
    baseReportPath: parsed["base-report"] === undefined ? null : path.resolve(parsed["base-report"]),
  };
}

export function estimatePlan(corpus, limits, pricing) {
  const selected = corpus.samples.slice(0, limits.maxRequests);
  let estimatedInputTokens = 0;
  let requestedOutputTokens = 0;
  for (const sample of selected) {
    estimatedInputTokens += estimateTokens(sample.system) + estimateTokens(sample.prompt) + 16;
    requestedOutputTokens += sample.maxOutputTokens;
  }
  const cappedInputTokens = Math.min(estimatedInputTokens, limits.maxInputTokens);
  const cappedOutputTokens = Math.min(requestedOutputTokens, limits.maxOutputTokens);
  const estimatedMaxCostUsd = pricing.configured
    ? roundCost(
        (cappedInputTokens / 1_000_000) * pricing.inputUsdPerMtok +
          (cappedOutputTokens / 1_000_000) * pricing.outputUsdPerMtok,
      )
    : null;
  return {
    estimatedRequests: selected.length,
    estimatedInputTokens,
    requestedOutputTokens,
    cappedInputTokens,
    cappedOutputTokens,
    estimatedMaxCostUsd,
  };
}

function formatMoney(value) {
  return value === null ? "无法估算（未配置单价）" : `$${value.toFixed(6)}`;
}

function formatPlan(corpus, options, plan, badcases) {
  const lines = [];
  lines.push("dsh-miaowu 真实 provider 质量评测（dry-run）");
  lines.push("");
  lines.push(`- 协议：${options.protocol}`);
  lines.push(`- provider：${options.provider}`);
  lines.push(`- 模型：${options.model}`);
  lines.push(`- 端点：${sanitizeSecret(options.endpoint)}`);
  lines.push(`- 语料：${corpus.path}（${corpus.samples.length} 个样本）`);
  lines.push(
    `- badcase：${badcases.loaded ? `${badcases.path}（${badcases.total} 条，当前语料适用 ${badcases.cases.length} 条）` : "未加载（已禁用或文件不存在）"}`,
  );
  lines.push("");
  lines.push("预算上限（每个响应后立即评估，含最后一个样本；越过即停止后续请求）：");
  lines.push(`- max requests：${options.limits.maxRequests}`);
  lines.push(`- max input tokens：${options.limits.maxInputTokens}`);
  lines.push(`- max output tokens：${options.limits.maxOutputTokens}`);
  lines.push(
    `- max cost usd：${options.limits.maxCostUsd > 0 ? `$${options.limits.maxCostUsd.toFixed(6)}` : "未启用"}`,
  );
  lines.push(
    `- 单价：${options.pricing.configured ? `输入 $${options.pricing.inputUsdPerMtok}/Mtok，输出 $${options.pricing.outputUsdPerMtok}/Mtok` : "未配置（费用按 0 记录，不估算金额）"}`,
  );
  lines.push("");
  lines.push("计划（输入 token 为字符数粗估，不是 tokenizer 结果）：");
  lines.push(`- 计划请求：${plan.estimatedRequests}`);
  lines.push(`- 预计输入 tokens（粗估）：${plan.estimatedInputTokens}`);
  lines.push(`- 最大输出 tokens（按样本上限）：${plan.requestedOutputTokens}`);
  lines.push(
    `- 预计最大费用（按预算上限与粗估输入）：${formatMoney(plan.estimatedMaxCostUsd)}`,
  );
  lines.push("- 网络请求：0");
  lines.push("- 付费调用：0");
  lines.push("- 密钥：未读取");
  lines.push("");
  lines.push(
    "真实请求需要 --run（或 --no-dry-run）并同时提供 --confirm 或 DSH_EVAL_CONFIRM=1。",
  );
  lines.push("dry-run 不联网、不读取密钥、不写报告。");
  return lines.join("\n");
}

function buildProviderRequest({ options, apiKey, system, prompt, maxTokens }) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
  };
  let body;
  if (options.protocol === "anthropic") {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: options.model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: "user", content: prompt }],
    };
  } else {
    headers.authorization = `Bearer ${apiKey}`;
    body = {
      model: options.model,
      max_tokens: maxTokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
    };
  }
  return { url: options.endpoint, headers, body };
}

function providerMessage(raw) {
  try {
    const payload = JSON.parse(raw);
    const value = payload?.error?.message ?? payload?.message ?? payload?.error;
    if (typeof value === "string" && value.trim() !== "") return value;
    if (value !== undefined) return JSON.stringify(value);
  } catch {
    // 非 JSON 错误体按原文截断，下面统一脱敏。
  }
  return raw;
}

function parseRetryAfter(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 5000);
  const timestamp = Date.parse(value);
  if (Number.isFinite(timestamp)) return Math.min(Math.max(timestamp - Date.now(), 0), 5000);
  return null;
}

async function callProvider({ request, timeoutMs, apiKey, fetchImpl, onHttpSuccess }) {
  let response;
  try {
    response = await fetchImpl(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      // 不跟随重定向：3xx 在跨源时会把 x-api-key / Authorization 转发给重定向目标。
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const detail = truncate(sanitizeSecret(error?.message ?? String(error), apiKey), 300);
    throw new ProviderError(`请求失败（超时或网络错误）：${detail}`, { retryable: true });
  }

  // 2xx 是计费请求的边界：即使后续读 body / 解析失败，也已经计入付费请求数。
  if (response.ok) onHttpSuccess();

  let raw;
  try {
    raw = await response.text();
  } catch (error) {
    const detail = truncate(sanitizeSecret(error?.message ?? String(error), apiKey), 300);
    const status = response.status;
    throw new ProviderError(
      `读取响应体失败（超时或网络中断，HTTP ${status}）：${detail}`,
      {
        httpStatus: status,
        retryable: response.ok || status === 429 || (status >= 500 && status <= 599),
      },
    );
  }

  if (response.status >= 300 && response.status <= 399) {
    let target = "";
    const location = response.headers.get("location");
    if (location) {
      try {
        target = new URL(location, request.url).origin;
      } catch {
        target = "";
      }
    }
    throw new ProviderError(
      `provider 返回 HTTP ${response.status} 重定向${target === "" ? "" : `（目标 ${target}）`}：已拒绝跟随，避免把密钥转发到其他源`,
      { httpStatus: response.status, retryable: false },
    );
  }
  if (!response.ok) {
    const status = response.status;
    const detail = truncate(sanitizeSecret(providerMessage(raw), apiKey), 400);
    throw new ProviderError(`provider 返回 HTTP ${status}: ${detail}`, {
      httpStatus: status,
      retryable: status === 429 || (status >= 500 && status <= 599),
      retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
    });
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new ProviderError("provider 响应不是合法 JSON（该响应已计入付费请求数）", {
      httpStatus: response.status,
      retryable: false,
    });
  }
  return { payload, httpStatus: response.status };
}

async function requestWithRetry({
  request,
  options,
  apiKey,
  onAttempt,
  onHttpSuccess,
  canRetry,
  fetchImpl,
}) {
  let lastError;
  let attemptsMade = 0;
  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    attemptsMade = attempt + 1;
    onAttempt();
    try {
      const response = await callProvider({
        request,
        timeoutMs: options.timeoutMs,
        apiKey,
        fetchImpl,
        onHttpSuccess,
      });
      return { response, attempts: attemptsMade };
    } catch (error) {
      lastError = error instanceof ProviderError
        ? error
        : new ProviderError(truncate(sanitizeSecret(error?.message ?? String(error), apiKey), 300), {
            retryable: false,
          });
      if (!lastError.retryable || attempt === options.retries) break;
      if (canRetry && !canRetry()) {
        lastError.message = `${lastError.message}（已达 --max-requests 付费请求上限，未重试）`;
        break;
      }
      const delay =
        lastError.retryAfterMs ?? options.retryDelayMs * 2 ** attempt;
      await sleep(Math.min(Math.max(delay, 0), MAX_RETRY_DELAY_MS));
    }
  }
  lastError.attempts = attemptsMade;
  throw lastError;
}

function usageNumber(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function parseProviderResponse(protocol, payload) {
  if (!isPlainObject(payload)) {
    throw new ProviderError("provider 响应必须是 JSON 对象", { retryable: false });
  }
  if (protocol === "anthropic") {
    const content = Array.isArray(payload.content) ? payload.content : [];
    const text = content
      .filter((block) => isPlainObject(block) && block.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("");
    return {
      text,
      inputTokens: usageNumber(payload.usage?.input_tokens),
      outputTokens: usageNumber(payload.usage?.output_tokens),
      stopReason: typeof payload.stop_reason === "string" ? payload.stop_reason : null,
    };
  }
  const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
  const content = choice?.message?.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((part) => isPlainObject(part) && typeof part.text === "string")
            .map((part) => part.text)
            .join("")
        : "";
  return {
    text,
    inputTokens: usageNumber(payload.usage?.prompt_tokens),
    outputTokens: usageNumber(payload.usage?.completion_tokens),
    stopReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
  };
}

export function computeAssertions(sample, text, usage = {}) {
  const output = String(text ?? "");
  const assertions = [];

  if (sample.requiredHeadings.length > 0) {
    const present = new Set(extractHeadings(output).map(normalizeHeading));
    const missing = sample.requiredHeadings.filter(
      (heading) => !present.has(normalizeHeading(heading)),
    );
    assertions.push({
      id: "required-headings",
      type: "required-headings",
      applicable: true,
      passed: missing.length === 0,
      detail:
        missing.length === 0
          ? `全部 ${sample.requiredHeadings.length} 个标题存在`
          : `缺少标题：${missing.join("；")}`,
    });
  }

  if (sample.forbiddenPatterns.length > 0) {
    const hits = [];
    for (const pattern of sample.forbiddenPatterns) {
      const count = literalMatches(output, pattern);
      if (count > 0) hits.push({ pattern, count });
    }
    assertions.push({
      id: "forbidden-patterns",
      type: "forbidden-patterns",
      applicable: true,
      passed: hits.length === 0,
      detail:
        hits.length === 0
          ? `未命中 ${sample.forbiddenPatterns.length} 个禁用模式`
          : `命中禁用模式：${hits.map((hit) => `${hit.pattern} x${hit.count}`).join("；")}`,
    });
  }

  const charCount = countChars(output);
  assertions.push({
    id: "min-chars",
    type: "min-chars",
    applicable: true,
    passed: charCount >= sample.minChars,
    detail: `非空白字符 ${charCount} / 要求 ${sample.minChars}`,
  });

  const outputTokens = usageNumber(usage.outputTokens);
  assertions.push({
    id: "max-output-tokens",
    type: "max-output-tokens",
    applicable: outputTokens !== null,
    passed: outputTokens !== null && outputTokens <= sample.maxOutputTokens,
    detail:
      outputTokens === null
        ? "provider 未返回 usage.output_tokens，无法检查"
        : `输出 tokens ${outputTokens} / 上限 ${sample.maxOutputTokens}`,
  });

  const applicable = assertions.filter((assertion) => assertion.applicable);
  const failed = applicable.filter((assertion) => !assertion.passed);
  return {
    assertions,
    passed: failed.length === 0,
    assertionCount: applicable.length,
    failedCount: failed.length,
  };
}

function zeroUsage() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    available: false,
  };
}

// 每个响应之后立即评估 token / 费用上限（含最后一个样本）。
// 这里是“越过”而不是“达到”：请求前已把 max_tokens 夹到剩余输出预算，
// 正常跑满恰好等于上限不应被误判为越界。
function reasonsAfterResponse(state, limits) {
  const reasons = [];
  if (state.inputTokens > limits.maxInputTokens) reasons.push("max-input-tokens");
  if (state.outputTokens > limits.maxOutputTokens) reasons.push("max-output-tokens");
  if (limits.maxCostUsd > 0 && state.costUsd > limits.maxCostUsd) reasons.push("max-cost-usd");
  return reasons;
}

// 请求前预算：剩余输出预算、剩余费用（粗估输入成本 + 输出单价）共同夹取 max_tokens。
function planRequestBudget({ state, limits, pricing, sample }) {
  if (state.requests >= limits.maxRequests) return { skipReason: "max-requests" };
  const remainingOutput = limits.maxOutputTokens - state.outputTokens;
  if (remainingOutput <= 0) return { skipReason: "max-output-tokens" };
  const estimatedInput = estimateTokens(sample.system) + estimateTokens(sample.prompt) + 16;
  if (state.inputTokens + estimatedInput > limits.maxInputTokens) {
    return { skipReason: "max-input-tokens" };
  }
  let maxTokensByCost = Number.POSITIVE_INFINITY;
  if (limits.maxCostUsd > 0) {
    const remainingCost = limits.maxCostUsd - state.costUsd;
    const estimatedInputCost = (estimatedInput / 1_000_000) * pricing.inputUsdPerMtok;
    if (estimatedInputCost >= remainingCost) return { skipReason: "max-cost-usd" };
    if (pricing.outputUsdPerMtok > 0) {
      maxTokensByCost = Math.floor(
        ((remainingCost - estimatedInputCost) / pricing.outputUsdPerMtok) * 1_000_000,
      );
    }
  }
  const maxTokens = Math.min(sample.maxOutputTokens, remainingOutput, maxTokensByCost);
  if (!Number.isFinite(maxTokens) || maxTokens < 1) return { skipReason: "max-cost-usd" };
  return { maxTokens: Math.floor(maxTokens) };
}

function makeSkippedSample(sample, reason, status = "budget-skipped") {
  return {
    promptId: sample.id,
    kind: sample.kind,
    status,
    retries: 0,
    usage: zeroUsage(),
    assertions: [],
    assertionsPassed: null,
    assertionCount: 0,
    assertionFailedCount: 0,
    output: null,
    humanReview: null,
    comparison: null,
    error: null,
    skipReason: reason,
  };
}

function evaluateBadcases(cases, samplesByPrompt) {
  const entries = [];
  const summary = {
    matched: 0,
    regressed: 0,
    observedPass: 0,
    stillPresent: 0,
    unverified: 0,
  };
  for (const badcase of cases) {
    const sample = samplesByPrompt.get(badcase.promptId);
    let observed = null;
    let reason = null;
    if (!sample) {
      reason = "sample-not-run";
    } else if (sample.status !== "ok") {
      if (sample.status === "budget-skipped") reason = "budget-skipped";
      else if (sample.status === "usage-incomplete") reason = "usage-incomplete";
      else if (sample.status === "stopped") reason = "policy-stopped";
      else reason = "sample-error";
    } else if (badcase.expected === "assertions-pass") {
      observed = sample.assertionsPassed === true;
    } else {
      const assertion = sample.assertions.find((entry) => entry.type === badcase.expected);
      if (!assertion || assertion.applicable !== true) {
        reason = "assertion-unavailable";
      } else {
        observed = assertion.passed === true;
      }
    }

    let outcome;
    if (observed === null) {
      outcome = "unverified";
      summary.unverified += 1;
    } else if (badcase.status === "fixed") {
      outcome = observed ? "matched" : "regressed";
      if (observed) summary.matched += 1;
      else summary.regressed += 1;
    } else if (badcase.status === "open") {
      outcome = observed ? "observed-pass" : "still-present";
      if (observed) summary.observedPass += 1;
      else summary.stillPresent += 1;
    } else {
      outcome = observed ? "observed-pass" : "observed-fail";
      if (observed) summary.observedPass += 1;
      else summary.stillPresent += 1;
    }
    entries.push({
      id: badcase.id,
      kind: badcase.kind,
      promptId: badcase.promptId,
      symptom: badcase.symptom,
      expected: badcase.expected,
      status: badcase.status,
      observed,
      outcome,
      reason,
    });
  }
  return { entries, summary };
}

export async function loadBaseReport(file) {
  const raw = await readJson(file, "base-report");
  invariant(isPlainObject(raw), "base-report 必须是对象");
  invariant(raw.kind === REPORT_KIND, "base-report 不是 model-quality 报告");
  invariant(raw.deterministic === false, "base-report 不能是确定性结构评测报告");
  invariant(raw.modelRuns === true, "base-report 没有标记 modelRuns: true");
  invariant(Array.isArray(raw.samples), "base-report.samples 必须是数组");
  const samples = raw.samples.map((sample, index) => {
    const label = `base-report.samples[${index}]`;
    invariant(isPlainObject(sample), `${label} 必须是对象`);
    return {
      promptId: nonEmptyString(sample.promptId, `${label}.promptId`),
      status: nonEmptyString(sample.status, `${label}.status`),
      assertionsPassed:
        sample.assertionsPassed === true || sample.assertionsPassed === false
          ? sample.assertionsPassed
          : null,
    };
  });
  return {
    path: path.resolve(file),
    generatedAt: typeof raw.generatedAt === "string" ? raw.generatedAt : null,
    provider: typeof raw.provider === "string" ? raw.provider : null,
    model: typeof raw.model === "string" ? raw.model : null,
    samples,
  };
}

function compareWithBase(samples, baseReport, options) {
  const baseByPrompt = new Map(baseReport.samples.map((sample) => [sample.promptId, sample]));
  const currentIds = new Set(samples.map((sample) => sample.promptId));
  const summary = {
    pass: 0,
    persistent: 0,
    regression: 0,
    fixed: 0,
    new: 0,
    removed: 0,
    incomparable: 0,
  };
  for (const sample of samples) {
    const base = baseByPrompt.get(sample.promptId);
    let status;
    if (!base) {
      status = "new";
    } else if (
      base.status !== "ok" ||
      sample.status !== "ok" ||
      base.assertionsPassed === null ||
      sample.assertionsPassed === null
    ) {
      status = "incomparable";
    } else if (base.assertionsPassed && sample.assertionsPassed) {
      status = "pass";
    } else if (base.assertionsPassed && !sample.assertionsPassed) {
      status = "regression";
    } else if (!base.assertionsPassed && !sample.assertionsPassed) {
      status = "persistent";
    } else {
      status = "fixed";
    }
    sample.comparison = status;
    summary[status] += 1;
  }
  // 基线里有、本次语料里没有的样本：不能静默消失，否则删除样本会被当成“全部通过”。
  const removedIds = baseReport.samples
    .filter((sample) => !currentIds.has(sample.promptId))
    .map((sample) => sample.promptId);
  summary.removed = removedIds.length;
  return {
    baseReport: baseReport.path,
    generatedAt: baseReport.generatedAt,
    provider: baseReport.provider,
    model: baseReport.model,
    differentModel: baseReport.model !== options.model || baseReport.provider !== options.provider,
    removedIds,
    summary,
  };
}

function buildVerdict(samples, badcases, budgetExceeded) {
  const completed = (sample) =>
    sample.status === "ok" || sample.status === "usage-incomplete";
  const failedSamples = samples
    .filter((sample) => completed(sample) && sample.assertionsPassed === false)
    .map((sample) => sample.promptId);
  const erroredSamples = samples
    .filter((sample) => sample.status === "error")
    .map((sample) => sample.promptId);
  const usageIncompleteSamples = samples
    .filter((sample) => sample.status === "usage-incomplete")
    .map((sample) => sample.promptId);
  const skippedSamples = samples
    .filter((sample) => sample.status === "budget-skipped")
    .map((sample) => sample.promptId);
  const stoppedSamples = samples
    .filter((sample) => sample.status === "stopped")
    .map((sample) => sample.promptId);
  const regressedBadcases = badcases.loaded
    ? badcases.entries.filter((entry) => entry.outcome === "regressed").map((entry) => entry.id)
    : [];
  const passedAssertions = samples.reduce(
    (sum, sample) =>
      completed(sample) ? sum + (sample.assertionCount - sample.assertionFailedCount) : sum,
    0,
  );
  const failedAssertions = samples.reduce(
    (sum, sample) => (completed(sample) ? sum + sample.assertionFailedCount : sum),
    0,
  );

  let status = "structure-pass";
  if (erroredSamples.length > 0) status = "error";
  else if (regressedBadcases.length > 0) status = "badcase-regression";
  else if (failedSamples.length > 0) status = "structure-fail";
  else if (usageIncompleteSamples.length > 0 || stoppedSamples.length > 0) {
    status = "incomplete-usage";
  } else if (skippedSamples.length > 0 || budgetExceeded.exceeded) {
    status = "incomplete-budget";
  }

  return {
    status,
    exitCode: status === "structure-pass" ? 0 : 1,
    assertionsPassed: passedAssertions,
    assertionsFailed: failedAssertions,
    failedSamples,
    erroredSamples,
    usageIncompleteSamples,
    stoppedSamples,
    skippedSamples,
    badcases: badcases.loaded
      ? {
          loaded: true,
          total: badcases.total,
          evaluated: badcases.evaluated,
          matched: badcases.summary.matched,
          regressed: badcases.summary.regressed,
          unverified: badcases.summary.unverified,
          regressedIds: regressedBadcases,
        }
      : { loaded: false, total: 0, evaluated: 0 },
    budgetExceeded: budgetExceeded.exceeded,
  };
}

export async function runModelEvaluation({
  options,
  corpus,
  badcases,
  apiKey,
  baseReport = null,
  fetchImpl = fetch,
}) {
  const startedAt = Date.now();
  const state = {
    // requests / httpSuccessResponses 都是收到的 2xx 响应数：2xx 一到达就计为付费请求，
    // 后续读 body / JSON 解析失败也不回滚。
    requests: 0,
    httpSuccessResponses: 0,
    parsedResponses: 0,
    networkCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    stopped: false,
    stopReason: null,
  };
  const budgetState = {
    exceeded: false,
    reasons: new Set(),
    skippedSamples: [],
  };
  const stoppedSamples = [];
  const warnings = [];
  const samples = [];

  const markBudgetSkipped = (sample, reason) => {
    budgetState.exceeded = true;
    budgetState.reasons.add(reason);
    budgetState.skippedSamples.push(sample.id);
    samples.push(makeSkippedSample(sample, reason));
  };

  for (const sample of corpus.samples) {
    if (state.stopped) {
      stoppedSamples.push(sample.id);
      warnings.push(`${sample.id}: 因策略停止（${state.stopReason}）未发起请求`);
      samples.push(makeSkippedSample(sample, state.stopReason, "stopped"));
      continue;
    }

    const planned = planRequestBudget({
      state,
      limits: options.limits,
      pricing: options.pricing,
      sample,
    });
    if (planned.skipReason) {
      markBudgetSkipped(sample, planned.skipReason);
      continue;
    }
    if (planned.maxTokens < sample.maxOutputTokens) {
      warnings.push(
        `${sample.id}: 请求 max_tokens 被剩余预算夹到 ${planned.maxTokens}（样本上限 ${sample.maxOutputTokens}）`,
      );
    }

    const request = buildProviderRequest({
      options,
      apiKey,
      system: sample.system,
      prompt: sample.prompt,
      maxTokens: planned.maxTokens,
    });

    try {
      const { response, attempts } = await requestWithRetry({
        request,
        options,
        apiKey,
        fetchImpl,
        onAttempt: () => {
          state.networkCalls += 1;
        },
        onHttpSuccess: () => {
          state.requests += 1;
          state.httpSuccessResponses += 1;
        },
        // 2xx 之后读 body 失败的重试会再次计费：只有付费请求预算还有余额才允许重试。
        canRetry: () => state.requests < options.limits.maxRequests,
      });
      const parsed = parseProviderResponse(options.protocol, response.payload);
      state.parsedResponses += 1;
      if (parsed.text.trim() === "") {
        throw new ProviderError("provider 响应缺少文本内容", {
          httpStatus: response.httpStatus,
          retryable: false,
        });
      }
      const usageAvailable = parsed.inputTokens !== null && parsed.outputTokens !== null;
      const inputTokens = parsed.inputTokens ?? 0;
      const outputTokens = parsed.outputTokens ?? 0;
      const costUsd = roundCost(
        (inputTokens / 1_000_000) * options.pricing.inputUsdPerMtok +
          (outputTokens / 1_000_000) * options.pricing.outputUsdPerMtok,
      );
      state.inputTokens += inputTokens;
      state.outputTokens += outputTokens;
      state.costUsd = roundCost(state.costUsd + costUsd);

      // 每个响应后立即评估所有上限（含费用），最后一个样本越界同样要失败。
      for (const reason of reasonsAfterResponse(state, options.limits)) {
        budgetState.exceeded = true;
        budgetState.reasons.add(reason);
      }

      if (!usageAvailable) {
        state.stopped = true;
        state.stopReason = "incomplete-usage";
        warnings.push(
          `${sample.id}: provider 未返回完整 usage（incomplete-usage），token 与费用按已返回字段记为 0，实际用量未知；按策略停止后续付费请求`,
        );
      }

      const assertionResult = computeAssertions(sample, parsed.text, {
        outputTokens: parsed.outputTokens,
      });
      const text = parsed.text;
      samples.push({
        promptId: sample.id,
        kind: sample.kind,
        status: usageAvailable ? "ok" : "usage-incomplete",
        retries: attempts - 1,
        usage: {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
          costUsd,
          available: usageAvailable,
        },
        assertions: assertionResult.assertions,
        assertionsPassed: assertionResult.passed,
        assertionCount: assertionResult.assertionCount,
        assertionFailedCount: assertionResult.failedCount,
        output: {
          chars: Array.from(text).length,
          nonWhitespaceChars: countChars(text),
          sha256: createHash("sha256").update(text, "utf8").digest("hex"),
          excerpt: truncate(text.replace(/\s+/gu, " ").trim(), 160),
          stopReason: parsed.stopReason,
        },
        humanReview: null,
        comparison: null,
        error: null,
        skipReason: null,
      });
      if (parsed.stopReason === "max_tokens" || parsed.stopReason === "length") {
        warnings.push(`${sample.id}: 输出因 max_tokens 截断，结构断言可能因此失败`);
      }
    } catch (error) {
      const message = truncate(sanitizeSecret(error?.message ?? String(error), apiKey), 500);
      samples.push({
        promptId: sample.id,
        kind: sample.kind,
        status: "error",
        retries: error?.attempts === undefined ? null : Math.max(error.attempts - 1, 0),
        usage: zeroUsage(),
        assertions: [],
        assertionsPassed: null,
        assertionCount: 0,
        assertionFailedCount: 0,
        output: null,
        humanReview: null,
        comparison: null,
        error: {
          message,
          httpStatus: error?.httpStatus ?? null,
        },
        skipReason: null,
      });
    }
  }

  const samplesByPrompt = new Map(samples.map((sample) => [sample.promptId, sample]));
  let badcaseReport;
  if (badcases.loaded) {
    const evaluated = evaluateBadcases(badcases.cases, samplesByPrompt);
    badcaseReport = {
      loaded: true,
      path: badcases.path,
      total: badcases.total,
      evaluated: badcases.cases.length,
      skipped: badcases.skipped ?? [],
      entries: evaluated.entries,
      summary: evaluated.summary,
    };
  } else {
    badcaseReport = {
      loaded: false,
      reason: badcases.reason ?? "已禁用",
      total: 0,
      evaluated: 0,
      skipped: [],
      entries: [],
      summary: null,
    };
  }

  const budgetExceeded = {
    exceeded: budgetState.exceeded,
    reasons: [...budgetState.reasons].sort(),
    skippedSamples: [...budgetState.skippedSamples],
    stoppedSamples: [...stoppedSamples],
    stopReason: state.stopped ? state.stopReason : null,
  };
  const verdict = buildVerdict(samples, badcaseReport, budgetExceeded);
  const comparison = baseReport
    ? compareWithBase(samples, baseReport, options)
    : null;
  if (comparison?.differentModel) {
    warnings.push("base-report 的 provider/model 与本次不同，对比只反映结构断言变化，不能归因于模型能力");
  }
  if (comparison && comparison.removedIds.length > 0) {
    warnings.push(
      `base-report 中有 ${comparison.removedIds.length} 个样本不在本次语料中（removed）：${comparison.removedIds.join(", ")}；它们不会出现在 comparison.samples 里，需人工确认是否被有意删除`,
    );
  }
  const plan = estimatePlan(corpus, options.limits, options.pricing);
  const durationMs = Date.now() - startedAt;
  const usageMissingSamples = samples
    .filter((sample) => sample.status === "usage-incomplete")
    .map((sample) => sample.promptId);

  return {
    schemaVersion: 1,
    tool: "dsh-miaowu/eval-model",
    kind: REPORT_KIND,
    generatedAt: new Date().toISOString(),
    provider: options.provider,
    model: options.model,
    protocol: options.protocol,
    baseUrl: sanitizeSecret(options.baseUrl, apiKey),
    deterministic: false,
    modelRuns: true,
    // paidModelCalls 与 httpSuccessResponses 都统计收到的 2xx 响应（多数 provider 2xx 即计费）；
    // 二者拆开是为了让“解析失败的 2xx”仍然可见。usage.parsedResponses 才是成功解析的响应数。
    paidModelCalls: state.requests,
    httpSuccessResponses: state.httpSuccessResponses,
    networkCalls: state.networkCalls,
    policies: {
      redirect: "manual",
      usageIncomplete: "stop-subsequent-requests",
      bodyReadFailure: "retry-within-max-requests",
    },
    inputs: {
      corpus: corpus.path,
      badcases: badcases.loaded ? badcases.path : null,
      baseReport: baseReport ? baseReport.path : null,
    },
    budget: {
      limits: options.limits,
      pricing: options.pricing,
      ...plan,
    },
    budgetExceeded,
    usage: {
      requests: state.requests,
      httpSuccessResponses: state.httpSuccessResponses,
      parsedResponses: state.parsedResponses,
      networkCalls: state.networkCalls,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      totalTokens: state.inputTokens + state.outputTokens,
      costUsd: state.costUsd,
      pricingConfigured: options.pricing.configured,
      usageMissingSamples,
      incompleteUsage: usageMissingSamples.length > 0,
      durationMs,
    },
    badcases: badcaseReport,
    comparison,
    samples,
    verdict,
    warnings,
    disclaimer: REPORT_DISCLAIMER,
  };
}

async function writeOutput(file, content) {
  const absolute = path.resolve(file);
  const directory = path.dirname(absolute);
  await mkdir(directory, { recursive: true });
  // 临时文件 + rename 原子替换：中途失败不会留下半个报告，也不会覆盖旧报告。
  const temporary = path.join(
    directory,
    `.${path.basename(absolute)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    await writeFile(temporary, content, "utf8");
    await rename(temporary, absolute);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function printLiveSummary(report, keySource, reportPath) {
  const lines = [];
  const countByStatus = (status) =>
    report.samples.filter((sample) => sample.status === status).length;
  const okCount = countByStatus("ok");
  const usageIncompleteCount = countByStatus("usage-incomplete");
  const errorCount = countByStatus("error");
  const skippedCount = countByStatus("budget-skipped");
  const stoppedCount = countByStatus("stopped");
  lines.push("dsh-miaowu 真实 provider 质量评测完成");
  lines.push(
    `- 样本：${okCount} ok / ${usageIncompleteCount} usage-incomplete / ${errorCount} error / ${skippedCount} budget-skipped / ${stoppedCount} stopped`,
  );
  lines.push(
    `- 请求：${report.usage.requests} 个 2xx 付费响应（其中 ${report.usage.parsedResponses} 个解析成功），${report.usage.networkCalls} 次网络尝试`,
  );
  lines.push(
    `- usage：输入 ${report.usage.inputTokens} / 输出 ${report.usage.outputTokens} / 合计 ${report.usage.totalTokens} tokens`,
  );
  lines.push(
    `- 费用：${report.usage.pricingConfigured ? `$${report.usage.costUsd.toFixed(6)}（按实际 usage 与配置单价）` : "未配置单价，费用按 0 记录"}`,
  );
  if (report.usage.incompleteUsage) {
    lines.push(
      `- 注意：${report.usage.usageMissingSamples.length} 个样本 usage 不完整，token / 费用只是下限，实际用量未知`,
    );
  }
  lines.push(
    `- 断言：通过 ${report.verdict.assertionsPassed} / 失败 ${report.verdict.assertionsFailed}`,
  );
  if (report.badcases.loaded) {
    lines.push(
      `- badcase：${report.badcases.total} 条，fixed 回归 ${report.verdict.badcases.regressed}，未验证 ${report.verdict.badcases.unverified}`,
    );
  }
  lines.push(`- 结论：${report.verdict.status}`);
  if (report.budgetExceeded.exceeded) {
    lines.push(`- 预算停止：${report.budgetExceeded.reasons.join(", ")}`);
  }
  lines.push(`- 密钥来源：${keySource ?? "未知"}（值未写入报告或日志）`);
  lines.push(`- 报告：${path.resolve(reportPath)}`);
  return lines.join("\n");
}

function modeFrom(parsed, env) {
  const envConfirm = env.DSH_EVAL_CONFIRM === "1";
  const confirmed = parsed.confirm || envConfirm;
  const intent = parsed.live || parsed.confirm;
  if (intent && !confirmed) {
    throw new UsageError(
      "真实请求需要 --confirm 或 DSH_EVAL_CONFIRM=1；本次没有发送任何请求。可先运行 --dry-run 查看计划。",
    );
  }
  return parsed.dryRun !== true && intent;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  activeApiKey = "";
  const parsed = parseArgs(argv);
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const live = modeFrom(parsed, env);
  const corpus = await loadModelCorpus(parsed.corpus ?? DEFAULT_PATHS.corpus);
  const options = buildOptions(parsed, corpus);
  const badcases = options.includeBadcases
    ? await loadModelBadcases(parsed.badcases ?? DEFAULT_PATHS.badcases, {
        promptIds: new Set(corpus.samples.map((sample) => sample.id)),
        explicit: options.badcasesExplicit,
      })
    : { loaded: false, reason: "已禁用", total: 0, cases: [], skipped: [], path: null };
  const plan = estimatePlan(corpus, options.limits, options.pricing);

  if (!live) {
    process.stdout.write(`${formatPlan(corpus, options, plan, badcases)}\n`);
    return 0;
  }

  const baseReport =
    options.baseReportPath === null ? null : await loadBaseReport(options.baseReportPath);
  const { key, source } = resolveApiKey(env);
  if (key === null) {
    throw new UsageError(
      "缺少 API 密钥：请设置 DSH_EVAL_API_KEY、DEEPSEEK_API_KEY 或 DEEPSEEK_API_KEY_FILE。密钥值不会写入报告或日志。",
    );
  }
  activeApiKey = key;

  try {
    // 运行前先确认报告目录可写：付费请求跑完之后才发现路径不可写是最坏情况。
    await mkdir(path.dirname(options.out), { recursive: true });
  } catch (error) {
    throw new UsageError(
      `无法创建报告目录: ${path.dirname(options.out)} (${error?.code ?? error?.message ?? "mkdir-error"})`,
    );
  }

  const report = await runModelEvaluation({
    options,
    corpus,
    badcases,
    apiKey: key,
    baseReport,
  });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  await writeOutput(options.out, json);
  process.stdout.write(`${printLiveSummary(report, source, options.out)}\n`);
  return report.verdict.exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === modulePath) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      const secrets = collectRedactionSecrets();
      const message =
        error instanceof UsageError ? error.message : (error?.stack ?? String(error));
      process.stderr.write(`eval-model: ${sanitizeSecret(message, secrets)}\n`);
      process.exitCode = 2;
    },
  );
}
