/* global process */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  computeAssertions,
  estimatePlan,
  loadBaseReport,
  resolveApiKey,
} from "./eval-model.mjs";

const execFileAsync = promisify(execFile);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const harness = path.join(scriptDir, "eval-model.mjs");
const SECRET = "sk-test-secret-9f3a7c";
const SENSITIVE_ENV = new Set([
  "DSH_EVAL_API_KEY",
  "DEEPSEEK_API_KEY",
  "DEEPSEEK_API_KEY_FILE",
  "DSH_EVAL_CONFIRM",
]);

const GOOD_TEXT =
  "# 测试\n\n雨落在旧站台上，林舟握紧铜钥匙，听见远处传来回声。灯一盏一盏熄灭。\n";
const BAD_TEXT = "禁止词：这段文字没有要求的标题，内容也不够完整。\n";

function makeSample(id, overrides = {}) {
  return {
    id,
    kind: "test",
    system: "你是测试写手。",
    prompt: `写一个 ${id} 的片段。`,
    requiredHeadings: ["# 测试"],
    forbiddenPatterns: ["禁止词"],
    minChars: 10,
    maxOutputTokens: 100,
    ...overrides,
  };
}

function cleanEnv(overrides = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!SENSITIVE_ENV.has(key.toUpperCase())) env[key] = value;
  }
  return { ...env, ...overrides };
}

async function runCli(args, { env = {}, cwd } = {}) {
  try {
    const result = await execFileAsync(process.execPath, [harness, ...args], {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024,
      env: cleanEnv(env),
      ...(cwd === undefined ? {} : { cwd }),
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return {
      code: typeof error.code === "number" ? error.code : 1,
      stdout: error.stdout ?? "",
      stderr: error.stderr ?? "",
    };
  }
}

async function makeWorkspace(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "dsh-eval-model-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function writeJson(file, value) {
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return file;
}

async function writeCorpus(root, samples) {
  return writeJson(path.join(root, "corpus.json"), { schemaVersion: 1, samples });
}

async function writeBadcases(root, cases) {
  return writeJson(path.join(root, "badcases.json"), { schemaVersion: 1, cases });
}

async function readJsonFile(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function startMockProvider(t, {
  content = GOOD_TEXT,
  usage = { input: 100, output: 50 },
  failures = [],
  echoKey = false,
} = {}) {
  const state = {
    attempts: 0,
    requests: 0,
    paths: [],
    headers: [],
    bodies: [],
    content,
    usage,
    failures: [...failures],
  };
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk.toString("utf8");
    });
    request.on("end", () => {
      state.attempts += 1;
      state.paths.push(request.url);
      state.headers.push(request.headers);
      try {
        state.bodies.push(JSON.parse(raw));
      } catch {
        state.bodies.push(null);
      }

      if (echoKey) {
        const key = request.headers["x-api-key"] ?? request.headers.authorization ?? "unknown";
        response
          .writeHead(401, { "content-type": "application/json" })
          .end(JSON.stringify({ error: { message: `invalid key ${key}` } }));
        return;
      }

      const failure = state.failures.shift();
      if (failure !== undefined) {
        const headers = { "content-type": "application/json" };
        if (failure.retryAfter !== undefined) {
          headers["retry-after"] = String(failure.retryAfter);
        }
        response
          .writeHead(failure.status, headers)
          .end(JSON.stringify({ error: { message: failure.message ?? "mock failure" } }));
        return;
      }

      state.requests += 1;
      if (request.url === "/v1/messages") {
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(
            JSON.stringify({
              id: "msg_mock",
              type: "message",
              role: "assistant",
              model: "mock-model",
              content: [{ type: "text", text: state.content }],
              stop_reason: "end_turn",
              usage: {
                input_tokens: state.usage.input,
                output_tokens: state.usage.output,
              },
            }),
          );
        return;
      }
      if (request.url === "/v1/chat/completions") {
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(
            JSON.stringify({
              id: "chatcmpl_mock",
              object: "chat.completion",
              model: "mock-model",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: state.content },
                  finish_reason: "stop",
                },
              ],
              usage: {
                prompt_tokens: state.usage.input,
                completion_tokens: state.usage.output,
              },
            }),
          );
        return;
      }
      response.writeHead(404, { "content-type": "text/plain" }).end("not found");
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  return { baseUrl: `http://127.0.0.1:${address.port}`, state };
}

function liveArgs({ baseUrl, corpus, out, protocol = "anthropic", extra = [] }) {
  return [
    "--run",
    "--confirm",
    "--protocol",
    protocol,
    "--base-url",
    baseUrl,
    "--model",
    "mock-model",
    "--provider",
    "mock-provider",
    "--corpus",
    corpus,
    "--out",
    out,
    "--retry-delay-ms",
    "1",
    "--no-badcases",
    ...extra,
  ];
}

test("dry-run is the default, makes zero network calls and writes no report", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a"), makeSample("sample-b")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const explicit = await runCli([
    "--dry-run",
    "--base-url",
    server.baseUrl,
    "--corpus",
    corpus,
    "--out",
    out,
  ]);
  assert.equal(explicit.code, 0, explicit.stderr);
  assert.match(explicit.stdout, /dry-run/u);
  assert.match(explicit.stdout, /2 个样本/u);
  assert.match(explicit.stdout, /预计最大费用/u);
  assert.match(explicit.stdout, /网络请求：0/u);
  assert.equal(server.state.attempts, 0);
  assert.equal(await exists(out), false);

  const bare = await runCli(["--base-url", server.baseUrl, "--corpus", corpus, "--out", out]);
  assert.equal(bare.code, 0, bare.stderr);
  assert.match(bare.stdout, /dry-run/u);
  assert.equal(server.state.attempts, 0);
  assert.equal(await exists(out), false);
});

test("a live intent without confirm is refused before any request", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const run = await runCli([
    "--run",
    "--base-url",
    server.baseUrl,
    "--corpus",
    corpus,
    "--out",
    out,
  ]);
  assert.equal(run.code, 2);
  assert.match(run.stderr, /--confirm/u);
  assert.equal(server.state.attempts, 0);
  assert.equal(await exists(out), false);
});

test("confirm plus a fake provider runs two samples with actual usage and cost", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a"), makeSample("sample-b")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: [
        "--max-requests",
        "5",
        "--input-usd-per-mtok",
        "1",
        "--output-usd-per-mtok",
        "2",
      ],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.equal(server.state.requests, 2);
  assert.equal(server.state.attempts, 2);
  assert.equal(server.state.headers[0]["x-api-key"], SECRET);
  assert.equal(server.state.headers[0].authorization, undefined);
  assert.equal(server.state.paths[0], "/v1/messages");

  const raw = await readFile(out, "utf8");
  const report = JSON.parse(raw);
  assert.equal(report.tool, "dsh-miaowu/eval-model");
  assert.equal(report.kind, "model-quality");
  assert.equal(report.deterministic, false);
  assert.equal(report.modelRuns, true);
  assert.equal(report.label, undefined);
  assert.equal(report.aggregate, undefined);
  assert.equal(report.paidModelCalls, 2);
  assert.equal(report.networkCalls, 2);
  assert.equal(report.provider, "mock-provider");
  assert.equal(report.model, "mock-model");
  assert.equal(report.protocol, "anthropic");
  assert.equal(typeof report.generatedAt, "string");
  assert.equal(report.samples.length, 2);
  assert.equal(report.badcases.loaded, false);
  assert.equal(report.comparison, null);
  assert.equal(report.usage.requests, 2);
  assert.equal(report.usage.inputTokens, 200);
  assert.equal(report.usage.outputTokens, 100);
  assert.equal(report.usage.totalTokens, 300);
  assert.ok(Math.abs(report.usage.costUsd - 0.0004) < 1e-9);
  assert.equal(report.budget.limits.maxRequests, 5);
  assert.equal(report.budgetExceeded.exceeded, false);
  assert.equal(report.verdict.status, "structure-pass");
  assert.equal(report.verdict.exitCode, 0);
  assert.match(report.disclaimer, /不构成模型质量评分/u);
  for (const sample of report.samples) {
    assert.equal(sample.status, "ok");
    assert.equal(sample.humanReview, null);
    assert.equal(sample.comparison, null);
    assert.equal(sample.assertionsPassed, true);
    assert.equal(typeof sample.output.sha256, "string");
    assert.match(sample.output.sha256, /^[a-f0-9]{64}$/u);
    assert.equal(sample.usage.inputTokens, 100);
    assert.equal(sample.usage.outputTokens, 50);
  }
  assert.doesNotMatch(raw, new RegExp(SECRET, "u"));
  assert.doesNotMatch(run.stdout, new RegExp(SECRET, "u"));
  assert.doesNotMatch(run.stderr, new RegExp(SECRET, "u"));
});

test("openai protocol uses Bearer auth and OpenAI usage fields", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-openai")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const run = await runCli(
    liveArgs({ baseUrl: server.baseUrl, corpus, out, protocol: "openai" }),
    { env: { DEEPSEEK_API_KEY: SECRET } },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.equal(server.state.requests, 1);
  assert.equal(server.state.paths[0], "/v1/chat/completions");
  assert.equal(server.state.headers[0].authorization, `Bearer ${SECRET}`);
  assert.equal(server.state.headers[0]["x-api-key"], undefined);

  const report = await readJsonFile(out);
  assert.equal(report.protocol, "openai");
  assert.equal(report.usage.inputTokens, 100);
  assert.equal(report.usage.outputTokens, 50);
  assert.equal(report.samples[0].status, "ok");
  assert.equal(report.samples[0].assertionsPassed, true);
});

test("DSH_EVAL_CONFIRM=1 confirms a --run request", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-env")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const run = await runCli(
    [
      "--run",
      "--base-url",
      server.baseUrl,
      "--corpus",
      corpus,
      "--out",
      out,
      "--no-badcases",
    ],
    { env: { DSH_EVAL_API_KEY: SECRET, DSH_EVAL_CONFIRM: "1" } },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.equal(server.state.requests, 1);
  assert.equal((await readJsonFile(out)).paidModelCalls, 1);
});

test("429 is retried while only the successful response is billed", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-retry")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t, {
    failures: [{ status: 429, retryAfter: 0 }],
  });

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: ["--retries", "2"],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.equal(server.state.attempts, 2);
  assert.equal(server.state.requests, 1);

  const report = await readJsonFile(out);
  assert.equal(report.networkCalls, 2);
  assert.equal(report.paidModelCalls, 1);
  assert.equal(report.usage.requests, 1);
  assert.equal(report.samples[0].retries, 1);
  assert.equal(report.samples[0].status, "ok");
  assert.equal(report.verdict.status, "structure-pass");
});

test("max-requests stops later samples and reports budgetExceeded", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [
    makeSample("sample-a"),
    makeSample("sample-b"),
    makeSample("sample-c"),
  ]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: ["--max-requests", "2"],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 1, run.stderr);
  assert.equal(server.state.requests, 2);

  const report = await readJsonFile(out);
  assert.equal(report.usage.requests, 2);
  assert.equal(report.budgetExceeded.exceeded, true);
  assert.deepEqual(report.budgetExceeded.reasons, ["max-requests"]);
  assert.deepEqual(report.budgetExceeded.skippedSamples, ["sample-c"]);
  assert.equal(report.samples[2].status, "budget-skipped");
  assert.equal(report.samples[2].skipReason, "max-requests");
  assert.equal(report.verdict.status, "incomplete-budget");
  assert.equal(report.verdict.exitCode, 1);
});

test("max-output-tokens stops after the request that reaches the cap", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a"), makeSample("sample-b")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: ["--max-output-tokens", "50"],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 1, run.stderr);
  assert.equal(server.state.requests, 1);

  const report = await readJsonFile(out);
  assert.equal(report.usage.outputTokens, 50);
  assert.equal(report.budgetExceeded.exceeded, true);
  assert.deepEqual(report.budgetExceeded.reasons, ["max-output-tokens"]);
  assert.deepEqual(report.budgetExceeded.skippedSamples, ["sample-b"]);
  assert.equal(report.samples[1].status, "budget-skipped");
});

test("max-cost-usd stops after the request that crosses the cap", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a"), makeSample("sample-b")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: [
        "--input-usd-per-mtok",
        "1",
        "--output-usd-per-mtok",
        "1",
        "--max-cost-usd",
        "0.0001",
      ],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 1, run.stderr);
  assert.equal(server.state.requests, 1);

  const report = await readJsonFile(out);
  assert.ok(Math.abs(report.usage.costUsd - 0.00015) < 1e-9);
  assert.equal(report.budgetExceeded.exceeded, true);
  assert.deepEqual(report.budgetExceeded.reasons, ["max-cost-usd"]);
  assert.deepEqual(report.budgetExceeded.skippedSamples, ["sample-b"]);
  assert.equal(report.samples[1].status, "budget-skipped");
});

test("a provider error echoing the key is redacted everywhere", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-secret")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t, { echoKey: true });

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: ["--retries", "2"],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 1, run.stderr);
  assert.equal(server.state.attempts, 1, `provider was not reached; stderr=${run.stderr}`);
  assert.equal(server.state.requests, 0, `unexpected successful request; stderr=${run.stderr}`);

  const raw = await readFile(out, "utf8");
  const report = JSON.parse(raw);
  assert.equal(report.samples[0].status, "error");
  assert.equal(report.samples[0].error.httpStatus, 401);
  assert.match(report.samples[0].error.message, /\[redacted\]/u);
  assert.doesNotMatch(report.samples[0].error.message, new RegExp(SECRET, "u"));
  assert.doesNotMatch(raw, new RegExp(SECRET, "u"));
  assert.doesNotMatch(run.stdout, new RegExp(SECRET, "u"));
  assert.doesNotMatch(run.stderr, new RegExp(SECRET, "u"));
  assert.equal(report.paidModelCalls, 0);
  assert.equal(report.networkCalls, 1);
  assert.equal(report.verdict.status, "error");
});

test("base-report marks regression and fixed from assertion outcomes", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a"), makeSample("sample-b")]);
  const server = await startMockProvider(t);
  const goodReport = path.join(root, "good-report.json");
  const badReport = path.join(root, "bad-report.json");
  const regressionReport = path.join(root, "regression-report.json");
  const fixedReport = path.join(root, "fixed-report.json");
  const env = { DSH_EVAL_API_KEY: SECRET };

  const first = await runCli(
    liveArgs({ baseUrl: server.baseUrl, corpus, out: goodReport }),
    { env },
  );
  assert.equal(first.code, 0, first.stderr);
  assert.equal((await readJsonFile(goodReport)).comparison, null);

  server.state.content = BAD_TEXT;
  const second = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out: regressionReport,
      extra: ["--base-report", goodReport],
    }),
    { env },
  );
  assert.equal(second.code, 1, second.stderr);
  const regressed = await readJsonFile(regressionReport);
  assert.equal(regressed.comparison.summary.regression, 2);
  assert.deepEqual(
    regressed.samples.map((sample) => sample.comparison),
    ["regression", "regression"],
  );
  await writeFile(badReport, JSON.stringify(regressed), "utf8");
  assert.equal(regressed.verdict.status, "structure-fail");

  server.state.content = GOOD_TEXT;
  const third = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out: fixedReport,
      extra: ["--base-report", badReport],
    }),
    { env },
  );
  assert.equal(third.code, 0, third.stderr);
  const fixed = await readJsonFile(fixedReport);
  assert.equal(fixed.comparison.summary.fixed, 2);
  assert.deepEqual(
    fixed.samples.map((sample) => sample.comparison),
    ["fixed", "fixed"],
  );
  assert.equal(fixed.verdict.status, "structure-pass");
});

test("badcases participate in the verdict and --no-badcases filters them", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a")]);
  const badcases = await writeBadcases(root, [
    {
      id: "BC-001",
      kind: "missing-heading",
      promptId: "sample-a",
      symptom: "缺少要求的标题",
      expected: "assertions-pass",
      status: "fixed",
    },
    {
      id: "BC-002",
      kind: "missing-heading",
      promptId: "sample-a",
      symptom: "标题缺失仍然存在",
      expected: "required-headings",
      status: "open",
    },
  ]);
  const out = path.join(root, "report.json");
  const filteredOut = path.join(root, "report-filtered.json");
  const server = await startMockProvider(t, { content: BAD_TEXT });
  const env = { DSH_EVAL_API_KEY: SECRET };

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: ["--badcases", badcases],
    }),
    { env },
  );
  assert.equal(run.code, 1, run.stderr);
  const report = await readJsonFile(out);
  assert.equal(report.badcases.loaded, true);
  assert.equal(report.badcases.total, 2);
  const fixed = report.badcases.entries.find((entry) => entry.id === "BC-001");
  assert.equal(fixed.outcome, "regressed");
  const open = report.badcases.entries.find((entry) => entry.id === "BC-002");
  assert.equal(open.outcome, "still-present");
  assert.equal(report.verdict.badcases.regressed, 1);
  assert.equal(report.verdict.status, "badcase-regression");

  const filtered = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out: filteredOut,
      extra: ["--no-badcases"],
    }),
    { env },
  );
  assert.equal(filtered.code, 1, filtered.stderr);
  const filteredReport = await readJsonFile(filteredOut);
  assert.equal(filteredReport.badcases.loaded, false);
  assert.deepEqual(filteredReport.badcases.entries, []);
  assert.equal(filteredReport.verdict.badcases.loaded, false);
  assert.equal(filteredReport.verdict.status, "structure-fail");
  assert.equal(filteredReport.verdict.badcases.regressed, undefined);
});

test("API key resolution follows DSH_EVAL_API_KEY, DEEPSEEK_API_KEY, then file", async (t) => {
  const root = await makeWorkspace(t);
  const keyFile = path.join(root, "key.txt");
  await writeFile(keyFile, `  file-key\n`, "utf8");

  assert.deepEqual(
    resolveApiKey({
      DSH_EVAL_API_KEY: "dsh-key",
      DEEPSEEK_API_KEY: "deepseek-key",
      DEEPSEEK_API_KEY_FILE: keyFile,
    }),
    { key: "dsh-key", source: "DSH_EVAL_API_KEY" },
  );
  assert.deepEqual(
    resolveApiKey({ DEEPSEEK_API_KEY: "deepseek-key", DEEPSEEK_API_KEY_FILE: keyFile }),
    { key: "deepseek-key", source: "DEEPSEEK_API_KEY" },
  );
  assert.deepEqual(resolveApiKey({ DEEPSEEK_API_KEY_FILE: keyFile }), {
    key: "file-key",
    source: "DEEPSEEK_API_KEY_FILE",
  });
  assert.deepEqual(resolveApiKey({}), { key: null, source: null });
});

test("assertion checks and plan estimation are deterministic and separate from quality", () => {
  const sample = makeSample("sample-unit");
  const good = computeAssertions(sample, GOOD_TEXT, { outputTokens: 50 });
  assert.equal(good.passed, true);
  assert.equal(good.failedCount, 0);
  assert.equal(good.assertions.length, 4);
  assert.equal(good.assertions.find((entry) => entry.type === "max-output-tokens").passed, true);

  const bad = computeAssertions(sample, BAD_TEXT, { outputTokens: 50 });
  assert.equal(bad.passed, false);
  assert.equal(bad.assertions.find((entry) => entry.type === "required-headings").passed, false);
  assert.equal(bad.assertions.find((entry) => entry.type === "forbidden-patterns").passed, false);
  assert.equal(bad.assertions.find((entry) => entry.type === "min-chars").passed, true);

  const over = computeAssertions(sample, GOOD_TEXT, { outputTokens: 101 });
  assert.equal(over.passed, false);
  assert.equal(over.assertions.find((entry) => entry.type === "max-output-tokens").passed, false);

  const plan = estimatePlan(
    { samples: [sample] },
    { maxRequests: 1, maxInputTokens: 100_000, maxOutputTokens: 100 },
    { inputUsdPerMtok: 1, outputUsdPerMtok: 2, configured: true },
  );
  assert.equal(plan.estimatedRequests, 1);
  assert.ok(plan.estimatedInputTokens > 0);
  assert.ok(plan.estimatedMaxCostUsd > 0);
});

test("a deterministic report is rejected as a model base-report", async (t) => {
  const root = await makeWorkspace(t);
  const file = await writeJson(path.join(root, "deterministic.json"), {
    kind: "model-quality",
    deterministic: true,
    modelRuns: false,
    samples: [],
  });
  await assert.rejects(loadBaseReport(file), /确定性/u);
});
