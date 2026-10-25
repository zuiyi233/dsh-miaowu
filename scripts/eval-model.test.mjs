/* global process */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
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
  sanitizeSecret,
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
      // 防止 CLI 挂起把测试（以及未来的 verify）拖死；超时后强杀。
      timeout: 90_000,
      killSignal: "SIGKILL",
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
  omitUsage = false,
  invalidJsonCount = 0,
  hangBodyCount = 0,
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
    omitUsage,
    invalidJsonRemaining: invalidJsonCount,
    hangBodyRemaining: hangBodyCount,
  };
  const server = createServer((request, response) => {
    let raw = "";
    request.on("error", () => {});
    response.on("error", () => {});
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

      // 先发 200 头再挂起 body：模拟“body 阶段超时”，客户端应把它当作可重试。
      if (state.hangBodyRemaining > 0) {
        state.hangBodyRemaining -= 1;
        response.writeHead(200, { "content-type": "application/json" });
        response.write('{"id":"msg_partial"');
        return;
      }

      // 2xx 但不是合法 JSON：该响应已经计费，解析失败不能回滚请求数。
      if (state.invalidJsonRemaining > 0) {
        state.invalidJsonRemaining -= 1;
        response
          .writeHead(200, { "content-type": "application/json" })
          .end('{"broken":');
        return;
      }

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
              usage: state.omitUsage
                ? undefined
                : {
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
              usage: state.omitUsage
                ? undefined
                : {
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
  t.after(
    () =>
      new Promise((resolve) => {
        // 挂起的 body 测试会留下未关闭的 socket，先强关再 close，避免测试进程挂住。
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  );
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  return { baseUrl: `http://127.0.0.1:${address.port}`, state };
}

async function startRedirectServer(t, location) {
  const state = { attempts: 0, paths: [], headers: [] };
  const server = createServer((request, response) => {
    request.on("error", () => {});
    response.on("error", () => {});
    request.resume();
    request.on("end", () => {
      state.attempts += 1;
      state.paths.push(request.url);
      state.headers.push(request.headers);
      response.writeHead(307, { location, "content-type": "text/plain" }).end("redirect");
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

function liveArgs({
  baseUrl,
  corpus,
  out,
  protocol = "anthropic",
  badcases = null,
  extra = [],
}) {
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
    ...(badcases === null ? ["--no-badcases"] : ["--badcases", badcases]),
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

test("request bodies carry system/messages and clamp max_tokens to the remaining output budget", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-body")]);
  const server = await startMockProvider(t, { usage: { input: 100, output: 10 } });
  const env = { DSH_EVAL_API_KEY: SECRET };

  const anthropicOut = path.join(root, "anthropic.json");
  const anthropicRun = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out: anthropicOut,
      extra: ["--max-output-tokens", "40"],
    }),
    { env },
  );
  assert.equal(anthropicRun.code, 0, anthropicRun.stderr);
  const anthropicBody = server.state.bodies[0];
  assert.equal(anthropicBody.model, "mock-model");
  assert.equal(anthropicBody.system, "你是测试写手。");
  assert.deepEqual(anthropicBody.messages, [
    { role: "user", content: "写一个 sample-body 的片段。" },
  ]);
  assert.equal(anthropicBody.max_tokens, 40, "max_tokens 必须夹到剩余输出预算");
  assert.equal(anthropicBody.stream, undefined);
  const anthropicReport = await readJsonFile(anthropicOut);
  assert.equal(anthropicReport.samples[0].status, "ok");
  assert.ok(
    anthropicReport.warnings.some((entry) => /max_tokens 被剩余预算夹到 40/u.test(entry)),
    `warnings=${JSON.stringify(anthropicReport.warnings)}`,
  );

  const openaiOut = path.join(root, "openai.json");
  const openaiRun = await runCli(
    liveArgs({ baseUrl: server.baseUrl, corpus, out: openaiOut, protocol: "openai" }),
    { env },
  );
  assert.equal(openaiRun.code, 0, openaiRun.stderr);
  const openaiBody = server.state.bodies[1];
  assert.equal(openaiBody.model, "mock-model");
  assert.equal(openaiBody.max_tokens, 100);
  assert.deepEqual(openaiBody.messages, [
    { role: "system", content: "你是测试写手。" },
    { role: "user", content: "写一个 sample-body 的片段。" },
  ]);
  assert.equal(openaiBody.system, undefined);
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

test("a 3xx redirect is refused and the redirect target never sees the key", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-redirect")]);
  const out = path.join(root, "report.json");
  const target = await startMockProvider(t);
  const source = await startRedirectServer(t, `${target.baseUrl}/v1/messages`);

  const run = await runCli(
    liveArgs({ baseUrl: source.baseUrl, corpus, out }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 1, run.stderr);
  assert.equal(source.state.attempts, 1);
  assert.equal(target.state.attempts, 0, "重定向目标不能收到任何请求");
  assert.equal(target.state.headers.length, 0);

  const raw = await readFile(out, "utf8");
  const report = JSON.parse(raw);
  assert.equal(report.samples[0].status, "error");
  assert.equal(report.samples[0].error.httpStatus, 307);
  assert.match(report.samples[0].error.message, /重定向/u);
  assert.equal(report.paidModelCalls, 0);
  assert.equal(report.httpSuccessResponses, 0);
  assert.equal(report.networkCalls, 1, "3xx 不能重试");
  assert.equal(report.verdict.status, "error");
  assert.doesNotMatch(raw, new RegExp(SECRET, "u"));
});

test("base-url rejects non-loopback http and userinfo before any request", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-url")]);

  const insecure = await runCli([
    "--dry-run",
    "--base-url",
    "http://example.com",
    "--corpus",
    corpus,
  ]);
  assert.equal(insecure.code, 2);
  assert.match(insecure.stderr, /回环|https/u);

  const password = "hunter2-plain-password";
  const userinfo = await runCli([
    "--dry-run",
    "--base-url",
    `http://user:${password}@127.0.0.1:9`,
    "--corpus",
    corpus,
  ]);
  assert.equal(userinfo.code, 2);
  assert.match(userinfo.stderr, /userinfo|用户名/u);
  assert.doesNotMatch(userinfo.stderr, new RegExp(password, "u"));
  assert.doesNotMatch(userinfo.stdout, new RegExp(password, "u"));
});

test("a body-stage timeout is retried within the paid-request budget", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-body-timeout")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t, { hangBodyCount: 1 });

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: ["--timeout-ms", "300", "--retries", "2", "--max-requests", "3"],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.equal(server.state.attempts, 2);
  const report = await readJsonFile(out);
  assert.equal(report.samples[0].status, "ok");
  assert.equal(report.samples[0].retries, 1);
  assert.equal(report.networkCalls, 2);
  // 两次都是 2xx：第一次读 body 超时，第二次成功；两个响应都计费。
  assert.equal(report.paidModelCalls, 2);
  assert.equal(report.httpSuccessResponses, 2);
  assert.equal(report.usage.parsedResponses, 1);
  assert.equal(report.verdict.status, "structure-pass");

  // 预算只剩 1 个请求时，不再为重试付费，错误信息必须写明“未重试”。
  const limitedRoot = await makeWorkspace(t);
  const limitedCorpus = await writeCorpus(limitedRoot, [
    makeSample("sample-body-timeout-limited"),
  ]);
  const limitedOut = path.join(limitedRoot, "report.json");
  server.state.hangBodyRemaining = 1;
  const limited = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus: limitedCorpus,
      out: limitedOut,
      extra: ["--timeout-ms", "300", "--retries", "2", "--max-requests", "1"],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(limited.code, 1, limited.stderr);
  const limitedReport = await readJsonFile(limitedOut);
  assert.equal(limitedReport.samples[0].status, "error");
  assert.match(limitedReport.samples[0].error.message, /未重试/u);
  assert.equal(limitedReport.paidModelCalls, 1);
});

test("a 2xx response with invalid JSON is billed and consumes max-requests", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [
    makeSample("sample-invalid-json"),
    makeSample("sample-after-invalid"),
  ]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t, { invalidJsonCount: 1 });

  const run = await runCli(
    liveArgs({
      baseUrl: server.baseUrl,
      corpus,
      out,
      extra: ["--max-requests", "1"],
    }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 1, run.stderr);
  assert.equal(server.state.attempts, 1, "max-requests 用尽后不能再发请求");

  const report = await readJsonFile(out);
  assert.equal(report.paidModelCalls, 1);
  assert.equal(report.httpSuccessResponses, 1);
  assert.equal(report.usage.requests, 1);
  assert.equal(report.usage.parsedResponses, 0);
  assert.equal(report.samples[0].status, "error");
  assert.equal(report.samples[0].error.httpStatus, 200);
  assert.match(report.samples[0].error.message, /JSON/u);
  assert.equal(report.samples[1].status, "budget-skipped");
  assert.equal(report.samples[1].skipReason, "max-requests");
  assert.deepEqual(report.budgetExceeded.reasons, ["max-requests"]);
  assert.equal(report.verdict.status, "error");
  assert.equal(report.verdict.exitCode, 1);
});

test("missing usage is incomplete-usage: no pass verdict, no further paid requests", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [
    makeSample("sample-no-usage"),
    makeSample("sample-not-requested"),
  ]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t, { omitUsage: true });

  const run = await runCli(
    liveArgs({ baseUrl: server.baseUrl, corpus, out }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 1, run.stderr);
  assert.equal(server.state.attempts, 1, "usage 缺失后不能继续发后续付费请求");
  assert.equal(server.state.requests, 1);

  const report = await readJsonFile(out);
  assert.equal(report.samples[0].status, "usage-incomplete");
  assert.equal(report.samples[0].usage.available, false);
  assert.equal(report.samples[0].usage.inputTokens, 0);
  assert.equal(report.samples[0].usage.costUsd, 0);
  assert.equal(report.samples[1].status, "stopped");
  assert.equal(report.samples[1].skipReason, "incomplete-usage");
  assert.equal(report.usage.incompleteUsage, true);
  assert.deepEqual(report.usage.usageMissingSamples, ["sample-no-usage"]);
  assert.equal(report.paidModelCalls, 1);
  assert.equal(report.verdict.status, "incomplete-usage");
  assert.equal(report.verdict.exitCode, 1);
  assert.deepEqual(report.verdict.usageIncompleteSamples, ["sample-no-usage"]);
  assert.deepEqual(report.verdict.stoppedSamples, ["sample-not-requested"]);
  assert.ok(
    report.warnings.some((entry) => /incomplete-usage/u.test(entry)),
    `warnings=${JSON.stringify(report.warnings)}`,
  );
});

test("a singleton run that crosses a token or cost cap still fails as incomplete-budget", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-single")]);
  const server = await startMockProvider(t);
  const env = { DSH_EVAL_API_KEY: SECRET };
  const cases = [
    {
      name: "cost",
      extra: ["--input-usd-per-mtok", "1", "--output-usd-per-mtok", "1", "--max-cost-usd", "0.0001"],
      reason: "max-cost-usd",
    },
    {
      name: "output",
      extra: ["--max-output-tokens", "40"],
      reason: "max-output-tokens",
    },
    {
      name: "input",
      extra: ["--max-input-tokens", "50"],
      reason: "max-input-tokens",
    },
  ];

  for (const testCase of cases) {
    const out = path.join(root, `${testCase.name}.json`);
    const run = await runCli(
      liveArgs({ baseUrl: server.baseUrl, corpus, out, extra: testCase.extra }),
      { env },
    );
    assert.equal(run.code, 1, `${testCase.name}: ${run.stderr}`);
    const report = await readJsonFile(out);
    assert.equal(report.samples.length, 1, `${testCase.name}: 只有一个样本`);
    assert.notEqual(report.samples[0].status, "budget-skipped", testCase.name);
    assert.equal(report.budgetExceeded.exceeded, true, testCase.name);
    assert.deepEqual(report.budgetExceeded.reasons, [testCase.reason], testCase.name);
    assert.deepEqual(report.budgetExceeded.skippedSamples, [], testCase.name);
    assert.equal(report.verdict.status, "incomplete-budget", testCase.name);
    assert.equal(report.verdict.exitCode, 1, testCase.name);
  }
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

test("base-report reports removed samples instead of dropping them silently", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-a"), makeSample("sample-b")]);
  const out = path.join(root, "report.json");
  const server = await startMockProvider(t);
  const base = await writeJson(path.join(root, "base.json"), {
    kind: "model-quality",
    deterministic: false,
    modelRuns: true,
    generatedAt: "2026-10-01T00:00:00.000Z",
    provider: "mock-provider",
    model: "mock-model",
    samples: [
      { promptId: "sample-a", status: "ok", assertionsPassed: true },
      { promptId: "sample-removed", status: "ok", assertionsPassed: false },
    ],
  });

  const run = await runCli(
    liveArgs({ baseUrl: server.baseUrl, corpus, out, extra: ["--base-report", base] }),
    { env: { DSH_EVAL_API_KEY: SECRET } },
  );
  assert.equal(run.code, 0, run.stderr);
  const report = await readJsonFile(out);
  assert.equal(report.comparison.summary.pass, 1);
  assert.equal(report.comparison.summary.new, 1);
  assert.equal(report.comparison.summary.removed, 1);
  assert.deepEqual(report.comparison.removedIds, ["sample-removed"]);
  assert.ok(
    report.warnings.some((entry) => /sample-removed/u.test(entry)),
    `warnings=${JSON.stringify(report.warnings)}`,
  );
});

test("the default report path is .tmp/model-report.json and writes atomically", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-default-out")]);
  const server = await startMockProvider(t);

  const run = await runCli(
    [
      "--run",
      "--confirm",
      "--base-url",
      server.baseUrl,
      "--corpus",
      corpus,
      "--no-badcases",
    ],
    { env: { DSH_EVAL_API_KEY: SECRET }, cwd: root },
  );
  assert.equal(run.code, 0, run.stderr);
  const reportPath = path.join(root, ".tmp", "model-report.json");
  assert.equal(await exists(reportPath), true, `stdout=${run.stdout} stderr=${run.stderr}`);
  assert.equal(await exists(path.join(root, "model-report.json")), false);
  const report = await readJsonFile(reportPath);
  assert.equal(report.paidModelCalls, 1);
  const leftovers = (await readdir(path.join(root, ".tmp"))).filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "原子替换不能留下临时文件");
});

test("mutually exclusive or out-of-range options are usage errors", async (t) => {
  const root = await makeWorkspace(t);
  const corpus = await writeCorpus(root, [makeSample("sample-usage")]);
  await writeBadcases(root, []);

  const conflict = await runCli([
    "--dry-run",
    "--no-badcases",
    "--badcases",
    path.join(root, "badcases.json"),
    "--corpus",
    corpus,
  ]);
  assert.equal(conflict.code, 2);
  assert.match(conflict.stderr, /--no-badcases.*--badcases|--badcases.*--no-badcases/u);

  const slowRetry = await runCli([
    "--dry-run",
    "--retry-delay-ms",
    "30000",
    "--corpus",
    corpus,
  ]);
  assert.equal(slowRetry.code, 2);
  assert.match(slowRetry.stderr, /retry-delay-ms/u);
});

test("sanitizeSecret redacts every provided secret", () => {
  const text = sanitizeSecret(
    "first=key-alpha second=key-beta header Authorization: Bearer key-alpha",
    ["key-alpha", "key-beta"],
  );
  assert.doesNotMatch(text, /key-alpha|key-beta/u);
  assert.match(text, /\[redacted\]/u);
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
      badcases,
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
