import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Locator, type Page } from "@playwright/test";

/** List a .tgz's entry paths without invoking tar (Git Bash tar cannot read a
 *  drive-letter path like "E:\..."; it misreads the drive as a remote host). */
export function listTarEntries(bytes: Uint8Array): string[] {
  const entries: string[] = [];
  const text = (region: Uint8Array): string => new TextDecoder("utf-8", { fatal: false }).decode(region).replace(/\0.*$/u, "");
  const sizeOf = (header: Uint8Array): number => Number.parseInt(text(header.subarray(124, 136)).trim() || "0", 8);
  let offset = 0;
  while (offset + 512 <= bytes.byteLength) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = sizeOf(header);
    const typeflag = String.fromCharCode(header[156] ?? 0);
    let pendingName: string | undefined;
    if (typeflag === "x" || typeflag === "g") {
      const body = text(bytes.subarray(offset + 512, offset + 512 + size));
      for (const record of body.split("\n")) {
        const match = /^\d+ (?:path|linkpath)=(.*)$/u.exec(record);
        if (match?.[1] !== undefined) pendingName = match[1];
      }
    } else if (typeflag === "0" || typeflag === "7" || typeflag === "5" || typeflag === "") {
      entries.push(pendingName ?? text(header.subarray(0, 100)));
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/** Recursively test parsed strings; JSON escaping cannot hide a Windows path here. */
export function payloadContains(value: unknown, needles: readonly string[]): boolean {
  if (typeof value === "string") return needles.some((needle) => needle !== "" && value.includes(needle));
  if (Array.isArray(value)) return value.some((item) => payloadContains(item, needles));
  if (value !== null && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((item) => payloadContains(item, needles));
  }
  return false;
}

export function payloadMatches(value: unknown, pattern: RegExp): boolean {
  if (typeof value === "string") return pattern.test(value);
  if (Array.isArray(value)) return value.some((item) => payloadMatches(item, pattern));
  if (value !== null && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((item) => payloadMatches(item, pattern));
  }
  return false;
}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dshVersion = process.env.DSH_TEST_VERSION ?? process.argv[2] ?? "0.2.2-rc.5";
/** Exact WebSocket route carrying every Typert Remote stream. */
const REMOTE_STREAM_MUX_PATH = "/api/remote.mux";
/** ChatFlow may wrap rows in its slot; nested process rows do not belong to the main tail. */
const CHAT_FLOW_ROW_SELECTOR = ":is([data-chat-flow-key], [data-chat-running]):not([data-step-process-content] *)";
const demoFramesDirectory = process.env.OH_STORY_DEMO_FRAMES_DIR;
const gameEvidenceDirectory = process.env.OH_STORY_GAME_E2E_DIR;
const dramaEvidenceDirectory = process.env.OH_STORY_DRAMA_E2E_DIR;
const videoEvidenceDirectory = join(repositoryRoot, ".omx", "ui-review", "video-product-evidence");
const gameProductEvidenceDirectory = join(repositoryRoot, ".omx", "ui-review", "game-product-evidence");
const dramaProductEvidenceDirectory = join(repositoryRoot, ".omx", "ui-review", "drama-product-evidence");
const useRealDeepSeek = process.env.OH_STORY_DEMO_USE_REAL_DEEPSEEK === "1";
const browserChannel = process.env.DSH_SMOKE_BROWSER_CHANNEL ?? (process.platform === "win32" ? "msedge" : "chrome");
/** First-launch surfaces: the no-Session welcome and the creative-project onboarding. */
const FIRST_RUN_GUIDE_SELECTOR = '[aria-label="Oh Story 使用引导"], [aria-label="创作工程引导"]';
const storyProjectName = "让你管账号，你高燃混剪炸全网";
const dramaProjectName = "让你管账号";
const storyFixture = join(repositoryRoot, "scripts", "demo-fixtures", "story", storyProjectName);
const dramaFixture = join(repositoryRoot, "scripts", "demo-fixtures", "drama", dramaProjectName);
const generatedGameId = "smoke-game";
/** A second workspace game: project switching, save/restore and layout run against it. */
const altGameId = "smoke-game-alt";
const altGameTitle = "另一个试玩";
const keyframeMediaFixture = join(repositoryRoot, "scripts", "demo-fixtures", "media", "shot-ep001-001-keyframe.png");
const keyframeV2MediaFixture = join(repositoryRoot, "scripts", "demo-fixtures", "media", "shot-ep001-001-keyframe-v2.png");
const videoMediaFixture = join(repositoryRoot, "scripts", "demo-fixtures", "media", "shot-ep001-002-video.mp4");
const storyPrompt = `请只读检查《${storyProjectName}》当前工程，简要概览正文、大纲、设定与追踪状态，不修改任何文件。`;
const dramaPrompt = `请只读检查短剧《${dramaProjectName}》EP001 的 creator-first 五份创作文档，简要概览剧本、视觉设定、分镜、图片提示词与视频提示词，不修改任何文件。`;
const gamePrompt = "请打开 Game Studio，检查当前可试玩版本与设计产物；保留左侧试玩、右侧对话的工作方式。";
const storyReply = `已读取《${storyProjectName}》工程。正文、大纲、设定与追踪文件已就绪。`;
const dramaReply = `已读取《${dramaProjectName}》EP001。creator-first 五份 Markdown 创作文档已就绪，未发现并行 JSON/JSONL 创作真相。`;
const gameReply = "Game Studio 已就绪。左侧可以直接试玩、检查设计并切换游戏项目；右侧继续使用原生对话。";
const videoPrompt = "请打开 Video Studio，确认 smoke-recap 的原片、剪后片与最终成片，并检查运行清单与解说环境。";
const videoReply = "Video Studio 已就绪。左侧可以切换原片、剪后片与最终成片，查看运行清单与环境检查；右侧继续使用原生对话。";
const dramaCreatorFiles = ["剧本.md", "视觉设定.md", "分镜.md", "图片提示词.md", "视频提示词.md"] as const;
const agentMutationPrompt = "AGENT_WRITE_SMOKE：请使用 write 工具创建指定测试文件。";
const agentMutationPath = "设定/角色/_agent-write-smoke.md";
const agentMutationContent = "# Agent 写入验证\n\n这段正文由真实 DSH Agent 工具调用流式写入。\n\n- 文件树自动定位\n- 编辑器同步更新\n";
const agentMutationReply = "测试文件已通过 write 工具创建。";
const plainProjectName = "plain-workspace";
const plainPrompt = "PLAIN_WORKSPACE_SMOKE：确认这是一个没有创作项目的普通 DSH workspace。";
const plainReply = "这是一个普通 workspace，没有创作项目。";
const plainWritePrompt = "PLAIN_WRITE_SMOKE：请使用 write 工具在这个 workspace 中创建小说正文文件。";
const plainWritePath = "正文/第001章_通用会话.md";
const plainWriteContent = "# 通用会话中的第一章\n\n创作文件出现后，工作台才接管这次对话的布局。\n";
const plainWriteReply = "正文文件已创建。";
const bookProjectName = "齐天道君";
const bookChapterPath = `${bookProjectName}/正文/第001章_开篇.md`;
const gameUpdatePrompt = "GAME_BUILD_UPDATE_SMOKE：请使用 write 工具写入游戏构建版本标记。";
const gameUpdatePath = `game-adaptations/${generatedGameId}/build/app/version.txt`;
const gameUpdateContent = "game-build-update-smoke\n";
const gameUpdateReply = "游戏构建版本标记已更新。";
const videoUpdatePrompt = "VIDEO_BUILD_UPDATE_SMOKE：请保持当前视频并等待本地构建完成。";
const videoUpdatePath = "video-recaps/smoke-recap/work/assembly_manifest.json";
const videoUpdateReply = Array.from({ length: 80 }, (_, index) => `本地视频构建检查 ${String(index + 1)} / 80。`).join("\n");
const todoLayoutPrompt = "TODO_LAYOUT_SMOKE：写入十一条已完成任务。";
const todoLayoutItems = Array.from({ length: 11 }, (_, index) => ({ content: `布局任务 ${String(index + 1)}`, status: "completed" }));
const longReplyPrompt = "LONG_REPLY_SMOKE：请返回一篇很长的答复。";
const longReplyTail = "LONG_REPLY_TAIL_MARKER";
const longReplyContent = [
  "## 下一步最值得做的",
  "",
  ...Array.from({ length: 36 }, (_, index) => `${String(index + 1)}. 长答复行 ${String(index + 1)}：这一行用来把 Chat 尾部推到 Composer 座位下面，验证工作台的留白是否真的把最后一行让了出来。`),
  "",
  longReplyTail
].join("\n");
const existingPlaytestNotes = "# 试玩笔记\n\n第一次结算后，按钮反馈太弱。\n";
// 拆书面板冒烟语料:文档形状照搬 packages/dsh-plugin/tests/analysis.test.ts 已验证的
// CHARACTERS/PLOT/WORLD——规则解析器对文档结构敏感,自造语料容易踩「宁可漏报」边界;
// 只换书名,内容保持原样,所以解析产出确定(实体 5/关系 2/时间线 2/伏笔 3/场景 1)。
const analysisBookName = "冒烟拆书";
const analysisFixtureDocs: readonly { readonly path: string; readonly content: string }[] = [
  {
    path: `拆文库/${analysisBookName}/角色档案与关系.md`,
    content: [
      "# 角色档案与关系",
      "",
      "## 角色档案",
      "",
      "## 萧炎",
      "",
      "别名：炎帝、萧三少",
      "",
      "- **药尘**：师父，灵魂体",
      "",
      "## 关系",
      "",
      "- 萧炎 — 药尘（师徒）",
      "- 萧炎 与 纳兰嫣然 是 退婚对手"
    ].join("\n")
  },
  {
    path: `拆文库/${analysisBookName}/剧情与伏笔.md`,
    content: [
      "# 剧情与伏笔",
      "",
      "## 时间线",
      "",
      "- 萧炎三岁练气（时间：幼年）",
      "- 纳兰嫣然上门退婚",
      "",
      "## 伏笔地图",
      "",
      "- 戒指里的老爷爷（埋设）",
      "- 退婚之耻已回收",
      "",
      "### 神秘戒指",
      "",
      "## 第一幕·乌坦城",
      "",
      "正文段落。"
    ].join("\n")
  },
  {
    path: `拆文库/${analysisBookName}/世界观.md`,
    content: "# 世界观\n\n## 势力\n\n## 云岚宗\n\n- **纳兰嫣然**：少宗主\n\n## 地理\n\n### 加玛圣城"
  }
];
const roleReference = "story-setup/references/agent-references/flow-drafting.md";
const roleReferenceExcerpt = "日更批次控制（串行逐章，单轮最多 3 章）";
const roleSmokePrompt = "ROLE_RUNTIME_SMOKE：必须调用 oh_story_role 的 narrative-writer，并返回子角色结果。";
const roleChildPrompt = `ROLE_CHILD_SMOKE：必须先调用 oh_story_bundled_reference 读取 ${roleReference}，确认内容包含“${roleReferenceExcerpt}”，再回复指定验证文本。`;
const roleChildReply = "ROLE_CHILD_RESULT：narrative-writer 子 Agent 已读取打包参考并完成。";
const roleParentReply = "ROLE_PARENT_RESULT：已收到 narrative-writer 子 Agent 结果。";
const productionIntentSmokePrompt = "PRODUCTION_INTENT_SMOKE：必须调用 oh_story_production，聚焦 EP001 的 SHOT-EP001-008 生产目标。";
const productionIntentReply = "PRODUCTION_INTENT_RESULT：生产目标聚焦意图已发送。";
const productionIntentArgs = { action: "focus_target", episode: "剧集/EP001", targetId: "SHOT-EP001-008", section: "shots" } as const;
const comfyuiSmokePrompt = "COMFYUI_SMOKE：必须调用 oh_story_comfyui 生成一张短剧封面，并返回工具结果。";
const comfyuiSmokeReply = "COMFYUI_RESULT：本地 ComfyUI 已生成短剧封面。";
const comfyuiSmokeOutputDir = "制作成果/SMOKE-COMFYUI";
const comfyuiSmokeArgs = {
  prompt: "复古港风短剧封面，都市夜景霓虹灯",
  output_dir: comfyuiSmokeOutputDir,
  width: 512,
  height: 512,
  steps: 4
} as const;
const comfyuiWorkflowFixture = join(repositoryRoot, "packages", "dsh-plugin", "tests", "fixtures", "comfyui-txt2img.json");
/** Minimal mock ComfyUI: POST /prompt, GET /history/<id>, GET /view, GET /system_stats. */
const comfyuiMockPng = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415478da6360000000020001e221bc330000000049454e44ae426082", "hex");

interface MockComfyUI {
  readonly baseURL: string;
  readonly server: HttpServer;
}

async function startMockComfyUI(): Promise<MockComfyUI> {
  const server = createHttpServer((request, response) => {
    // The mock answers fixed documents; request bodies are drained, never parsed.
    request.resume();
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const json = (status: number, document: unknown): void => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(document));
      };
      if (request.method === "POST" && url.pathname === "/prompt") {
        json(200, { prompt_id: "smoke-pid-1" });
        return;
      }
      if (request.method === "GET" && url.pathname.startsWith("/history/")) {
        json(200, {
          "smoke-pid-1": {
            status: { status_str: "success", completed: true },
            outputs: { "9": { images: [{ filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }] } }
          }
        });
        return;
      }
      if (request.method === "GET" && url.pathname === "/view") {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(comfyuiMockPng);
        return;
      }
      if (request.method === "GET" && url.pathname === "/system_stats") {
        json(200, { system: { comfyui_version: "smoke-mock" } });
        return;
      }
      json(404, {});
    });
  });
  await new Promise<void>((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Could not start the mock ComfyUI server.");
  return { baseURL: `http://127.0.0.1:${String(address.port)}`, server };
}

async function captureDemoFrame(page: Page, workbench: "story" | "drama" | "game" | "video", index: number): Promise<void> {
  if (demoFramesDirectory === undefined) return;
  await mkdir(demoFramesDirectory, { recursive: true });
  await page.waitForTimeout(180);
  await page.screenshot({
    path: join(demoFramesDirectory, `${workbench}-${String(index).padStart(2, "0")}.png`),
    animations: "disabled"
  });
}

async function captureGameEvidence(page: Page, name: string): Promise<void> {
  if (gameEvidenceDirectory === undefined) return;
  await mkdir(gameEvidenceDirectory, { recursive: true });
  const collapse = page.getByRole("button", { name: /^(?:Collapse sidebar|收起侧边栏)$/u }).first();
  if (await collapse.isVisible()) {
    await collapse.click();
    await page.getByRole("button", { name: /^(?:Open sidebar|打开侧边栏)$/u }).first().waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(250);
  }
  await page.screenshot({ path: join(gameEvidenceDirectory, `${name}.png`), animations: "disabled" });
}

async function captureDramaEvidence(page: Page, name: string): Promise<void> {
  if (dramaEvidenceDirectory === undefined) return;
  await mkdir(dramaEvidenceDirectory, { recursive: true });
  await page.waitForTimeout(180);
  await page.screenshot({ path: join(dramaEvidenceDirectory, `${name}.png`), animations: "disabled" });
}

async function prepareDemoSurface(page: Page): Promise<void> {
  if (demoFramesDirectory === undefined) return;
  const collapse = page.getByRole("button", { name: /^(?:Collapse sidebar|收起侧边栏)$/u }).first();
  const opened = page.getByRole("button", { name: /^(?:Open sidebar|打开侧边栏)$/u }).first();
  // Every workbench prepares the same surface, so later captures find it collapsed already.
  if (await opened.isVisible()) return;
  await collapse.waitFor({ state: "visible", timeout: 10_000 });
  await collapse.click();
  await opened.waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(350);
}

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
  const result = spawnSync(command, args, { cwd: repositoryRoot, env, encoding: "utf8", stdio: "pipe" });
  if (result.status !== 0) throw new Error(`Command failed: ${command} ${args.join(" ")}\n${result.error?.message ?? ""}\n${result.stdout ?? ""}\n${result.stderr ?? ""}`);
}

function runPnpm(args: readonly string[]): void {
  if (process.platform === "win32") {
    run(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", "pnpm", ...args]);
    return;
  }
  run("pnpm", args);
}

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((accept, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", accept); });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Could not reserve a DSH test port.");
  await new Promise<void>((accept, reject) => server.close((error) => error ? reject(error) : accept()));
  return address.port;
}

interface MockDeepSeek {
  readonly baseURL: string;
  readonly requests: string[];
  readonly server: HttpServer;
}

type MessagesEvent = { readonly type: string } & Readonly<Record<string, unknown>>;

interface WireMessage {
  readonly role?: string;
  readonly content?: unknown;
}

/**
 * DSH 0.1.7's DeepSeek provider speaks the Anthropic-compatible Messages API
 * (`<base>/v1/messages`), so the fixture streams Messages events rather than
 * chat-completion chunks. Every response is one block: text or a single tool call.
 */
function messagesStream(block: MessagesEvent, deltas: readonly MessagesEvent[], stopReason: "end_turn" | "tool_use"): MessagesEvent[] {
  return [
    { type: "message_start", message: { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: "deepseek-fixture", content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: block },
    ...deltas.map((delta) => ({ type: "content_block_delta", index: 0, delta })),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 20 } },
    { type: "message_stop" }
  ];
}

function messagesText(chunks: readonly string[]): MessagesEvent[] {
  return messagesStream({ type: "text", text: "" }, chunks.map((text) => ({ type: "text_delta", text })), "end_turn");
}

/** Arguments arrive as small JSON deltas so the workbench sees a call before it can run. */
function messagesToolCall(id: string, name: string, args: unknown): MessagesEvent[] {
  const argumentsJson = JSON.stringify(args);
  const chunks = argumentsJson.match(/.{1,14}/gu) ?? [argumentsJson];
  return messagesStream({ type: "tool_use", id, name, input: {} }, chunks.map((json) => ({ type: "input_json_delta", partial_json: json })), "tool_use");
}

function wireBlocks(message: WireMessage): readonly { readonly type?: string }[] {
  return Array.isArray(message.content) ? message.content as readonly { readonly type?: string }[] : [];
}

/** Messages carries tool results as user messages; a prompt is a user message without one. */
function isToolResult(message: WireMessage): boolean {
  return message.role === "user" && wireBlocks(message).some((block) => block.type === "tool_result");
}

async function startMockDeepSeek(): Promise<MockDeepSeek> {
  const requests: string[] = [];
  const server = createHttpServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
    request.on("end", async () => {
      if (request.method !== "POST" || !request.url?.endsWith("/v1/messages")) {
        response.writeHead(404).end("not found");
        return;
      }
      let payload: unknown;
      try { payload = JSON.parse(body) as unknown; }
      catch {
        response.writeHead(400, { "content-type": "application/json" }).end('{"error":"invalid json"}');
        return;
      }
      const serialized = JSON.stringify(payload);
      const messages = (payload as { readonly messages?: readonly WireMessage[] }).messages ?? [];
      const lastUserIndex = messages.findLastIndex((message) => message.role === "user" && !isToolResult(message));
      const currentTurn = JSON.stringify(messages.slice(Math.max(lastUserIndex, 0)));
      const gameUpdateTurn = currentTurn.includes(gameUpdatePrompt);
      const videoUpdateTurn = currentTurn.includes(videoUpdatePrompt);
      const plainWriteTurn = currentTurn.includes(plainWritePrompt);
      const mutationTurn = currentTurn.includes(agentMutationPrompt) || gameUpdateTurn || plainWriteTurn;
      const todoLayoutTurn = currentTurn.includes(todoLayoutPrompt);
      const longReplyTurn = currentTurn.includes(longReplyPrompt);
      // Both drama stages that the workbench dispatches stream slowly, so their task cards
      // stay in flight long enough to assert the running-turn controls. Assembly moved to
      // /short-drama-edit in Drama 0.7; leaving it out made that turn settle instantly.
      const productionTurn = currentTurn.includes("/short-drama-produce") || currentTurn.includes("/short-drama-edit");
      const roleParentTurn = currentTurn.includes(roleSmokePrompt);
      const productionIntentTurn = currentTurn.includes(productionIntentSmokePrompt);
      const comfyuiTurn = currentTurn.includes(comfyuiSmokePrompt);
      const roleChildTurn = serialized.includes(roleChildPrompt) && !serialized.includes(roleSmokePrompt);
      const hasToolResult = messages.slice(lastUserIndex + 1).some(isToolResult);
      let events: MessagesEvent[];
      if (roleChildTurn && !hasToolResult) {
        requests.push("role-child-reference-start");
        events = messagesToolCall("call_oh_story_reference_smoke", "oh_story_bundled_reference", { reference: roleReference });
      } else if (roleChildTurn) {
        // The child's own prompt quotes the excerpt, so only a successful tool result proves the read.
        const toolResults = JSON.stringify(messages.filter(isToolResult));
        if (!toolResults.includes(roleReferenceExcerpt) || /"is_error":true/u.test(toolResults)) {
          requests.push("role-child-reference-missing-result");
          response.writeHead(422, { "content-type": "application/json" }).end('{"error":"bundled reference result was not returned to the child"}');
          return;
        }
        requests.push("role-child-reference-resume");
        events = messagesText([roleChildReply]);
      } else if ((mutationTurn || todoLayoutTurn || roleParentTurn || productionIntentTurn || comfyuiTurn) && !hasToolResult) {
        const tool = roleParentTurn
          ? { id: "call_oh_story_role_smoke", name: "oh_story_role", args: { role: "narrative-writer", prompt: roleChildPrompt } }
          : productionIntentTurn
            ? { id: "call_oh_story_production_smoke", name: "oh_story_production", args: productionIntentArgs }
            : comfyuiTurn
              ? { id: "call_oh_story_comfyui_smoke", name: "oh_story_comfyui", args: comfyuiSmokeArgs }
          : todoLayoutTurn
            ? { id: "call_todo_layout", name: "todo_write", args: { todos: todoLayoutItems } }
            : gameUpdateTurn
              ? { id: "call_game_build_update_smoke", name: "write", args: { file_path: gameUpdatePath, content: gameUpdateContent } }
            : plainWriteTurn
              ? { id: "call_plain_write_smoke", name: "write", args: { file_path: plainWritePath, content: plainWriteContent } }
              : { id: "call_oh_story_write_smoke", name: "write", args: { file_path: agentMutationPath, content: agentMutationContent } };
        requests.push(roleParentTurn ? "role-parent-start" : productionIntentTurn ? "production-intent" : comfyuiTurn ? "comfyui-start" : todoLayoutTurn ? "todo" : gameUpdateTurn ? "game-write" : plainWriteTurn ? "plain-write" : "write");
        events = messagesToolCall(tool.id, tool.name, tool.args);
      } else {
        if (roleParentTurn && !serialized.includes(roleChildReply)) {
          requests.push("role-parent-resume-missing-result");
          response.writeHead(422, { "content-type": "application/json" }).end('{"error":"role child result was not returned to the parent"}');
          return;
        }
        if (comfyuiTurn && !hasToolResult) {
          requests.push("comfyui-resume-missing-result");
          response.writeHead(422, { "content-type": "application/json" }).end('{"error":"comfyui tool result was not returned to the turn"}');
          return;
        }
        requests.push(roleParentTurn ? "role-parent-resume" : comfyuiTurn ? "comfyui-resume" : productionTurn ? "production" : "other");
        const content = longReplyTurn
          ? longReplyContent
          : roleParentTurn
          ? roleParentReply
          : comfyuiTurn
            ? comfyuiSmokeReply
          : productionIntentTurn
            ? productionIntentReply
          : videoUpdateTurn
            ? videoUpdateReply
          : mutationTurn
            ? gameUpdateTurn ? gameUpdateReply : plainWriteTurn ? plainWriteReply : agentMutationReply
            : currentTurn.includes(plainPrompt)
              ? plainReply
            : serialized.includes("Video Studio")
              ? videoReply
            : serialized.includes("Game Studio")
              ? gameReply
              : serialized.includes(storyProjectName) ? storyReply : dramaReply;
        // A long answer arrives as many deltas, so the tail settles after the
        // reader is already parked at the bottom.
        events = messagesText(content.match(/[\s\S]{1,64}/gu) ?? [content]);
      }
      response.writeHead(200, {
        "cache-control": "no-cache",
        "content-type": "text/event-stream",
        connection: "keep-alive"
      });
      response.flushHeaders();
      response.socket?.setNoDelay(true);
      // Hold the production turn open once (not per chunk) so the smoke's queue
      // choreography can observe a later shot's prompt sitting in the DSH queue.
      if (productionTurn) await new Promise((accept) => setTimeout(accept, 2_500));
      for (const event of events) {
        response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        if (productionTurn || videoUpdateTurn || todoLayoutTurn || (mutationTurn && !hasToolResult)) {
          await new Promise((accept) => setTimeout(accept, productionTurn ? 750 : videoUpdateTurn ? 300 : todoLayoutTurn ? 500 : 180));
        }
      }
      response.end();
    });
  });
  await new Promise<void>((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Could not start the local DeepSeek fixture.");
  return { baseURL: `http://127.0.0.1:${String(address.port)}`, requests, server };
}

async function closeServer(server: HttpServer): Promise<void> {
  await new Promise<void>((accept, reject) => server.close((error) => error ? reject(error) : accept()));
}

let dshAuthCookie: string | undefined;

/**
 * DSH 0.1.2 gates Web and `/api` behind a session cookie. Exchange the one-time
 * token the CLI prints at startup for that cookie, and hand the same URL to
 * Chrome so the browser authorizes itself the way a user would.
 */
async function authorizeDsh(origin: string, logs: readonly string[]): Promise<string> {
  const pattern = new RegExp(`${origin.replaceAll(".", "\\.")}/\\?token=[A-Za-z0-9_.-]+`, "u");
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const tokenUrl = pattern.exec(logs.join(""))?.[0];
    if (tokenUrl !== undefined) {
      try {
        const response = await fetch(tokenUrl, { redirect: "manual" });
        const cookie = response.headers.getSetCookie().map((entry) => entry.split(";", 1)[0]).join("; ");
        if (cookie !== "") {
          dshAuthCookie = cookie;
          return tokenUrl;
        }
      } catch { /* retry */ }
    }
    await new Promise((accept) => setTimeout(accept, 150));
  }
  throw new Error("Timed out waiting for official DSH Web.");
}

/**
 * DSH 0.1.7 creates its first-use workspace under the account's Documents folder, outside
 * DSH_HOME. Point it into the temporary root so a run never writes to the real home.
 */
async function isolateFirstUseWorkspace(dshHome: string, documents: string): Promise<void> {
  await mkdir(documents, { recursive: true });
  const patchPath = join(dshHome, "profiles", "web", "cordis.patch.yml");
  // The Host persists onboarding acknowledgements (for example ui-settings-general's
  // welcomeNoticeVersion) in this same patch layer, so preserve existing rows and
  // append the workspace redirect instead of replacing the file.
  const existing = await readFile(patchPath, "utf8").catch(() => "");
  const entry = `- id: workspace-controller\n  config:\n    documentsDirectory: ${JSON.stringify(documents)}\n`;
  const contentLines = existing
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const emptyDocument = contentLines.length === 0 || (contentLines.length === 1 && contentLines[0] === "[]");
  const firstContentLine = contentLines[0] ?? "";
  const flowStyle = contentLines.length === 1 && !emptyDocument
    && (firstContentLine.startsWith("[") || firstContentLine.startsWith("{"));
  const strayEmpty = contentLines.length > 1 && contentLines.includes("[]");
  if (flowStyle || strayEmpty) {
    throw new Error(`Unsupported profile patch shape in ${patchPath}; expected an empty or block-style YAML sequence.`);
  }
  const emptyArrayLine = /^\s*\[\]\s*$/mu;
  await writeFile(
    patchPath,
    emptyDocument && emptyArrayLine.test(existing)
      ? existing.replace(emptyArrayLine, () => entry)
      : existing.trim() === "" ? entry : `${existing.trimEnd()}\n${entry}`,
  );
}

/**
 * Accept the Host's product preview notice before the browser opens. The Host
 * stores the acknowledgement in the same settings layer the first-run dialog
 * writes to; doing it here keeps the plugin surface test from depending on that
 * host-chrome round trip. Returns why no write happened when older Hosts have no
 * notice or the profile does not serve its namespace.
 */
async function acknowledgeHostPreviewNotice(origin: string, installation: string): Promise<string> {
  const source = await readFile(
    join(installation, "node_modules", "@deepseek-ai", "dsh-client-ui-settings-models", "lib", "client.js"),
    "utf8"
  ).catch(() => "");
  const version = /const WELCOME_NOTICE_VERSION = "([^"]+)"/u.exec(source)?.[1];
  if (version === undefined) return "no-notice";
  const write = async (): Promise<string | undefined> => {
    const view = await rpc<{
      readonly namespaces: readonly { readonly ns: string; readonly revision: number }[];
    }>(origin, "settings/describe", {});
    const welcome = view.namespaces.find((namespace) => namespace.ns === "ui-settings-general");
    if (welcome === undefined) return "unserved";
    await rpc(origin, "settings/mutate", {
      ns: "ui-settings-general",
      ops: [{ op: "set", path: ["welcomeNoticeVersion"], value: version }],
      expectedRevision: welcome.revision
    });
    return undefined;
  };
  try {
    const skipped = await write();
    if (skipped !== undefined) return skipped;
    return "acknowledged";
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const skipped = await write();
    return skipped ?? "acknowledged-after-retry";
  }
}

/** Every request to DSH carries the session cookie obtained by {@link authorizeDsh}. */
async function dshFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, headers: { ...init.headers as Record<string, string>, cookie: dshAuthCookie ?? "" } });
}

interface HistoryEvent { readonly seq: number; readonly type: string; readonly data: unknown }

/**
 * DSH 0.1.2 addresses Remotes as `<namespace>/<method>` and carries the call in
 * a single `args` field, so the wire method must equal the endpoint path.
 */
async function rpc<T>(origin: string, endpoint: string, args: object): Promise<T> {
  const rpcId = `oh-story-smoke-${crypto.randomUUID()}`;
  const deadline = Date.now() + 15_000;
  while (true) {
    const response = await dshFetch(`${origin}/api/${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId, method: endpoint, payload: { args } })
    });
    const body = await response.text();
    if (response.status === 404 && body.trim() === "not found" && Date.now() < deadline) {
      await new Promise((accept) => setTimeout(accept, 100));
      continue;
    }
    let envelope: {
      readonly rpcId: string;
      readonly result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
    };
    try { envelope = JSON.parse(body) as typeof envelope; }
    catch { throw new Error(`DSH ${endpoint} returned HTTP ${String(response.status)} with a non-JSON body: ${body.slice(0, 200)}`); }
    if (!response.ok || envelope.rpcId !== rpcId || !envelope.result.ok) {
      throw new Error(`DSH ${endpoint} failed: ${JSON.stringify(envelope)}`);
    }
    return envelope.result.value;
  }
}

/**
 * DSH 0.2.3-alpha.4 moved the Host model catalog from `session/modelCatalog` to the
 * settings-controller `models/catalog` Remote. Supported hosts are the 0.2.2 line and
 * 0.2.3-alpha.3+, so only 0.2.2* and 0.2.3-alpha.3 still expose the session endpoint. The
 * version picks the endpoint because `rpc` waits out 404s while the Host starts.
 */
async function modelCatalog(origin: string, version: string): Promise<ModelCatalogGroups> {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/u.test(version)) {
    throw new Error(`DSH test version must be an exact version to choose the model catalog endpoint, got ${JSON.stringify(version)}.`);
  }
  const legacy = version.startsWith("0.2.2") || version === "0.2.3-alpha.3";
  return rpc<ModelCatalogGroups>(origin, legacy ? "session/modelCatalog" : "models/catalog", {});
}

/** One provider group of the Host model catalog. */
interface ModelCatalogGroups {
  readonly groups: readonly { readonly id: string; readonly models: readonly { readonly id: string }[] }[];
}

interface HistoryRecord { readonly type: string; readonly event: HistoryEvent }

/**
 * `session.history` is gone: the durable log now arrives as the opening
 * snapshot of the `session/follow` stream, multiplexed over one WebSocket.
 */
async function sessionEvents(origin: string, sessionId: string): Promise<readonly HistoryEvent[]> {
  const address = `${origin.replace(/^http/u, "ws")}${REMOTE_STREAM_MUX_PATH}`;
  // Node's WebSocket takes request headers through an option its DOM types omit.
  const socket = new WebSocket(address, { headers: { cookie: dshAuthCookie ?? "" } } as unknown as string[]);
  let stalled: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<readonly HistoryEvent[]>((accept, reject) => {
      const streamId = crypto.randomUUID();
      stalled = setTimeout(() => { reject(new Error("DSH session/follow produced no opening snapshot.")); }, 30_000);
      socket.addEventListener("error", () => { reject(new Error("DSH session/follow stream failed to open.")); });
      socket.addEventListener("close", () => { reject(new Error("DSH closed session/follow before the opening snapshot.")); });
      socket.addEventListener("open", () => {
        socket.send(JSON.stringify({
          type: "open",
          streamId,
          endpoint: "session/follow",
          payload: { args: { request: { address: { kind: "session", sessionId }, maxMessages: 1_000 } } }
        }));
      });
      socket.addEventListener("message", (message: MessageEvent) => {
        const frame = JSON.parse(String(message.data)) as {
          readonly type: string;
          readonly streamId: string;
          readonly value?: { readonly type: string; readonly records?: readonly HistoryRecord[] };
          readonly error?: { readonly message: string };
        };
        if (frame.streamId !== streamId) return;
        if (frame.type === "error") { reject(new Error(`DSH session/follow failed: ${frame.error?.message ?? "unknown"}`)); return; }
        if (frame.type !== "item" || frame.value?.type !== "snapshot") return;
        accept((frame.value.records ?? []).filter((record) => record.type === "event").map((record) => record.event));
      });
    });
  } finally { clearTimeout(stalled); socket.close(); }
}

async function waitForCompletedTurn(origin: string, sessionId: string, afterSeq = -1): Promise<readonly HistoryEvent[]> {
  const timeout = useRealDeepSeek ? 600_000 : 30_000;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const events = (await sessionEvents(origin, sessionId)).filter((event) => event.seq > afterSeq);
    const end = [...events].reverse().find((event) => event.type === "turn/end");
    if (end !== undefined) {
      const reason = (end.data as { readonly reason?: { readonly kind?: string } }).reason?.kind;
      if (reason !== "completed") {
        throw new Error(`DSH Agent turn ended with ${String(reason)}: ${JSON.stringify({ end: end.data, tail: events.slice(-12).map((event) => ({ seq: event.seq, type: event.type, data: event.data })) })}`);
      }
      if (!events.some((event) => event.type === "assistant/message")) throw new Error("DSH Agent turn has no assistant result.");
      return events;
    }
    await new Promise((accept) => setTimeout(accept, 100));
  }
  throw new Error(`DSH Agent turn did not complete within ${String(timeout / 1_000)} seconds.`);
}

async function prepareSession(origin: string, sessionId: string, prompt: string, title: string): Promise<void> {
  const models = await modelCatalog(origin, dshVersion);
  const deepseek = models.groups.find((group) => group.id === "deepseek-official");
  // DSH 0.1.7 renamed deepseek-v4-flash to deepseek-flash. Fail on a missing id instead of falling
  // back to whatever the catalog lists first, so a catalog change cannot swap the tested model.
  const model = deepseek?.models.find((candidate) => candidate.id === "deepseek-flash")?.id;
  if (deepseek === undefined || model === undefined) {
    throw new Error(`DSH did not expose deepseek-official/deepseek-flash: ${JSON.stringify(models.groups.map((group) => ({ id: group.id, models: group.models.map((candidate) => candidate.id) })))}`);
  }
  await rpc(origin, "session/selectModel", { request: { sessionId, provider: deepseek.id, model } });
  await rpc(origin, "session/prompt", {
    request: {
      requestId: crypto.randomUUID(),
      sessionId,
      mode: "queue",
      content: [{ type: "text", text: prompt }]
    }
  });
  await waitForCompletedTurn(origin, sessionId);
  await rpc(origin, "session/rename", { request: { sessionId, title } });
}

/** Send one request with headers verbatim; fetch silently drops a forged Host. */
async function rawStatus(target: string, headers: Readonly<Record<string, string>>): Promise<number> {
  const url = new URL(target);
  return new Promise<number>((accept, reject) => {
    const call = httpRequest({
      host: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method: "GET",
      headers: { host: url.host, ...headers }
    }, (response) => {
      response.resume();
      response.once("end", () => { accept(response.statusCode ?? 0); });
    });
    call.once("error", reject);
    call.end();
  });
}

async function ensureOpen(summary: ReturnType<Page["locator"]>): Promise<void> {
  const details = summary.locator("..");
  const open = await details.evaluate((element) => (element as HTMLDetailsElement).open);
  if (!open) await summary.click();
}

async function openGroup(page: Page, label: string): Promise<void> {
  const summary = page.locator(".oh-story-file-group > summary").filter({ hasText: new RegExp(`^${label}\\d+$`, "u") }).first();
  await summary.waitFor({ state: "visible", timeout: 10_000 });
  await ensureOpen(summary);
}

async function openFolder(page: Page, label: string): Promise<void> {
  const summary = page.locator(".oh-story-file-folder > summary").filter({ hasText: new RegExp(`^${label}\\d+$`, "u") }).first();
  await summary.waitFor({ state: "visible", timeout: 10_000 });
  await ensureOpen(summary);
}

/** DSH 0.1.2 folds a completed Turn's tool calls behind a turn-process disclosure. */
async function expandTurnProcesses(page: Page): Promise<void> {
  // DSH 0.1.7 also folds a Turn's tool rows into step-process groups whose header sits in a
  // wrapper that is hidden while the group is not grouped.
  const collapsed = page.locator([
    'button[data-turn-process][aria-expanded="false"]',
    '[data-step-process] > div:not([hidden]) > button[aria-controls][aria-expanded="false"]'
  ].join(", "));
  // Each click re-renders the flow, so re-resolve the first collapsed toggle every round.
  for (let round = 0; round < 32 && await collapsed.count() > 0; round += 1) {
    await collapsed.first().click();
  }
}

async function selectFile(page: Page, path: string): Promise<void> {
  const button = page.locator(`button[data-file-path=${JSON.stringify(path)}]`);
  await button.waitFor({ state: "visible", timeout: 10_000 });
  await button.click();
}

async function selectSession(page: Page, workspaceTitle: string, sessionTitle: string): Promise<void> {
  const open = page.getByRole("button", { name: /^(?:Open sidebar|打开侧边栏)$/u }).first();
  if (await open.isVisible()) await open.click();
  const workspaceRow = page.getByRole("treeitem").filter({ hasText: workspaceTitle }).first();
  await workspaceRow.waitFor({ state: "visible", timeout: 10_000 });
  if (await workspaceRow.getAttribute("aria-expanded") !== "true") await workspaceRow.click();
  const sessionRow = page.getByRole("treeitem").filter({ hasText: sessionTitle }).first();
  await sessionRow.waitFor({ state: "visible", timeout: 10_000 });
  await sessionRow.click();
  // The compact sidebar can close after navigation. Verify the destination in
  // the conversation header instead of requiring its sidebar row to stay visible.
  // DSH 0.1.7 renders the current Session as plain text there, no longer as a button.
  await page.getByRole("navigation", { name: /^(?:Session hierarchy|会话层级)$/u })
    .getByText(sessionTitle, { exact: true })
    .waitFor({ state: "visible", timeout: 10_000 });
}

async function assertChatAnchorContract(
  page: Page,
  chat: Locator,
  scroller: Locator,
  composer: Locator,
  expectedLayout: "wide" | "medium" | "compact"
): Promise<void> {
  await page.waitForFunction((layout) => (
    document.querySelector("[data-conversation-scroll]")?.getAttribute("data-oh-story-layout") === layout
  ), expectedLayout);
  const anchor = chat.locator(`${CHAT_FLOW_ROW_SELECTOR}:visible`).last();
  let measurement: {
    readonly anchorBox: Awaited<ReturnType<Locator["boundingBox"]>>;
    readonly composerBox: Awaited<ReturnType<Locator["boundingBox"]>>;
    readonly chatBox: Awaited<ReturnType<Locator["boundingBox"]>>;
    readonly scrollPaddingBottom: number;
  } | undefined;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await anchor.evaluate(async (element) => {
      element.scrollIntoView({ block: "end" });
      await new Promise<void>((accept) => { requestAnimationFrame(() => { requestAnimationFrame(() => { accept(); }); }); });
    });
    const [anchorBox, composerBox, chatBox, scrollPaddingBottom] = await Promise.all([
      anchor.boundingBox(), composer.boundingBox(), chat.boundingBox(),
      scroller.evaluate((element) => Number.parseFloat(getComputedStyle(element).scrollPaddingBottom))
    ]);
    measurement = { anchorBox, composerBox, chatBox, scrollPaddingBottom };
    if (anchorBox !== null && composerBox !== null && chatBox !== null
      && anchorBox.y + anchorBox.height <= composerBox.y - 15
      && scrollPaddingBottom >= composerBox.height + 15
      && composerBox.x >= chatBox.x - 1
      && composerBox.x + composerBox.width <= chatBox.x + chatBox.width + 1) return;
  }
  throw new Error(`Chat anchor contract failed in ${expectedLayout} layout: ${JSON.stringify(measurement)}`);
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGINT");
  await Promise.race([
    new Promise<void>((accept) => child.once("exit", () => accept())),
    new Promise<void>((accept) => setTimeout(accept, 3_000))
  ]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

/** tmpdir() may return an 8.3 name; resolve it to the one canonical form the Host sees. */
function canonicalTempDirectory(): string {
  try {
    return realpathSync.native(tmpdir());
  } catch (error) {
    process.stderr.write(
      `[smoke] warning: could not resolve ${tmpdir()} to its long path (${error instanceof Error ? error.message : String(error)}); the Host may fail to save settings.\n`
    );
    return tmpdir();
  }
}

async function main(): Promise<void> {
  // Windows hands out the 8.3 form (C:\Users\ADMINI~1\...) from tmpdir(). Installing
  // the Host under it makes the profile resolve the same Host modules through both
  // the short and long paths, which duplicates module state: a settings write then
  // reports "profile reload requires the root Include entry". Resolve the name
  // before creating the root so every Host path has one canonical form.
  const temporaryRoot = await mkdtemp(join(canonicalTempDirectory(), "oh-story-native-dsh-smoke-"));
  const packDirectory = join(temporaryRoot, "pack");
  const installation = join(temporaryRoot, "dsh");
  const dshHome = join(temporaryRoot, "home");
  const projectsRoot = join(temporaryRoot, "projects");
  const storyRoot = join(projectsRoot, storyProjectName);
  const dramaRoot = join(projectsRoot, dramaProjectName);
  const plainRoot = join(projectsRoot, plainProjectName);
  const origin = `http://127.0.0.1:${String(await freePort())}`;
  const logs: string[] = [];
  let child: ChildProcess | undefined;
  let mockDeepSeek: MockDeepSeek | undefined;
  let mockComfyUI: MockComfyUI | undefined;
  let firstRunBrowser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    // ComfyUI workflow fixture: copied beside the projects so the DSH host env
    // can point COMFYUI_WORKFLOW at a real file without touching the repo.
    const comfyuiWorkflowPath = join(temporaryRoot, "comfyui-smoke-workflow.json");
    await cp(comfyuiWorkflowFixture, comfyuiWorkflowPath);
    await Promise.all([
      cp(storyFixture, storyRoot, { recursive: true }),
      cp(dramaFixture, dramaRoot, { recursive: true }),
      mkdir(join(plainRoot, "src"), { recursive: true })
    ]);
    // DSH is a general Harness. This workspace holds ordinary work plus an empty
    // creative directory, so the plugin has a place to write into later but nothing
    // to show yet.
    await Promise.all([
      mkdir(join(plainRoot, "正文"), { recursive: true }),
      writeFile(join(plainRoot, "README.md"), "# Plain DSH workspace\n\n没有小说、短剧、游戏或视频项目。\n"),
      writeFile(join(plainRoot, "src", "main.ts"), "export const main = (): string => \"plain\";\n")
    ]);
    // Book-directory discovery: a whole novel project nested one level under a
    // book-name directory (正文+追踪 markers) must light the workbench with no
    // root-level marker — the cold-start shape story-long-write really produces.
    // The session cwd is the PARENT folder (what the user picks in DSH); the
    // project lives in its first-level 齐天道君/ subdirectory.
    const bookShelfRoot = join(projectsRoot, "book-shelf");
    const bookRoot = join(bookShelfRoot, bookProjectName);
    await Promise.all([
      mkdir(join(bookRoot, "正文"), { recursive: true }),
      mkdir(join(bookRoot, "大纲"), { recursive: true }),
      mkdir(join(bookRoot, "追踪"), { recursive: true })
    ]);
    await Promise.all([
      writeFile(join(bookRoot, "正文", "第001章_开篇.md"), "# 第一章 开篇\n\n书名目录嵌套的正文。\n"),
      writeFile(join(bookRoot, "大纲", "大纲.md"), "# 大纲\n\n书名目录嵌套的大纲。\n"),
      writeFile(join(bookRoot, "追踪", "_tracking-state.json"), `${JSON.stringify({ last_committed_chapter: 0, state_revision: 0 }, null, 2)}\n`)
    ]);
    const generatedGameRoot = join(storyRoot, "game-adaptations", generatedGameId);
    await Promise.all([
      mkdir(join(generatedGameRoot, "build", "app"), { recursive: true }),
      mkdir(join(generatedGameRoot, "analysis"), { recursive: true }),
      mkdir(join(generatedGameRoot, "concepts"), { recursive: true }),
      mkdir(join(generatedGameRoot, "design"), { recursive: true }),
      mkdir(join(generatedGameRoot, "qa"), { recursive: true })
    ]);
    await Promise.all([
      writeFile(join(generatedGameRoot, "PRODUCT_BRIEF.md"), "# PRODUCT_BRIEF · DSH Game Studio Smoke\n\ntargetFinish: playable-prototype\n\n## 核心体验\n\n让玩家通过一笔真实交易理解选择的代价。\n"),
      writeFile(join(generatedGameRoot, "analysis", "SOURCE_BIBLE.md"), "# 原著依据\n\n- 主角必须在春日清晨进入清河县。\n- 账簿是所有分支共同出现的关键物件。\n"),
      writeFile(join(generatedGameRoot, "concepts", "CONCEPT.md"), "# 游戏概念\n\n玩家在一次交易中选择信誉、金钱或人情，并立即看到后果。\n"),
      writeFile(join(generatedGameRoot, "design", "GAME_DESIGN.md"), "# 玩法设计\n\n## 核心循环\n\n观察线索 → 做出选择 → 记录得失 → 回到街市。\n"),
      writeFile(join(generatedGameRoot, "design", "ART_DIRECTION.md"), "# 美术方向\n\n纸本账簿、春日街市与克制的水墨色彩。\n"),
      writeFile(join(generatedGameRoot, "build", "BUILD_BRIEF.md"), "# 试玩构建说明\n\n本轮验证一次交易、即时反馈与返回街市的完整循环。\n"),
      writeFile(join(generatedGameRoot, "_progress.md"), "# Progress\n\n- playable: complete\n"),
      writeFile(join(generatedGameRoot, "PLAYTEST_NOTES.md"), existingPlaytestNotes),
      // Expose an actionable button only after its input listener is attached;
      // a streamed HTML response can make it visible before the script arrives.
      writeFile(join(generatedGameRoot, "build", "app", "index.html"), "<!doctype html><html lang=zh-CN><meta charset=utf-8><title>DSH Game Smoke</title><button id=play disabled>试玩成功</button><script>document.body.dataset.fixtureInstance=String(Math.random());document.body.dataset.clicks='0';const play=document.querySelector('#play');play.addEventListener('click',event=>{document.body.dataset.clicks=String(Number(document.body.dataset.clicks)+1);event.currentTarget.textContent='输入已验证'});play.disabled=false</script></html>"),
      writeFile(join(generatedGameRoot, "qa", "verification.json"), `${JSON.stringify({
        schemaVersion: 3,
        status: "PASS",
        completeRun: { id: "dsh-game-studio-smoke" },
        checks: { launch: "PASS", render: "PASS", input: "PASS", coreLoop: "PASS", outcome: "PASS", restart: "PASS" },
        limitations: []
      }, null, 2)}\n`)
    ]);
    // Saves through the sandboxed preview's localStorage, as a real game's quick-save does.
    const altGameRoot = join(storyRoot, "game-adaptations", altGameId);
    await mkdir(join(altGameRoot, "build", "app"), { recursive: true });
    await Promise.all([
      writeFile(join(altGameRoot, "PRODUCT_BRIEF.md"), `# PRODUCT_BRIEF · ${altGameTitle}\n\n用于切换项目与存读档的第二个试玩构建。\n`),
      writeFile(join(altGameRoot, "build", "app", "index.html"), "<!doctype html><html lang=zh-CN><meta charset=utf-8><title>Alt Game Smoke</title><button id=start disabled>开始游戏</button><p id=text hidden></p><button id=save>快存</button><button id=load>快读</button><script>const scenes=['第一幕','第二幕','第三幕','第四幕'];const text=document.querySelector('#text');let scene=0;const show=()=>{text.textContent=scenes[Math.min(scene,scenes.length-1)]};const start=document.querySelector('#start');start.addEventListener('click',()=>{start.hidden=true;text.hidden=false;show()});text.addEventListener('click',()=>{scene+=1;show()});document.querySelector('#save').addEventListener('click',()=>{localStorage.setItem('smoke-alt-save',String(scene))});document.querySelector('#load').addEventListener('click',()=>{scene=Number(localStorage.getItem('smoke-alt-save')??'0');show()});start.disabled=false</script></html>")
    ]);
    const videoProjectRoot = join(storyRoot, "video-recaps", "smoke-recap");
    const alternateVideoProjectRoot = join(storyRoot, "video-recaps", "smoke-recap-alt");
    await Promise.all([
      mkdir(join(videoProjectRoot, "sources"), { recursive: true }),
      mkdir(join(videoProjectRoot, "work"), { recursive: true }),
      mkdir(join(videoProjectRoot, "outputs"), { recursive: true }),
      mkdir(join(alternateVideoProjectRoot, "sources"), { recursive: true }),
      mkdir(join(alternateVideoProjectRoot, "work"), { recursive: true })
    ]);
    await Promise.all([
      cp(videoMediaFixture, join(videoProjectRoot, "sources", "source.mp4")),
      cp(videoMediaFixture, join(videoProjectRoot, "work", "edited_source.mp4")),
      cp(videoMediaFixture, join(videoProjectRoot, "outputs", "recap_smoke.mp4")),
      cp(videoMediaFixture, join(videoProjectRoot, "outputs", "recap_smoke_v2.mp4")),
      writeFile(join(videoProjectRoot, "project.json"), `${JSON.stringify({ title: "DSH Video Recap Smoke" }, null, 2)}\n`),
      writeFile(join(videoProjectRoot, "work", "recap_run_manifest.json"), `${JSON.stringify({
        source_video: "video-recaps/smoke-recap/sources/source.mp4",
        settings: { edit_mode: "cut" }
      }, null, 2)}\n`),
      writeFile(join(videoProjectRoot, "work", "clip_plan.json"), `${JSON.stringify({ clips: [{ source_start: 0, source_end: 5 }] }, null, 2)}\n`),
      writeFile(join(videoProjectRoot, "work", "clip_plan_validated.json"), `${JSON.stringify({ clips: [{
        clip_id: "clip-001", source_start: 2, source_end: 4, output_start: 0, output_end: 2, duration: 2, frame_count: 50
      }] }, null, 2)}\n`),
      writeFile(join(videoProjectRoot, "work", "narration.json"), `${JSON.stringify([{
        start: 0, end: 2, narration: "视频工作台烟测", pause_after_ms: 250, overlaps_speech: false, emotion: "平静"
      }], null, 2)}\n`),
      writeFile(join(videoProjectRoot, "work", "recap_story_plan.json"), `${JSON.stringify({
        schema_version: 1,
        director_intent: {
          viewer_promise: "两秒看懂一次选择为什么改变结局",
          pov: "跟随做出选择的人",
          dramatic_question: "他会为这个决定付出什么？",
          emotional_start: "犹豫",
          emotional_end: "确认",
          ending_aftertaste: "选择留下回响"
        },
        hypotheses: [{ id: "h1", spine: "从犹豫到承担选择的后果", hook: "一个决定改写了结局", payoff: "回看决定时理解代价" }],
        chosen_hypothesis: "h1"
      }, null, 2)}\n`),
      writeFile(join(videoProjectRoot, "work", "subtitles.srt"), "1\n00:00:00,000 --> 00:00:02,000\n视频工作台烟测\n"),
      writeFile(join(videoProjectRoot, "work", "production_reference.json"), `${JSON.stringify({ profile: { provenance: "measured" }, methods: [] }, null, 2)}\n`),
      writeFile(join(videoProjectRoot, "work", "assembly_manifest.json"), `${JSON.stringify({ final_output: "video-recaps/smoke-recap/outputs/recap_smoke.mp4" }, null, 2)}\n`),
      cp(videoMediaFixture, join(alternateVideoProjectRoot, "sources", "source.mp4")),
      writeFile(join(alternateVideoProjectRoot, "project.json"), `${JSON.stringify({ title: "DSH Video Alternate Smoke" }, null, 2)}\n`),
      writeFile(join(alternateVideoProjectRoot, "work", "recap_run_manifest.json"), `${JSON.stringify({
        source_video: "video-recaps/smoke-recap-alt/sources/source.mp4", settings: { edit_mode: "full" }
      }, null, 2)}\n`),
      writeFile(join(alternateVideoProjectRoot, "work", "narration.json"), `${JSON.stringify([{
        start: 0, end: 1, narration: "另一个项目的解说。", pause_after_ms: 120, emotion: "克制"
      }], null, 2)}\n`),
      writeFile(join(alternateVideoProjectRoot, "work", "recap_story_plan.json"), `${JSON.stringify({
        director_intent: { viewer_promise: "看懂另一种选择", dramatic_question: "如果不回头呢？", ending_aftertaste: "答案留给观众" }
      }, null, 2)}\n`)
    ]);

    const secondEpisode = join(dramaRoot, "剧集", "EP002");
    await cp(join(dramaRoot, "剧集", "EP001"), secondEpisode, { recursive: true });
    await Promise.all(dramaCreatorFiles.map(async (name) => {
      const path = join(secondEpisode, name);
      const source = await readFile(path, "utf8");
      await writeFile(path, source.replaceAll("EP001", "EP002").replaceAll("四个号，四个粉", "百万倒计时"));
    }));
    runPnpm(["--filter", "@dsh-miaowu/dsh", "build"]);
    runPnpm(["--filter", "@dsh-miaowu/dsh", "pack", "--pack-destination", packDirectory]);
    await mkdir(installation, { recursive: true });
    await writeFile(join(installation, "package.json"), `${JSON.stringify({ private: true, dependencies: { "@deepseek-ai/dsh": dshVersion } }, null, 2)}\n`);
    await writeFile(join(installation, "pnpm-workspace.yaml"), [
      "packages:", "  - .", "nodeLinker: hoisted", "allowBuilds:",
      "  '@deepseek-ai/dsh-subprocess-local': true", "  '@google/genai': false", "  koffi: true",
      "  node-addon-require-builtin: false", "  node-pty: true", "  protobufjs: false", ""
    ].join("\n"));
    try { runPnpm(["--dir", installation, "install", "--offline"]); }
    catch { runPnpm(["--dir", installation, "install"]); }
    const dshBin = join(installation, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js");
    const tarball = (await readdir(packDirectory)).find((entry) => entry.endsWith(".tgz"));
    if (tarball === undefined) throw new Error("Plugin pack did not create a tarball.");
    const archivePath = join(packDirectory, tarball);
    const entries = new Set(listTarEntries(gunzipSync(await readFile(archivePath))));
    for (const required of [
      "package/LICENSE", "package/README.md", "package/cordis.patch.yml", "package/package.json",
      "package/lib/index.js", "package/lib/client.js", "package/lib/oh-story/manifest.json", "package/lib/drama/manifest.json",
      "package/lib/novel-to-game/manifest.json",
      "package/lib/video-recap/manifest.json",
      "package/lib/oh-story/skills/story-setup/references/agent-references/flow-drafting.md",
      "package/lib/oh-story/skills/story-setup/references/agent-references/benchmark-style-load.md",
      "package/lib/drama/skills/short-drama/references/creator-documents.md",
      "package/lib/drama/skills/short-drama-breakdown/references/reconstruct.md",
      "package/lib/drama/skills/short-drama-storyboard/references/keyframe-craft.md",
      "package/lib/novel-to-game/skills/game-build/references/build-brief-contract.md",
      "package/lib/video-recap/skills/video-recap/scripts/probe.py",
      "package/lib/video-recap/skills/video-recap/scripts/tts.py",
      "package/python/comfyui_runner.py",
      "package/docs/comfyui.md",
      "package/lib/video-recap/skills/video-reference/scripts/analyze_reference.py"
    ]) {
      if (!entries.has(required)) throw new Error(`Plugin tarball is missing ${required}.`);
    }
    // NovelToGame 0.7.0's example is a ~100 MB interactive film; upstream examples are not bundled.
    const bundledExamples = [...entries].filter((entry) => entry.startsWith("package/lib/novel-to-game/examples/"));
    if (bundledExamples.length > 0) throw new Error(`Plugin tarball still bundles NovelToGame examples: ${bundledExamples.slice(0, 3).join(", ")}`);
    for (const entry of entries) {
      // Only the plugin's own source and tests are forbidden. Bundled upstream knowledge
      // legitimately carries a src/ tree — short-drama-edit ships the optional Remotion
      // subtitle overlay that way.
      if (/^package\/(?:src|tests)\//u.test(entry)
        || /(?:^|\/)__pycache__(?:\/|$)/u.test(entry)
        || /\.pyc$/u.test(entry)
        || /(?:^|\/)\.DS_Store$/u.test(entry)
        || /(?:^|\/)\.omc(?:\/|$)/u.test(entry)
        || /copy-path-safety\.py$/u.test(entry)
        || /dashboard_server\.py$/u.test(entry)
        || /drama\/skills\/short-drama\/scripts\/creator_views\.py$/u.test(entry)
        || /video-recap\/skills\/video-recap\/(?:scripts\/dashboard_[a-z]+\.py|scripts\/dashboard\/|assets\/dashboard\/)/u.test(entry)
        || /drama\/skills\/short-drama\/references\/lifecycle-commands\.md$/u.test(entry)) {
        throw new Error(`Plugin tarball retained forbidden content: ${entry}`);
      }
    }
    const realApiKey = useRealDeepSeek ? process.env.DEEPSEEK_API_KEY : undefined;
    if (useRealDeepSeek && realApiKey === undefined) {
      throw new Error("Real demo capture requires DEEPSEEK_API_KEY.");
    }
    if (!useRealDeepSeek) mockDeepSeek = await startMockDeepSeek();
    if (!useRealDeepSeek) mockComfyUI = await startMockComfyUI();
    // The audiobook overview only reports whether a TTS key is present. A
    // sentinel (or the developer's own exported key) makes both the "present"
    // branch and the no-leak assertion real without ever calling TTS.
    const audiobookTtsKey = (process.env.OH_STORY_TTS_API_KEY ?? "").trim() || "oh-story-smoke-tts-sentinel-key";
    // Short values would make substring checks vacuous, so only a plausible key is
    // treated as a leak needle.
    const audiobookTtsNeedles = audiobookTtsKey.length >= 8 ? [audiobookTtsKey] : [];
    const env = {
      ...process.env,
      COREPACK_ENABLE_PROJECT_SPEC: "0",
      DSH_HOME: dshHome,
      OH_STORY_TTS_API_KEY: audiobookTtsKey,
      // DSH also loads Skills from ~/.agents/skills and prefers them over a plugin's. An author who
      // installed Oh Story for another agent would otherwise satisfy (or break) the catalog checks.
      DSH_AGENTS_HOME: join(temporaryRoot, "agents"),
      DSH_TELEMETRY_DISABLED: "1",
      DEEPSEEK_API_KEY: realApiKey ?? "oh-story-local-fixture",
      // DSH 0.1.7 talks to DeepSeek's Anthropic-compatible Messages root, not the API root.
      DEEPSEEK_BASE_URL: mockDeepSeek?.baseURL ?? "https://api.deepseek.com/anthropic",
      ...(mockComfyUI === undefined ? {} : {
        COMFYUI_BASE_URL: mockComfyUI.baseURL,
        COMFYUI_WORKFLOW: comfyuiWorkflowPath
      })
    };
    run(process.execPath, [dshBin, "plugin", "--profile", "web", "add", archivePath], env);
    await isolateFirstUseWorkspace(dshHome, join(temporaryRoot, "documents"));
    const port = new URL(origin).port;
    child = spawn(process.execPath, [dshBin, "web", "--no-open", "--port", port], {
      cwd: repositoryRoot, env, stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout?.on("data", (chunk: Buffer) => logs.push(chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => logs.push(chunk.toString("utf8")));
    const dshTokenUrl = await authorizeDsh(origin, logs);
    const previewNotice = await acknowledgeHostPreviewNotice(origin, installation);

    // A real first launch has no workspace or Session. Previously all browser
    // coverage started after fixture Sessions existed and missed this surface.
    firstRunBrowser = await chromium.launch({ channel: browserChannel, headless: true });
    const firstRunContext = await firstRunBrowser.newContext({ viewport: { width: 1_440, height: 900 } });
    const firstRunPage = await firstRunContext.newPage();
    const firstRunErrors: string[] = [];
    const firstRunNetwork: string[] = [];
    firstRunPage.on("pageerror", (error) => firstRunErrors.push(error.message));
    firstRunPage.on("console", (message) => firstRunNetwork.push(`console.${message.type()}: ${message.text()}`));
    firstRunPage.on("requestfailed", (request) => firstRunNetwork.push(`requestfailed: ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ""}`));
    firstRunPage.on("response", (response) => {
      if (response.status() >= 400) firstRunNetwork.push(`http ${String(response.status())}: ${response.request().method()} ${response.url()}`);
    });
    await firstRunPage.goto(dshTokenUrl, { waitUntil: "networkidle" });
    // Notices mount after the page loads and may stack (release notes, then the
    // first-use guide), so wait for one before closing it and take the action button
    // from the page rather than from the first dialog; a Host without a notice falls
    // through after the timeout.
    for (let round = 0; round < 4; round += 1) {
      const dialog = firstRunPage.getByRole("dialog").first();
      const appeared = await dialog.waitFor({ state: "visible", timeout: round === 0 ? 15_000 : 2_000 }).then(() => true).catch(() => false);
      if (!appeared) break;
      const button = firstRunPage.getByRole("button", { name: /^(?:Continue|继续|知道了|确定|开始使用)$/u }).filter({ visible: true }).last();
      if (await button.count() > 0) await button.click({ timeout: 10_000 }).catch(() => undefined);
      else await firstRunPage.keyboard.press("Escape");
      await firstRunPage.waitForTimeout(600);
    }
    try {
      await firstRunPage.getByRole("dialog").waitFor({ state: "detached", timeout: 10_000 });
    } catch (error) {
      const diagnostics = await firstRunPage.evaluate(() => ({
        dialogs: [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].map((dialog) => ({
          label: dialog.getAttribute("aria-label"),
          text: (dialog.textContent ?? "").slice(0, 800),
          buttons: [...dialog.querySelectorAll<HTMLButtonElement>("button")].map((button) => ({
            text: button.textContent,
            disabled: button.disabled
          }))
        })),
        alerts: [...document.querySelectorAll<HTMLElement>('[role="alert"]')].map((alert) => alert.textContent),
        body: (document.body.innerText ?? "").slice(0, 1_500)
      }));
      // The notice hides the Host's settings rejection, so replay the write through
      // the same Remote the page uses and keep the server's error envelope.
      const settings = await rpc<{
        readonly writable: boolean;
        readonly namespaces: readonly { readonly ns: string; readonly revision: number }[];
      }>(origin, "settings/describe", {}).then(async (view) => {
        const welcome = view.namespaces.find((namespace) => namespace.ns === "ui-settings-general");
        if (welcome === undefined) return { writable: view.writable, namespaces: view.namespaces.map((namespace) => namespace.ns) };
        const mutation = await rpc(
          origin,
          "settings/mutate",
          {
            ns: "ui-settings-general",
            ops: [{ op: "set", path: ["welcomeNoticeVersion"], value: "oh-story-smoke-diagnostic" }],
            expectedRevision: welcome.revision
          }
        ).then(() => ({ mutate: "accepted" })).catch((mutationError: unknown) => ({
          mutate: mutationError instanceof Error ? mutationError.message : String(mutationError)
        }));
        return { writable: view.writable, namespace: welcome.ns, revision: welcome.revision, ...mutation };
      }).catch((describeError: unknown) => ({
        describe: describeError instanceof Error ? describeError.message : String(describeError)
      }));
      throw new Error(
        `First-run notices did not close: ${JSON.stringify({
          ...diagnostics,
          settings,
          pageErrors: firstRunErrors,
          network: firstRunNetwork.slice(-20)
        })}`,
        { cause: error }
      );
    }
    // A fresh Host shows one of two guides: DSH 0.2.1+ opens a default blank Session
    // right away, so the creative-project onboarding takes the place of the no-Session
    // welcome that older Hosts still render.
    const firstRunGuide = firstRunPage.locator(FIRST_RUN_GUIDE_SELECTOR).first();
    try {
      await firstRunGuide.waitFor({ state: "visible", timeout: 20_000 });
    } catch (error) {
      const guides = await firstRunPage.evaluate("[...document.querySelectorAll('.oh-story-welcome, .oh-story-empty')].map((element) => element.getAttribute('aria-label'))");
      throw new Error(`First-launch guide never became visible (found: ${JSON.stringify(guides)})\nBrowser errors: ${JSON.stringify(firstRunErrors)}\n${await firstRunPage.locator("body").ariaSnapshot()}`, { cause: error });
    }
    if (!/Oh Story 已加载|尚未检测到创作工程|Oh Story 创作工作台|自动展开/u.test(await firstRunGuide.innerText())) {
      throw new Error("First launch did not explain how to open the workbench.");
    }
    // Check compact layout on a separate page so resizing does not switch the
    // desktop page's sidebar into a drawer while fixture Sessions arrive.
    const compactFirstRunPage = await firstRunPage.context().newPage();
    await compactFirstRunPage.setViewportSize({ width: 500, height: 900 });
    await compactFirstRunPage.goto(dshTokenUrl, { waitUntil: "networkidle" });
    const compactGuide = compactFirstRunPage.locator(FIRST_RUN_GUIDE_SELECTOR).first();
    await compactGuide.waitFor({ state: "visible", timeout: 20_000 });
    const bounds = await compactGuide.boundingBox();
    if (bounds === null || bounds.width <= 0 || bounds.x < 0 || bounds.x + bounds.width > 500) {
      throw new Error("First-launch guide overflowed the compact viewport.");
    }
    await compactFirstRunPage.close();
    // No game example ships with the plugin, so the guide offers none.
    if (await firstRunGuide.getByRole("button", { name: /内置示例/u }).count() !== 0) {
      throw new Error("The first-launch guide still offers a bundled game example.");
    }
    await firstRunGuide.waitFor({ state: "visible", timeout: 10_000 });


    const storyWorkspace = await rpc<{ readonly workspace: { readonly workspaceId: string; readonly title: string } }>(origin, "workspace/create", { request: { path: storyRoot } });
    const dramaWorkspace = await rpc<{ readonly workspace: { readonly workspaceId: string; readonly title: string } }>(origin, "workspace/create", { request: { path: dramaRoot } });
    const plainWorkspace = await rpc<{ readonly workspace: { readonly workspaceId: string; readonly title: string } }>(origin, "workspace/create", { request: { path: plainRoot } });
    const storySession = await rpc<{ readonly sessionId: string }>(origin, "session/create", { request: { workspaceId: storyWorkspace.workspace.workspaceId } });
    const gameSession = await rpc<{ readonly sessionId: string }>(origin, "session/create", { request: { workspaceId: storyWorkspace.workspace.workspaceId } });
    // The Video Studio demo needs its own conversation beside the preview. The
    // correctness pass reaches the same workbench from the game session, and the
    // packaged run has too little timing headroom to carry a session it never asserts on.
    const videoSession = demoFramesDirectory === undefined
      ? undefined
      : await rpc<{ readonly sessionId: string }>(origin, "session/create", { request: { workspaceId: storyWorkspace.workspace.workspaceId } });
    const dramaSession = await rpc<{ readonly sessionId: string }>(origin, "session/create", { request: { workspaceId: dramaWorkspace.workspace.workspaceId } });
    const plainSession = await rpc<{ readonly sessionId: string }>(origin, "session/create", { request: { workspaceId: plainWorkspace.workspace.workspaceId } });
const bookWorkspace = await rpc<{ readonly workspace: { readonly workspaceId: string; readonly title: string } }>(origin, "workspace/create", { request: { path: bookShelfRoot } });
    const bookSession = await rpc<{ readonly sessionId: string }>(origin, "session/create", { request: { workspaceId: bookWorkspace.workspace.workspaceId } });
    const catalog = await rpc<{ readonly skills: readonly { readonly name: string; readonly path?: string }[] }>(origin, "skills/list", { request: { sessionId: storySession.sessionId } });
    const ohStorySkills = catalog.skills.filter((skill) => skill.name === "story" || skill.name.startsWith("story-") || skill.name === "browser-cdp");
    const dramaSkills = catalog.skills.filter((skill) => skill.name === "short-drama" || skill.name.startsWith("short-drama-"));
    const gameSkills = catalog.skills.filter((skill) => [
      "novel-to-game", "novel-game-analyze", "game-design", "game-build", "game-qa"
    ].includes(skill.name));
    const videoSkills = catalog.skills.filter((skill) => [
      "video-recap", "video-reference", "video-understanding", "video-script", "video-cut", "video-voiceover", "video-assemble"
    ].includes(skill.name));
    if (ohStorySkills.length !== 14) throw new Error(`Expected 14 Oh Story Skills, found ${String(ohStorySkills.length)}.`);
    if (dramaSkills.length !== 12) throw new Error(`Expected 12 Drama Skills, found ${String(dramaSkills.length)}.`);
    if (gameSkills.length !== 5) throw new Error(`Expected 5 NovelToGame Skills, found ${String(gameSkills.length)}.`);
    if (JSON.stringify(videoSkills.map((skill) => skill.name).sort()) !== JSON.stringify(["video-recap", "video-reference"])) {
      throw new Error(`Expected the two user-invocable video-recap entries, found ${videoSkills.map((skill) => skill.name).join(", ")}.`);
    }
    // Names alone cannot tell the plugin's bridged Skills from same-named copies found elsewhere.
    const foreignSkills = [...ohStorySkills, ...dramaSkills, ...gameSkills, ...videoSkills]
      .filter((skill) => !(skill.path ?? "").replaceAll("\\", "/").includes("/@dsh-miaowu/dsh/lib/"));
    if (foreignSkills.length > 0) {
      throw new Error(`Skills did not come from the installed plugin: ${JSON.stringify(foreignSkills.map((skill) => ({ name: skill.name, path: skill.path })))}`);
    }
    const storySessionTitle = `小说 · ${storyProjectName}`;
    const gameSessionTitle = "游戏 · Live Game Lab";
    const videoSessionTitle = "视频 · Recap Lab";
    const dramaSessionTitle = `短剧 · ${dramaProjectName}`;
    const plainSessionTitle = "通用 · Plain Workspace";
    await prepareSession(origin, storySession.sessionId, storyPrompt, storySessionTitle);
    await prepareSession(origin, gameSession.sessionId, gamePrompt, gameSessionTitle);
    if (videoSession !== undefined) await prepareSession(origin, videoSession.sessionId, videoPrompt, videoSessionTitle);
    await prepareSession(origin, dramaSession.sessionId, dramaPrompt, dramaSessionTitle);
    await prepareSession(origin, plainSession.sessionId, plainPrompt, plainSessionTitle);

    // Reuse the fixture Session to test the transition without reloading or
    // leaving extra workspaces and Sessions in the rest of the smoke run.
    try {
      await selectSession(firstRunPage, storyWorkspace.workspace.title, storySessionTitle);
    } catch (error) {
      throw new Error(`First-launch navigation failed: ${String(error)}\nBrowser errors: ${JSON.stringify(firstRunErrors)}\n${await firstRunPage.locator("body").ariaSnapshot()}`, { cause: error });
    }
    try {
      await firstRunPage.getByRole("tablist", { name: "创作工作台" }).waitFor({ state: "visible", timeout: 20_000 });
    } catch (error) {
      const domProbe = await firstRunPage.evaluate((storySessionId) => ({
        storySessionId,
        allSessions: [...document.querySelectorAll("[data-conversation-session]")].map((element) => element.getAttribute("data-conversation-session")),
        surfaces: [...document.querySelectorAll(".oh-story-split-surface, .oh-story-empty-host, .oh-story-launcher")].map((element) => element.className),
        contents: [...document.querySelectorAll("[data-conversation-content]")].map((element) => ({
          attrs: [...element.attributes].map((attribute) => `${attribute.name}=${attribute.value}`).join(" "),
          scroll: [...(element.querySelector("[data-conversation-scroll]")?.children ?? [])].map((child) => [...child.attributes].map((attribute) => `${attribute.name}=${attribute.value}`).join(" "))
        }))
      }), storySession.sessionId);
      throw new Error(`Story workbench never showed its tabs.
Browser errors: ${JSON.stringify(firstRunErrors)}
DOM: ${JSON.stringify(domProbe)}
${await firstRunPage.locator("body").ariaSnapshot()}`, { cause: error });
    }
    await firstRunPage.locator(FIRST_RUN_GUIDE_SELECTOR).waitFor({ state: "detached", timeout: 10_000 });
    // DSH 0.1.7 opens a fresh home straight into a blank Session in its default workspace, so the
    // guide belongs to that blank state: it returns with that Session and retires once it starts.
    if (!useRealDeepSeek) {
      // New Session may retain earlier blank Sessions. Bind the assertion to the
      // guide's currently selected conversation and its default-workspace directory.
      await firstRunPage.getByRole("treeitem").filter({ hasText: /^(?:Default workspace|默认工作区)/u }).first().hover();
      await firstRunPage.getByRole("button", { name: /^(?:New session in Default workspace|在“默认工作区”中新建会话)$/u }).click();
      await firstRunGuide.waitFor({ state: "visible", timeout: 10_000 });
      const selectedSessionId = await firstRunGuide.evaluate((guide) =>
        guide.closest("[data-conversation-content]")?.getAttribute("data-conversation-session"));
      const firstRunSessions = await rpc<{ readonly items: readonly { readonly sessionId: string; readonly blank: boolean; readonly cwd?: string }[] }>(origin, "session/list", { _request: {} });
      const selectedSession = firstRunSessions.items.find((item) => item.sessionId === selectedSessionId);
      const defaultWorkspacePath = await realpath(join(temporaryRoot, "documents", "deepseek-harness", "default-workspace"));
      if (selectedSession?.blank !== true || selectedSession.cwd === undefined || await realpath(selectedSession.cwd) !== defaultWorkspacePath) {
        throw new Error(`Expected the guide's selected blank Session in the default workspace: ${JSON.stringify({ selectedSessionId, selectedSession, defaultWorkspacePath })}`);
      }
      await prepareSession(origin, selectedSession.sessionId, "你好", "通用 · 首次启动");
      // The onboarding tracks the creative project, not the blank Session: a plain
      // message in an empty workspace keeps the launcher (upstream's welcome retired here).
      await firstRunPage.waitForTimeout(1_000);
      if (!(await firstRunGuide.isVisible())) {
        throw new Error("Onboarding retired while the default workspace still had no creative project.");
      }
    }
    await selectSession(firstRunPage, dramaWorkspace.workspace.title, dramaSessionTitle);
    await firstRunPage.getByRole("tablist", { name: "创作工作台" }).getByRole("tab", { name: "短剧", exact: true }).click();
    const firstRunDramaViews = firstRunPage.getByRole("tablist", { name: "短剧工作区" });
    const firstRunProductionTabs = firstRunPage.getByRole("tablist", { name: "短剧生产视图" });
    await firstRunProductionTabs.waitFor({ state: "visible", timeout: 10_000 });
    if (await firstRunDramaViews.getByRole("tab", { name: "制作", exact: true }).getAttribute("aria-selected") !== "true"
      || await firstRunProductionTabs.getByRole("tab", { name: "画布", exact: true }).getAttribute("aria-selected") !== "true"
      || await firstRunPage.getByRole("button", { name: "展开项目文稿", exact: true }).getAttribute("aria-expanded") !== "false"
      || await firstRunPage.getByRole("button", { name: "展开原生 Chat", exact: true }).getAttribute("aria-expanded") !== "false"
      || await firstRunPage.locator(".oh-story-canvas article").count() < 12
      || await firstRunPage.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface)').count() !== 1) {
      throw new Error("A drama Session without Agent UI intent did not default to canvas with files and native Chat collapsed.");
    }
    await mkdir(dramaProductEvidenceDirectory, { recursive: true });
    await firstRunPage.waitForTimeout(500);
    await firstRunPage.screenshot({ path: join(dramaProductEvidenceDirectory, "drama-canvas.png"), animations: "disabled" });
    const initialCanvasKinds = await firstRunPage.locator(".oh-story-canvas-viewport").evaluate((viewport) => {
      const bounds = viewport.getBoundingClientRect();
      const cards = [...viewport.querySelectorAll<HTMLElement>("article[data-node-type]")];
      return {
        inside: cards.filter((card) => {
          const box = card.getBoundingClientRect();
          return box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom;
        }).map((card) => card.dataset.nodeType),
        all: cards.map((card) => card.dataset.nodeType),
        viewport: [bounds.left, bounds.top, bounds.right, bounds.bottom].map((value) => Math.round(value)),
        boxes: cards.slice(0, 6).map((card) => {
          const box = card.getBoundingClientRect();
          return [card.dataset.nodeType, Math.round(box.left), Math.round(box.top), Math.round(box.right), Math.round(box.bottom)];
        })
      };
    });
    if (!initialCanvasKinds.inside.includes("story") || !initialCanvasKinds.inside.includes("shot")) throw new Error(`The initial canvas framed partial document loading instead of the story and a shot: ${JSON.stringify(initialCanvasKinds)}`);
    await selectSession(firstRunPage, storyWorkspace.workspace.title, storySessionTitle);
    if (firstRunErrors.length > 0) throw new Error(`First-launch browser errors: ${JSON.stringify(firstRunErrors)}`);
    await firstRunBrowser.close();
    firstRunBrowser = undefined;

    if (!useRealDeepSeek) {
      const previousEvents = await sessionEvents(origin, storySession.sessionId);
      const afterSeq = previousEvents.at(-1)?.seq ?? -1;
      await rpc(origin, "session/prompt", {
        request: {
          requestId: crypto.randomUUID(),
          sessionId: storySession.sessionId,
          mode: "queue",
          content: [{ type: "text", text: roleSmokePrompt }]
        }
      });
      const roleEvents = await waitForCompletedTurn(origin, storySession.sessionId, afterSeq);
      const roleCalls = roleEvents.filter((event) => event.type === "tool/call")
        .map((event) => event.data as { readonly callId?: string; readonly name?: string; readonly arguments?: unknown })
        .filter((call) => call.name === "oh_story_role");
      // Session format V4 (DSH 0.1.7) lifts a result into a `tool`-role message that names its
      // call directly; `isError` is present only when the call failed.
      const roleResult = roleEvents.filter((event) => event.type === "tool/result")
        .map((event) => (event.data as { readonly message?: { readonly toolCallId?: string; readonly isError?: boolean } }).message)
        .find((message) => message?.toolCallId !== undefined && message.toolCallId === roleCalls[0]?.callId);
      let roleArguments: unknown;
      try {
        const value = roleCalls[0]?.arguments;
        roleArguments = typeof value === "string" ? JSON.parse(value) as unknown : value;
      } catch { roleArguments = undefined; }
      const roleTrace = mockDeepSeek?.requests.filter((kind) => kind.startsWith("role-")) ?? [];
      const serializedRoleEvents = JSON.stringify(roleEvents);
      if (roleCalls.length !== 1
        || (roleArguments as { readonly role?: unknown } | undefined)?.role !== "narrative-writer"
        || (roleArguments as { readonly prompt?: unknown } | undefined)?.prompt !== roleChildPrompt
        || roleResult === undefined
        || roleResult.isError === true
        || !serializedRoleEvents.includes(roleChildReply)
        || !serializedRoleEvents.includes(roleParentReply)
        || JSON.stringify(roleTrace) !== JSON.stringify(["role-parent-start", "role-child-reference-start", "role-child-reference-resume", "role-parent-resume"])) {
        throw new Error(`Packaged oh_story_role contract failed: ${JSON.stringify({ roleCalls, roleArguments, roleResult, roleTrace, eventTypes: roleEvents.map((event) => event.type), hasChildReply: serializedRoleEvents.includes(roleChildReply), hasParentReply: serializedRoleEvents.includes(roleParentReply) })}`);
      }

      const dramaEventsBeforeIntent = await sessionEvents(origin, dramaSession.sessionId);
      const intentAfterSeq = dramaEventsBeforeIntent.at(-1)?.seq ?? -1;
      await rpc(origin, "session/prompt", {
        request: {
          requestId: crypto.randomUUID(),
          sessionId: dramaSession.sessionId,
          mode: "queue",
          content: [{ type: "text", text: productionIntentSmokePrompt }]
        }
      });
      const intentEvents = await waitForCompletedTurn(origin, dramaSession.sessionId, intentAfterSeq);
      const intentCalls = intentEvents.filter((event) => event.type === "tool/call")
        .map((event) => event.data as { readonly callId?: string; readonly name?: string; readonly arguments?: unknown })
        .filter((call) => call.name === "oh_story_production");
      const serializedIntentEvents = JSON.stringify(intentEvents);
      if (intentCalls.length !== 1 || !serializedIntentEvents.includes(productionIntentReply)
        || !serializedIntentEvents.includes("生产目标聚焦意图")
        || !serializedIntentEvents.includes("SHOT-EP001-008")) {
        throw new Error(`Packaged oh_story_production contract failed: ${JSON.stringify({ intentCalls, eventTypes: intentEvents.map((event) => event.type), serializedIntentEvents })}`);
      }

      // oh_story_comfyui end-to-end: the mock model emits the tool call and the
      // packaged tool must run the real python runner against the mock ComfyUI
      // server. A successful tool/call here is also the registration proof for
      // oh_story_comfyui: the host exposes no tools/list remote (only
      // skills/list), so execution is the only observable registry signal.
      const comfyuiEventsBefore = await sessionEvents(origin, dramaSession.sessionId);
      const comfyuiAfterSeq = comfyuiEventsBefore.at(-1)?.seq ?? -1;
      await rpc(origin, "session/prompt", {
        request: {
          requestId: crypto.randomUUID(),
          sessionId: dramaSession.sessionId,
          mode: "queue",
          content: [{ type: "text", text: comfyuiSmokePrompt }]
        }
      });
      const comfyuiEvents = await waitForCompletedTurn(origin, dramaSession.sessionId, comfyuiAfterSeq);
      const comfyuiCalls = comfyuiEvents.filter((event) => event.type === "tool/call")
        .map((event) => event.data as { readonly callId?: string; readonly name?: string; readonly arguments?: unknown })
        .filter((call) => call.name === "oh_story_comfyui");
      // tool/result carries the settled call head on data.message — the same shape the
      // role contract reads. There is no content array, so match the callId directly.
      const comfyuiResult = comfyuiEvents.filter((event) => event.type === "tool/result")
        .map((event) => (event.data as { readonly message?: { readonly toolCallId?: string; readonly isError?: boolean } }).message)
        .find((message) => message?.toolCallId !== undefined && message.toolCallId === comfyuiCalls[0]?.callId);
      let comfyuiArguments: unknown;
      try {
        const value = comfyuiCalls[0]?.arguments;
        comfyuiArguments = typeof value === "string" ? JSON.parse(value) as unknown : value;
      } catch { comfyuiArguments = undefined; }
      const comfyuiTrace = mockDeepSeek?.requests.filter((kind) => kind.startsWith("comfyui-")) ?? [];
      const serializedComfyuiEvents = JSON.stringify(comfyuiEvents);
      if (comfyuiCalls.length !== 1
        || (comfyuiArguments as { readonly prompt?: unknown } | undefined)?.prompt !== comfyuiSmokeArgs.prompt
        || (comfyuiArguments as { readonly output_dir?: unknown } | undefined)?.output_dir !== comfyuiSmokeArgs.output_dir
        || comfyuiResult?.isError !== false
        || !serializedComfyuiEvents.includes("ComfyUI 生成完成")
        || !serializedComfyuiEvents.includes("共 1 个文件")
        || !serializedComfyuiEvents.includes(comfyuiSmokeReply)
        || JSON.stringify(comfyuiTrace) !== JSON.stringify(["comfyui-start", "comfyui-resume"])) {
        throw new Error(`Packaged oh_story_comfyui contract failed: ${JSON.stringify({ comfyuiCalls, comfyuiArguments, comfyuiResult, comfyuiTrace, eventTypes: comfyuiEvents.map((event) => event.type) })}`);
      }
      const comfyuiArtifact = join(dramaRoot, comfyuiSmokeOutputDir, "comfyui-1.png");
      const comfyuiBytes = await readFile(comfyuiArtifact);
      if (!comfyuiBytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) {
        throw new Error(`ComfyUI smoke artifact is not a PNG: ${comfyuiArtifact} (${String(comfyuiBytes.byteLength)} bytes).`);
      }
    }

    const storyWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const storyWorkspacePayload = await storyWorkspaceResponse.json() as {
      readonly mode?: string;
      readonly cwd?: string;
      readonly files?: readonly { readonly path: string }[];
      readonly games?: readonly { readonly id: string; readonly root: string; readonly title: string; readonly previewUrl?: string; readonly previewVersion: string; readonly verification?: { readonly status?: string; readonly binding?: string } }[];
      readonly videos?: readonly {
        readonly id: string;
        readonly title: string;
        readonly state: string;
        readonly previews: readonly { readonly role: string; readonly path: string }[];
        readonly narrationPath?: string;
        readonly narrationVersion?: string;
        readonly narrative?: {
          readonly authoredClock: string;
          readonly segments: readonly { readonly text?: string; readonly output: { readonly start: number; readonly end: number }; readonly sourceRanges: readonly { readonly start: number; readonly end: number }[] }[];
        };
      }[];
      readonly shortDrama?: unknown;
    };
    const generatedGame = storyWorkspacePayload.games?.find((game) => game.id === `workspace:${generatedGameId}`);
    const generatedVideo = storyWorkspacePayload.videos?.find((video) => video.id === "smoke-recap");
    if (!storyWorkspaceResponse.ok || storyWorkspacePayload.mode !== "dsh-session" || storyWorkspacePayload.cwd !== await realpath(storyRoot)
      || !storyWorkspacePayload.files?.some((file) => file.path.startsWith("正文/")) || storyWorkspacePayload.shortDrama !== null
      || storyWorkspacePayload.games?.some((game) => !game.id.startsWith("workspace:")) !== false
      || storyWorkspacePayload.games.find((game) => game.id === `workspace:${altGameId}`)?.title !== altGameTitle
      || generatedGame?.previewUrl === undefined
      || generatedGame.root !== `game-adaptations/${generatedGameId}` || generatedGame.previewVersion === ""
      || generatedGame.verification?.status !== "PASS" || generatedGame.verification.binding !== "UNBOUND"
      || !storyWorkspacePayload.files?.some((file) => file.path.endsWith("/production_reference.json"))
      || generatedVideo?.title !== "DSH Video Recap Smoke" || generatedVideo.state !== "ready"
      || JSON.stringify(generatedVideo.previews.map((preview) => preview.role)) !== JSON.stringify(["source", "edited", "final"])
      || generatedVideo.narrationPath !== "video-recaps/smoke-recap/work/narration.json"
      || generatedVideo.narrationVersion === undefined || generatedVideo.narrative?.authoredClock !== "output"
      || generatedVideo.narrative.segments[0]?.text !== "视频工作台烟测"
      || JSON.stringify(generatedVideo.narrative.segments[0]?.output) !== JSON.stringify({ start: 0, end: 2 })
      || JSON.stringify(generatedVideo.narrative.segments[0]?.sourceRanges) !== JSON.stringify([{ start: 2, end: 4 }])) {
      throw new Error(`Story Session workspace route failed: ${JSON.stringify(storyWorkspacePayload)}`);
    }
    // Read-only audiobook probe: the overview reports preflight presence, the
    // discovered sources and existing projects. The Host environment always
    // carries a TTS key here, so "missing" means the env wiring broke; the key
    // value must never be echoed, and neither may absolute workspace/home paths.
    // Both parsed strings and the raw serialization are scanned so JSON escaping
    // cannot hide a leak, and failures print counts/shapes only — never the
    // payload, which would make a regression echo the key into the log.
    const audiobookOverviewResponse = await dshFetch(`${origin}/oh-story/audiobook?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const audiobookOverviewPayload = await audiobookOverviewResponse.json() as {
      readonly preflight?: { readonly ttsKey?: unknown; readonly ttsHost?: unknown; readonly ffmpeg?: unknown; readonly ffprobe?: unknown };
      readonly sources?: unknown;
      readonly projects?: unknown;
      readonly errors?: unknown;
    };
    const audiobookSources = Array.isArray(audiobookOverviewPayload.sources)
      ? audiobookOverviewPayload.sources as readonly { readonly bookRoot?: unknown; readonly chapters?: unknown }[]
      : [];
    const audiobookSourceShapes = audiobookSources.map((source) => ({
      bookRoot: typeof source.bookRoot === "string" ? source.bookRoot : null,
      chapters: Array.isArray(source.chapters) ? source.chapters.length : -1
    }));
    const audiobookOverviewSerialized = JSON.stringify(audiobookOverviewPayload);
    if (audiobookOverviewResponse.status !== 200
      || audiobookOverviewPayload.preflight?.ttsKey !== "present"
      || typeof audiobookOverviewPayload.preflight?.ffmpeg !== "boolean"
      || typeof audiobookOverviewPayload.preflight?.ffprobe !== "boolean"
      || !Array.isArray(audiobookOverviewPayload.sources)
      || !Array.isArray(audiobookOverviewPayload.projects)
      || !Array.isArray(audiobookOverviewPayload.errors)
      || audiobookSourceShapes.length === 0
      || !audiobookSourceShapes.some((source) => source.chapters > 0)
      || payloadContains(audiobookOverviewPayload, [storyRoot, homedir()])
      || audiobookTtsNeedles.some((needle) => audiobookOverviewSerialized.includes(needle))) {
      throw new Error(`Packaged audiobook overview failed: ${JSON.stringify({
        status: audiobookOverviewResponse.status,
        preflight: audiobookOverviewPayload.preflight,
        sourceCount: audiobookSourceShapes.length,
        sources: audiobookSourceShapes,
        projectCount: Array.isArray(audiobookOverviewPayload.projects) ? audiobookOverviewPayload.projects.length : typeof audiobookOverviewPayload.projects,
        errorCount: Array.isArray(audiobookOverviewPayload.errors) ? audiobookOverviewPayload.errors.length : typeof audiobookOverviewPayload.errors
      })}`);
    }
    const diagnosticsResponse = await dshFetch(`${origin}/oh-story/diagnostics?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const diagnosticsPayload = await diagnosticsResponse.json() as {
      readonly readOnly?: boolean;
      readonly checks?: readonly { readonly id: string; readonly group: string; readonly status: string }[];
      readonly summary?: { readonly p0?: number; readonly p1?: number; readonly p2?: number };
    };
    const diagnosticGroups = ["host", "runtime", "workspace", "data", "credentials", "integration"];
    if (!diagnosticsResponse.ok || diagnosticsPayload.readOnly !== true
      || !diagnosticGroups.every((group) => diagnosticsPayload.checks?.some((check) => check.group === group))
      || diagnosticsPayload.summary?.p0 !== 0
      || payloadContains(diagnosticsPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged diagnostics route failed: ${JSON.stringify({ status: diagnosticsResponse.status, summary: diagnosticsPayload.summary, groups: diagnosticsPayload.checks?.map((check) => check.group) })}`);
    }
    const inventoryResponse = await dshFetch(`${origin}/oh-story/state/inventory?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const inventoryPayload = await inventoryResponse.json() as {
      readonly generatedAt?: string;
      readonly schemaVersion?: number;
      readonly entries?: readonly { readonly id: string; readonly path: string; readonly status: string }[];
    };
    const inventoryEntries = inventoryPayload.entries ?? [];
    const inventoryById = new Map(inventoryEntries.map((entry) => [entry.id, entry]));
    const inventoryStatuses = ["ok", "legacy", "newer", "corrupt", "missing", "not-inspected"];
    const expectedInventoryPaths: readonly (readonly [string, string])[] = [
      ["shelf", ".oh-story/shelf.json"],
      ["foreshadows", ".oh-story/foreshadows.json"],
      ["history", ".oh-story/history/"],
      ["search-index", ".oh-story/index/"]
    ];
    // A fresh workspace legitimately reports most entries as missing; what must not
    // happen is a real document surfacing as corrupt/newer, or a descriptor wired to
    // the wrong path. Statuses therefore stay enum-checked rather than fixed.
    if (!inventoryResponse.ok || inventoryPayload.schemaVersion !== 1
      || Number.isNaN(Date.parse(inventoryPayload.generatedAt ?? ""))
      || inventoryEntries.length !== 15
      || new Set(inventoryEntries.map((entry) => entry.id)).size !== inventoryEntries.length
      || inventoryEntries.some((entry) => !entry.path.startsWith(".oh-story/") || !inventoryStatuses.includes(entry.status))
      || expectedInventoryPaths.some(([id, path]) => inventoryById.get(id)?.path !== path)
      || inventoryEntries.some((entry) => entry.status === "corrupt" || entry.status === "newer")) {
      throw new Error(`Packaged state inventory route failed: ${JSON.stringify(inventoryPayload)}`);
    }
    const continuityResponse = await dshFetch(`${origin}/oh-story/continuity?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const continuityPayload = await continuityResponse.json() as {
      readonly readOnly?: boolean;
      readonly generatedAt?: string;
      readonly project?: { readonly kind?: string; readonly title?: string };
      readonly today?: { readonly nextChapter?: { readonly ordinal?: number } };
      readonly stats?: { readonly chapters?: number };
      readonly risks?: readonly { readonly id: string; readonly level: string }[];
    };
    if (!continuityResponse.ok || continuityPayload.readOnly !== true
      || Number.isNaN(Date.parse(continuityPayload.generatedAt ?? ""))
      || continuityPayload.project?.kind !== "novel"
      || (continuityPayload.stats?.chapters ?? 0) < 20
      || (continuityPayload.today?.nextChapter?.ordinal ?? 0) < 21
      || !Array.isArray(continuityPayload.risks)
      || continuityPayload.risks.some((risk) => risk.level === "P0")
      || payloadContains(continuityPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged continuity overview failed: ${JSON.stringify(continuityPayload)}`);
    }
    // Cross-workspace fleet view: the host composition provides workspaceRegistry,
    // so at least the story workspace must be visible. Only labels may cross the
    // boundary; absolute workspace/home paths must not.
    const fleetResponse = await dshFetch(`${origin}/oh-story/fleet?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const fleetPayload = await fleetResponse.json() as {
      readonly schemaVersion?: number;
      readonly generatedAt?: string;
      readonly supported?: boolean;
      readonly workspaces?: readonly {
        readonly title?: unknown;
        readonly rootLabel?: unknown;
        readonly issues?: unknown;
      }[];
      readonly totals?: { readonly workspaces?: unknown };
      readonly skipped?: unknown;
    };
    const fleetWorkspaces = Array.isArray(fleetPayload.workspaces) ? fleetPayload.workspaces : [];
    const storyLabel = storyWorkspace.workspace.title;
    if (!fleetResponse.ok || fleetPayload.schemaVersion !== 1
      || Number.isNaN(Date.parse(fleetPayload.generatedAt ?? ""))
      || fleetPayload.supported !== true
      || fleetWorkspaces.length === 0
      || !fleetWorkspaces.every((workspace) => typeof workspace.title === "string"
        && workspace.title.trim() !== ""
        && typeof workspace.rootLabel === "string"
        && workspace.rootLabel.trim() !== ""
        && !workspace.title.includes("/")
        && !workspace.title.includes("\\")
        && Array.isArray(workspace.issues))
      || !fleetWorkspaces.some((workspace) => workspace.title === storyLabel)
      || fleetPayload.totals?.workspaces !== fleetWorkspaces.length
      || !Array.isArray(fleetPayload.skipped)
      || payloadContains(fleetPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged fleet overview failed: ${JSON.stringify({
        status: fleetResponse.status,
        supported: fleetPayload.supported,
        workspaceCount: fleetWorkspaces.length,
        totals: fleetPayload.totals
      })}`);
    }
    const fleetRefresh = await dshFetch(`${origin}/oh-story/fleet/refresh?sessionId=${encodeURIComponent(storySession.sessionId)}`, { method: "POST" });
    const fleetRefreshPayload = await fleetRefresh.json() as {
      readonly stale?: unknown;
      readonly generatedAt?: unknown;
      readonly workspaces?: readonly { readonly title?: unknown }[];
    };
    if (!fleetRefresh.ok || fleetRefreshPayload.stale !== true
      || typeof fleetRefreshPayload.generatedAt !== "string"
      || Number.isNaN(Date.parse(fleetRefreshPayload.generatedAt))
      || !Array.isArray(fleetRefreshPayload.workspaces)
      || !fleetRefreshPayload.workspaces.some((workspace) => workspace.title === storyLabel)
      || payloadContains(fleetRefreshPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged fleet refresh throttle failed: ${JSON.stringify({
        status: fleetRefresh.status,
        stale: fleetRefreshPayload.stale
      })}`);
    }
    // The consistency report must use the author's own settings/tracking and
    // only expose workspace-relative evidence paths.
    const consistencyResponse = await dshFetch(`${origin}/oh-story/consistency?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const consistencyPayload = await consistencyResponse.json() as {
      readonly schemaVersion?: number;
      readonly rulesetVersion?: number;
      readonly generatedAt?: string;
      readonly readOnly?: boolean;
      readonly book?: { readonly title?: unknown; readonly settingFiles?: unknown };
      readonly chapters?: readonly unknown[];
      readonly findings?: readonly unknown[];
      readonly counts?: { readonly P1?: unknown; readonly P2?: unknown; readonly snoozed?: unknown };
      readonly skipped?: unknown;
    };
    const consistencyChapters = Array.isArray(consistencyPayload.chapters) ? consistencyPayload.chapters : [];
    if (!consistencyResponse.ok || consistencyPayload.schemaVersion !== 1
      || consistencyPayload.rulesetVersion !== 1
      || consistencyPayload.readOnly !== true
      || Number.isNaN(Date.parse(consistencyPayload.generatedAt ?? ""))
      || typeof consistencyPayload.book?.title !== "string"
      || typeof consistencyPayload.book?.settingFiles !== "number"
      || consistencyPayload.book.settingFiles < 1
      || consistencyChapters.length < 20
      || !Array.isArray(consistencyPayload.findings)
      || typeof consistencyPayload.counts?.P1 !== "number"
      || typeof consistencyPayload.counts?.P2 !== "number"
      || !Array.isArray(consistencyPayload.skipped)
      || payloadContains(consistencyPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged consistency check failed: ${JSON.stringify({
        status: consistencyResponse.status,
        title: typeof consistencyPayload.book?.title === "string" ? consistencyPayload.book.title : null,
        settingFiles: consistencyPayload.book?.settingFiles ?? null,
        chapterCount: consistencyChapters.length,
        findingCount: Array.isArray(consistencyPayload.findings) ? consistencyPayload.findings.length : null
      })}`);
    }
    const audiobookAuditResponse = await dshFetch(`${origin}/oh-story/audiobook/audit?sessionId=${encodeURIComponent(storySession.sessionId)}&limit=5`);
    const audiobookAuditPayload = await audiobookAuditResponse.json() as {
      readonly records?: unknown;
      readonly summary?: {
        readonly records?: unknown;
        readonly events?: Readonly<Record<string, unknown>>;
      } | null;
    };
    const audiobookAuditSummary = audiobookAuditPayload.summary;
    const audiobookAuditEvents = audiobookAuditSummary?.events;
    if (!audiobookAuditResponse.ok
      || !Array.isArray(audiobookAuditPayload.records)
      || audiobookAuditPayload.records.length !== 0
      || audiobookAuditSummary === undefined || audiobookAuditSummary === null
      || audiobookAuditSummary.records !== 0
      || audiobookAuditEvents === undefined
      || !["created", "completed", "failed", "paused", "recovered"].every((event) => typeof audiobookAuditEvents[event] === "number")
      || payloadContains(audiobookAuditPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged audiobook audit failed: ${JSON.stringify({ status: audiobookAuditResponse.status })}`);
    }
    const audiobookGcResponse = await dshFetch(`${origin}/oh-story/audiobook/gc?sessionId=${encodeURIComponent(storySession.sessionId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    const audiobookGcPayload = await audiobookGcResponse.json() as {
      readonly gc?: {
        readonly mode?: unknown;
        readonly candidates?: unknown;
        readonly deleted?: unknown;
        readonly skipped?: unknown;
      };
    };
    const audiobookGc = audiobookGcPayload.gc;
    if (!audiobookGcResponse.ok || audiobookGc === undefined
      || audiobookGc.mode !== "preview"
      || !Array.isArray(audiobookGc.candidates)
      || !Array.isArray(audiobookGc.deleted)
      || audiobookGc.deleted.length !== 0
      || !Array.isArray(audiobookGc.skipped)
      || payloadContains(audiobookGcPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged audiobook gc preview failed: ${JSON.stringify({
        status: audiobookGcResponse.status,
        mode: audiobookGc?.mode
      })}`);
    }
    const audiobookRecoverWithoutConfirm = await dshFetch(`${origin}/oh-story/audiobook/recover?sessionId=${encodeURIComponent(storySession.sessionId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    const audiobookRecoverRejected = await audiobookRecoverWithoutConfirm.json() as { readonly error?: unknown };
    if (audiobookRecoverWithoutConfirm.status !== 400
      || typeof audiobookRecoverRejected.error !== "string"
      || !audiobookRecoverRejected.error.includes("确认")) {
      throw new Error(`Audiobook recover started without confirmation: ${String(audiobookRecoverWithoutConfirm.status)}.`);
    }
    const audiobookRecoverResponse = await dshFetch(`${origin}/oh-story/audiobook/recover?sessionId=${encodeURIComponent(storySession.sessionId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true })
    });
    const audiobookRecoverPayload = await audiobookRecoverResponse.json() as {
      readonly report?: {
        readonly scanned?: unknown;
        readonly paused?: unknown;
        readonly queued?: unknown;
        readonly skipped?: unknown;
        readonly errors?: unknown;
      };
    };
    const audiobookRecovery = audiobookRecoverPayload.report;
    if (!audiobookRecoverResponse.ok || audiobookRecovery === undefined
      || audiobookRecovery.scanned !== 0
      || !Array.isArray(audiobookRecovery.paused) || audiobookRecovery.paused.length !== 0
      || !Array.isArray(audiobookRecovery.queued) || audiobookRecovery.queued.length !== 0
      || !Array.isArray(audiobookRecovery.skipped)
      || !Array.isArray(audiobookRecovery.errors) || audiobookRecovery.errors.length !== 0
      || payloadContains(audiobookRecoverPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged audiobook recovery failed: ${JSON.stringify({ status: audiobookRecoverResponse.status })}`);
    }
    const handoffResponse = await dshFetch(`${origin}/oh-story/continuity/handoff?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const handoffPayload = await handoffResponse.json() as {
      readonly schemaVersion?: number;
      readonly files?: readonly { readonly path: string }[];
      readonly skipped?: readonly unknown[];
      readonly excluded?: readonly string[];
      readonly checksum?: string;
    };
    if (!handoffResponse.ok || handoffPayload.schemaVersion !== 1
      || !/^[0-9a-f]{64}$/u.test(handoffPayload.checksum ?? "")
      || !handoffPayload.files?.some((file) => file.path.startsWith("正文/"))
      || !Array.isArray(handoffPayload.skipped) || !Array.isArray(handoffPayload.excluded)
      || payloadContains(handoffPayload, [storyRoot, homedir()])) {
      throw new Error(`Packaged continuity handoff failed: ${JSON.stringify(handoffPayload)}`);
    }
    const handoffVerifyResponse = await dshFetch(`${origin}/oh-story/continuity/handoff/verify?sessionId=${encodeURIComponent(storySession.sessionId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ manifest: handoffPayload })
    });
    const handoffVerifyPayload = await handoffVerifyResponse.json() as {
      readonly ok?: boolean;
      readonly checksumOk?: boolean;
      readonly checked?: number;
      readonly matched?: number;
    };
    if (!handoffVerifyResponse.ok || handoffVerifyPayload.ok !== true || handoffVerifyPayload.checksumOk !== true
      || handoffVerifyPayload.checked !== handoffPayload.files.length
      || handoffVerifyPayload.matched !== handoffPayload.files.length) {
      throw new Error(`Packaged continuity handoff verify failed: ${JSON.stringify(handoffVerifyPayload)}`);
    }
    const snapshotWithoutConfirm = await dshFetch(`${origin}/oh-story/continuity/snapshot?sessionId=${encodeURIComponent(storySession.sessionId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    const snapshotError = await snapshotWithoutConfirm.json() as { readonly error?: string };
    if (snapshotWithoutConfirm.status !== 400 || !(snapshotError.error ?? "").includes("confirm")) {
      throw new Error(`Packaged continuity snapshot confirmation gate failed: ${JSON.stringify({ status: snapshotWithoutConfirm.status, snapshotError })}`);
    }
    const bundleWithoutConfirm = await dshFetch(`${origin}/oh-story/diagnostics/bundle?sessionId=${encodeURIComponent(storySession.sessionId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    if (bundleWithoutConfirm.status !== 400) {
      throw new Error(`Support bundle exported without confirmation: ${String(bundleWithoutConfirm.status)}.`);
    }
    const bundleResponse = await dshFetch(`${origin}/oh-story/diagnostics/bundle?sessionId=${encodeURIComponent(storySession.sessionId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: true })
    });
    const bundlePayload = await bundleResponse.json() as { readonly redacted?: boolean; readonly logSummary?: { readonly available?: boolean } };
    if (!bundleResponse.ok || bundlePayload.redacted !== true || bundlePayload.logSummary?.available !== false
      || payloadContains(bundlePayload, [storyRoot, homedir()])
      || payloadMatches(bundlePayload, /\bsk-[A-Za-z0-9_-]{8,}/u)) {
      throw new Error(`Packaged redacted support bundle failed: ${JSON.stringify({ status: bundleResponse.status, redacted: bundlePayload.redacted })}`);
    }
    const vaultStatus = await dshFetch(`${origin}/oh-story/vault/status?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const vaultStatusPayload = await vaultStatus.json() as { readonly enabled?: boolean };
    if (vaultStatus.status !== 403 || vaultStatusPayload.enabled !== false) {
      throw new Error(`Vault status was not default-off: ${JSON.stringify({ status: vaultStatus.status, enabled: vaultStatusPayload.enabled })}`);
    }
    const vaultList = await dshFetch(`${origin}/oh-story/vault/secrets?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const vaultListPayload = await vaultList.json() as { readonly enabled?: boolean; readonly names?: unknown };
    if (vaultList.status !== 403 || vaultListPayload.enabled !== false || vaultListPayload.names !== undefined) {
      throw new Error(`Vault list was not default-off or leaked names: ${JSON.stringify({ status: vaultList.status, enabled: vaultListPayload.enabled, names: vaultListPayload.names })}`);
    }
    const preflightResponse = await dshFetch(`${origin}/oh-story/drama-preflight`);
    const preflightPayload = await preflightResponse.json() as {
      readonly comfyui?: {
        readonly online?: unknown;
        readonly baseUrl?: unknown;
        readonly workflow?: { readonly configured?: unknown; readonly source?: unknown };
      };
      readonly adapters?: readonly { readonly name?: unknown }[];
    };
    const preflightAdapterNames = preflightPayload.adapters?.map((adapter) => adapter.name) ?? [];
    const preflightWorkflow = preflightPayload.comfyui?.workflow;
    if (!preflightResponse.ok || typeof preflightPayload.comfyui?.online !== "boolean"
      || typeof preflightWorkflow?.configured !== "boolean"
      || (preflightWorkflow.source !== "env-file" && preflightWorkflow.source !== "env-dir" && preflightWorkflow.source !== null)
      || !["comfyui", "comfyui-video", "comfyui-music"].every((name) => preflightAdapterNames.includes(name))) {
      throw new Error(`Drama preflight missed the ComfyUI contract: ${JSON.stringify(preflightPayload)}`);
    }
    // With the mock server up, the probe must report online and the fixture
    // workflow file must read as configured; in real-capture mode the service
    // may be absent, so only the shape above is asserted there.
    if (!useRealDeepSeek && (preflightPayload.comfyui?.online !== true
      || preflightWorkflow?.configured !== true || preflightWorkflow.source !== "env-file")) {
      throw new Error(`Drama preflight did not see the mock ComfyUI service: ${JSON.stringify(preflightPayload.comfyui)}`);
    }
    const recapSourceUrl = `${origin}/oh-story/media?sessionId=${encodeURIComponent(storySession.sessionId)}&path=${encodeURIComponent("video-recaps/smoke-recap/sources/source.mp4")}`;
    const recapRange = await dshFetch(recapSourceUrl, { headers: { range: "bytes=-12" } });
    if (recapRange.status !== 206 || (await recapRange.arrayBuffer()).byteLength !== 12 || !recapRange.headers.get("content-range")?.startsWith("bytes ")) {
      throw new Error(`Video Studio suffix range failed: ${String(recapRange.status)} ${recapRange.headers.get("content-range") ?? ""}`);
    }
    const retiredExamplePreview = await dshFetch(`${origin}/oh-story/game-preview/example/jin-ping-mei/index.html`);
    if (retiredExamplePreview.ok) throw new Error("The retired bundled-example preview route still serves content.");
    const generatedPreview = await dshFetch(`${origin}${generatedGame.previewUrl}`);
    const generatedCsp = generatedPreview.headers.get("content-security-policy") ?? "";
    if (!generatedPreview.ok || !(await generatedPreview.text()).includes("试玩成功")
      || !generatedCsp.includes("/oh-story/game-preview/") || generatedCsp.includes("connect-src 'self'")) {
      throw new Error(`Workspace game preview route failed: ${String(generatedPreview.status)}.`);
    }
    const plainWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(plainSession.sessionId)}`);
    const plainWorkspacePayload = await plainWorkspaceResponse.json() as {
      readonly mode?: string;
      readonly files?: readonly unknown[];
      readonly videos?: readonly unknown[];
      readonly games?: readonly unknown[];
    };
    if (!plainWorkspaceResponse.ok || plainWorkspacePayload.mode !== "dsh-session"
      || plainWorkspacePayload.files?.length !== 0 || plainWorkspacePayload.videos?.length !== 0
      || plainWorkspacePayload.games?.length !== 0) {
      throw new Error(`Plain workspace was not reported free of creative projects: ${JSON.stringify(plainWorkspacePayload)}`);
    }
    const bookWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(bookSession.sessionId)}`);
    const bookWorkspacePayload = await bookWorkspaceResponse.json() as {
      readonly bookDirectories?: readonly string[];
      readonly files?: readonly { readonly path: string }[];
    };
    const bookPaths = bookWorkspacePayload.files?.map((file) => file.path) ?? [];
    if (!bookWorkspaceResponse.ok || bookWorkspacePayload.bookDirectories?.includes(bookProjectName) !== true
      || ![bookChapterPath, `${bookProjectName}/大纲/大纲.md`, `${bookProjectName}/追踪/_tracking-state.json`].every((path) => bookPaths.includes(path))) {
      throw new Error(`Book-directory project was not discovered: ${JSON.stringify(bookWorkspacePayload)}`);
    }
    const bookChapterUrl = `${origin}/oh-story/file?sessionId=${encodeURIComponent(bookSession.sessionId)}&path=${encodeURIComponent(bookChapterPath)}`;
    const bookChapter = await (await dshFetch(bookChapterUrl)).json() as { readonly content?: string; readonly version?: string };
    const bookWrite = await dshFetch(bookChapterUrl, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: `${bookChapter.content}\n\n（冒烟追加）\n`, baseVersion: bookChapter.version })
    });
    if (!bookWrite.ok) throw new Error(`Book-directory two-segment write was rejected: ${String(bookWrite.status)}.`);
    const unknownBookWrite = await dshFetch(`${origin}/oh-story/file?sessionId=${encodeURIComponent(bookSession.sessionId)}&path=${encodeURIComponent("不存在的书/正文/第001章.md")}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "x", baseVersion: "v0" })
    });
    if (unknownBookWrite.status !== 403) throw new Error(`Workspace route accepted an unknown book directory: ${String(unknownBookWrite.status)}.`);
    const dramaWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(dramaSession.sessionId)}`);
    const dramaWorkspacePayload = await dramaWorkspaceResponse.json() as { readonly mode?: string; readonly cwd?: string; readonly files?: readonly { readonly path: string; readonly kind?: string; readonly mimeType?: string }[]; readonly shortDrama?: unknown };
    const dramaPaths = dramaWorkspacePayload.files?.map((file) => file.path).sort() ?? [];
    // demo fixtures 自带配音/制作成果/交付示例媒体（EP002 由 EP001 整树拷贝而来），
    // 断言从"creator 五文档严格全等"放宽为"creator 全集 + 新链路代表文件必须被列出"。
    const expectedDramaPaths = ["EP001", "EP002"].flatMap((episode) => dramaCreatorFiles.map((name) => `剧集/${episode}/${name}`)).sort();
    const demoMediaPaths = ["剧集/EP001/配音/SHOT-EP001-001.wav", "剧集/EP001/制作成果/成片-demo-demojob001.mp4", "交付/EP001/成片-demo.mp4"];
    if (!dramaWorkspaceResponse.ok || dramaWorkspacePayload.mode !== "dsh-session" || dramaWorkspacePayload.cwd !== await realpath(dramaRoot)
      || !expectedDramaPaths.every((path) => dramaPaths.includes(path)) || !demoMediaPaths.every((path) => dramaPaths.includes(path))
      || dramaPaths.length < expectedDramaPaths.length + demoMediaPaths.length || dramaWorkspacePayload.shortDrama !== null
      || dramaPaths.some((path) => /\.jsonl?$/u.test(path))) {
      throw new Error(`Drama Session workspace route failed: ${JSON.stringify(dramaWorkspacePayload)}`);
    }
    const productionMediaPath = "剧集/EP001/制作成果/SHOT-EP001-001/SHOT-EP001-001-job-smoke.png";
    const productionMediaV2Path = "剧集/EP001/制作成果/SHOT-EP001-001/SHOT-EP001-001-job-smoke-v2.png";
    const productionVideoPath = "剧集/EP001/制作成果/SHOT-EP001-002/SHOT-EP001-002-job-video-smoke.mp4";
    await Promise.all([
      mkdir(join(dramaRoot, "剧集", "EP001", "制作成果", "SHOT-EP001-001"), { recursive: true }),
      mkdir(join(dramaRoot, "剧集", "EP001", "制作成果", "SHOT-EP001-002"), { recursive: true })
    ]);
    await Promise.all([
      cp(keyframeMediaFixture, join(dramaRoot, productionMediaPath)),
      cp(keyframeV2MediaFixture, join(dramaRoot, productionMediaV2Path)),
      cp(videoMediaFixture, join(dramaRoot, productionVideoPath))
    ]);
    const mediaWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(dramaSession.sessionId)}`);
    const mediaWorkspace = await mediaWorkspaceResponse.json() as { readonly files?: readonly { readonly path: string; readonly kind?: string; readonly mimeType?: string }[] };
    const listedMedia = mediaWorkspace.files?.find((file) => file.path === productionMediaPath);
    const listedMediaV2 = mediaWorkspace.files?.find((file) => file.path === productionMediaV2Path);
    const listedVideo = mediaWorkspace.files?.find((file) => file.path === productionVideoPath);
    if (!mediaWorkspaceResponse.ok || listedMedia?.kind !== "media" || listedMedia.mimeType !== "image/png"
      || listedMediaV2?.kind !== "media" || listedMediaV2.mimeType !== "image/png"
      || listedVideo?.kind !== "media" || listedVideo.mimeType !== "video/mp4") {
      throw new Error(`DSH workspace did not classify production media: ${JSON.stringify({ listedMedia, listedMediaV2, listedVideo })}`);
    }
    const productionMediaUrl = `${origin}/oh-story/media?sessionId=${encodeURIComponent(dramaSession.sessionId)}&path=${encodeURIComponent(productionMediaPath)}`;
    const rangeResponse = await dshFetch(productionMediaUrl, { headers: { range: "bytes=0-7" } });
    const rangeBytes = new Uint8Array(await rangeResponse.arrayBuffer());
    const keyframeBytes = await readFile(keyframeMediaFixture);
    if (rangeResponse.status !== 206 || rangeResponse.headers.get("content-range") !== `bytes 0-7/${String(keyframeBytes.byteLength)}`
      || Buffer.from(rangeBytes).toString("hex") !== "89504e470d0a1a0a") {
      throw new Error(`DSH media range route failed: ${JSON.stringify({ status: rangeResponse.status, range: rangeResponse.headers.get("content-range"), bytes: Buffer.from(rangeBytes).toString("hex") })}`);
    }
    const productionVideoUrl = `${origin}/oh-story/media?sessionId=${encodeURIComponent(dramaSession.sessionId)}&path=${encodeURIComponent(productionVideoPath)}`;
    const videoRangeResponse = await dshFetch(productionVideoUrl, { headers: { range: "bytes=0-11" } });
    const videoRangeBytes = Buffer.from(await videoRangeResponse.arrayBuffer());
    const videoBytes = await readFile(videoMediaFixture);
    if (videoRangeResponse.status !== 206 || videoRangeResponse.headers.get("content-range") !== `bytes 0-11/${String(videoBytes.byteLength)}`
      || videoRangeBytes.subarray(4, 8).toString("ascii") !== "ftyp") {
      throw new Error(`DSH video range route failed: ${JSON.stringify({ status: videoRangeResponse.status, range: videoRangeResponse.headers.get("content-range"), bytes: videoRangeBytes.toString("hex") })}`);
    }
    const escapedMedia = await dshFetch(`${origin}/oh-story/media?sessionId=${encodeURIComponent(dramaSession.sessionId)}&path=${encodeURIComponent("../secret.png")}`);
    if (escapedMedia.status !== 403) throw new Error(`Media route allowed path traversal: ${String(escapedMedia.status)}.`);
    const escaped = await dshFetch(`${origin}/oh-story/file?sessionId=${encodeURIComponent(storySession.sessionId)}&path=${encodeURIComponent("../package.json")}`);
    if (escaped.ok) throw new Error("Workspace route allowed path traversal.");
    const chapterPath = "正文/第001章_军宣新星.md";
    const chapterUrl = `${origin}/oh-story/file?sessionId=${encodeURIComponent(storySession.sessionId)}&path=${encodeURIComponent(chapterPath)}`;
    const chapterResponse = await dshFetch(chapterUrl);
    const chapter = await chapterResponse.json() as { readonly content?: string; readonly version?: string };
    if (!chapterResponse.ok || chapter.content === undefined || chapter.version === undefined) {
      throw new Error(`Workspace file version was unavailable: ${JSON.stringify(chapter)}`);
    }
    const staleWrite = await dshFetch(chapterUrl, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: chapter.content, baseVersion: "stale-version" })
    });
    if (staleWrite.status !== 412) throw new Error(`Workspace route accepted a stale write: ${String(staleWrite.status)}.`);
    const unchangedWrite = await dshFetch(chapterUrl, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: chapter.content, baseVersion: chapter.version })
    });
    const unchanged = await unchangedWrite.json() as { readonly version?: string };
    if (!unchangedWrite.ok || unchanged.version === undefined) {
      throw new Error(`Workspace optimistic save failed: ${JSON.stringify(unchanged)}`);
    }
    const candidates = Array.from({ length: 20 }, (_, index) => `${chapter.content}\n<!-- atomic-${String(index)} -->\n`);
    const concurrent = await Promise.all(candidates.map((content) => dshFetch(chapterUrl, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, baseVersion: unchanged.version })
    })));
    const winnerCount = concurrent.filter((response) => response.ok).length;
    const staleCount = concurrent.filter((response) => response.status === 412).length;
    if (winnerCount !== 1 || staleCount !== candidates.length - 1) {
      throw new Error(`Workspace CAS was not atomic: ${JSON.stringify(concurrent.map((response) => response.status))}`);
    }
    const afterRaceResponse = await dshFetch(chapterUrl);
    const afterRace = await afterRaceResponse.json() as { readonly content?: string; readonly version?: string };
    if (!afterRaceResponse.ok || afterRace.content === undefined || afterRace.version === undefined || !candidates.includes(afterRace.content)) {
      throw new Error(`Workspace CAS winner was not authoritative: ${JSON.stringify(afterRace)}`);
    }
    const restoreChapter = await dshFetch(chapterUrl, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: chapter.content, baseVersion: afterRace.version })
    });
    if (!restoreChapter.ok) throw new Error(`Workspace CAS fixture restore failed: ${String(restoreChapter.status)}.`);

    const trackingPath = "追踪/_tracking-state.json";
    const trackingUrl = `${origin}/oh-story/file?sessionId=${encodeURIComponent(storySession.sessionId)}&path=${encodeURIComponent(trackingPath)}`;
    const trackingResponse = await dshFetch(trackingUrl);
    const tracking = await trackingResponse.json() as { readonly content?: string; readonly version?: string };
    if (!trackingResponse.ok || tracking.content === undefined || tracking.version === undefined) throw new Error("Tracking fixture was unavailable.");
    const invalidTrackingResponse = await dshFetch(trackingUrl, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "{ invalid", baseVersion: tracking.version })
    });
    const invalidTracking = await invalidTrackingResponse.json() as { readonly version?: string };
    if (!invalidTrackingResponse.ok || invalidTracking.version === undefined) throw new Error("Could not stage invalid tracking JSON.");
    const degradedWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(storySession.sessionId)}`);
    const degradedWorkspace = await degradedWorkspaceResponse.json() as { readonly files?: readonly unknown[]; readonly metadataErrors?: readonly string[] };
    if (!degradedWorkspaceResponse.ok || degradedWorkspace.files === undefined
      || !degradedWorkspace.metadataErrors?.some((message) => message.includes(trackingPath))) {
      throw new Error(`Invalid metadata still broke the workspace: ${JSON.stringify(degradedWorkspace)}`);
    }
    const restoreTracking = await dshFetch(trackingUrl, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: tracking.content, baseVersion: invalidTracking.version })
    });
    if (!restoreTracking.ok) throw new Error(`Tracking fixture restore failed: ${String(restoreTracking.status)}.`);
    // The Host/Origin/Fetch-Metadata fence is unit-tested in isolation; assert it
    // against the mounted route so dropping it from the handler cannot pass CI.
    // These go over node:http because fetch refuses to forge a Host header.
    // The same-origin control keeps the rejections below from passing vacuously.
    const trusted = await rawStatus(chapterUrl, { "sec-fetch-site": "same-origin" });
    if (trusted !== 200) throw new Error(`Workspace route rejected a same-origin request: ${String(trusted)}.`);
    for (const [label, headers] of [
      ["rebound Host", { host: "attacker.example" }],
      ["cross-site marker", { "sec-fetch-site": "cross-site" }],
      ["foreign Origin", { origin: "http://attacker.example" }],
      ["opaque Origin", { origin: "null" }]
    ] as const) {
      const status = await rawStatus(chapterUrl, headers);
      if (status !== 403) {
        throw new Error(`Workspace route served an untrusted request (${label}): ${String(status)}.`);
      }
    }

    // DSH preloads browser modules through combined `plugins/??a,b` URLs, so the plugin's own
    // registration is sliced back out of a shared response. 0.1.7 splits the preload into several
    // relative URLs by phase; take the one that carries the plugin.
    const index = await (await dshFetch(origin)).text();
const preloadPath = [...index.matchAll(/\/?plugins\/\?\?[^"'\s]+/gu)]
      .map((match) => match[0].replaceAll("&amp;", "&"))
      .find((path) => path.includes("@dsh-miaowu/dsh/client.js"));
    if (preloadPath === undefined) throw new Error("DSH did not publish the dsh-miaowu Browser module.");
    const bundle = await (await dshFetch(new URL(preloadPath, `${origin}/`))).text();
    // Registrations appear both minified and pretty-printed in the combined bundle, so the
    // module boundaries have to tolerate the whitespace. Anchoring on the minified form only
    // silently ran the slice past the plugin and into whichever DSH module followed it.
    const registration = /window\.__ModuleLoader__\.load\(\{\s*id:\s*"(?<id>[^"]+)"/gu;
    const registrations = [...bundle.matchAll(registration)];
    const startIndex = registrations.findIndex((match) => match.groups?.id === "@dsh-miaowu/dsh");
    if (startIndex < 0) throw new Error("DSH did not serve the dsh-miaowu Browser module.");
    const start = registrations[startIndex]!.index;
    const client = bundle.slice(start, registrations[startIndex + 1]?.index);
    for (const slot of ["shell.overlay", "tool.call.toolview"]) {
      if (!client.includes(slot)) throw new Error(`Browser module is missing official slot ${slot}.`);
    }
    for (const forbidden of ["conversation.session.header.actions", "EventSource", "FakeRuntimeAdapter"]) {
      if (client.includes(forbidden)) throw new Error(`Browser module still contains legacy surface ${forbidden}.`);
    }

    if (process.env.OH_STORY_EXTERNAL_CAPTURE === "1") {
      process.stdout.write(`OH_STORY_CAPTURE_READY ${JSON.stringify({ origin, dshTokenUrl, dramaWorkspaceTitle: dramaWorkspace.workspace.title, dramaSessionTitle })}\n`);
      await new Promise<void>((accept) => {
        const stop = () => { accept(); };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
    } else {
      const browser = await chromium.launch({ channel: browserChannel, headless: true });
      try {
      const page = await browser.newPage({ viewport: { width: 1_440, height: 900 } });
      const pageErrors: string[] = [];
      const gamePreviewResponses: { readonly status: number; readonly url: string }[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("response", (response) => {
        if (response.url().includes("/oh-story/game-preview/")) gamePreviewResponses.push({ status: response.status(), url: response.url() });
      });
      await page.goto(dshTokenUrl, { waitUntil: "networkidle" });
      for (const name of [/^(?:Continue|继续)$/u, /^(?:Configure later|稍后配置)$/u]) {
        const button = page.getByRole("button", { name });
        try {
          await button.waitFor({ state: "visible", timeout: 10_000 });
          await button.click();
        } catch { /* the step may already be persisted */ }
      }
      await page.locator('[class*="onboardingOverlay"]').waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
      await selectSession(page, storyWorkspace.workspace.title, storySessionTitle);
      const blankSession = page.getByRole("button", { name: /^(?:New session|新建会话)$/u }).filter({ visible: true }).first();
      try { await blankSession.waitFor({ state: "visible", timeout: 10_000 }); }
      catch (error) {
        const buttons = await page.getByRole("button").allTextContents();
        const body = (await page.locator("body").innerText()).slice(0, 4_000);
        throw new Error(`New Session action was not visible; buttons=${JSON.stringify(buttons)}; pageErrors=${JSON.stringify(pageErrors)}; body=${JSON.stringify(body)}`, { cause: error });
      }
      await blankSession.click();
      await page.getByRole("treeitem", { selected: true }).filter({ hasText: /^(?:New Session|新会话)$/iu })
        .waitFor({ state: "visible", timeout: 10_000 });
      await page.getByRole("navigation", { name: "小说项目文件" }).waitFor({ state: "visible", timeout: 20_000 });
      if (await page.locator(".oh-story-split-surface").count() !== 1) {
        throw new Error("Blank DSH Session did not mount the three-column workbench.");
      }
      if (await page.locator(FIRST_RUN_GUIDE_SELECTOR).count() !== 0) {
        throw new Error("First-launch guide remained after entering a Session.");
      }

      // DSH is used for far more than creation, so an installed plugin may not
      // claim every conversation: a workspace with no creative project keeps the
      // official layout, the workbench arrives with the first creative file, and
      // the creator can hand the layout back at any time (#29).
      const layoutScroller = page.locator("[data-conversation-scroll]");
      const layoutChat = page.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface)').first();
      const chatWidth = async (): Promise<number> => {
        const box = await layoutChat.boundingBox();
        if (box === null) throw new Error("The official Chat column was not measurable.");
        return box.width;
      };
      await selectSession(page, plainWorkspace.workspace.title, plainSessionTitle);
      await page.getByText(plainPrompt, { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
      // 无工程的会话出现空态入口浮层，但官方布局保持、工作台面不渲染（#29 + onboarding）。
      await page.getByText("尚未检测到创作工程").waitFor({ state: "visible", timeout: 10_000 });
      const plainChatWidth = await chatWidth();
      if (await page.locator(".oh-story-split-surface").count() !== 0
        || await page.getByRole("button", { name: "打开创作工作台" }).count() !== 0
        || await layoutScroller.getAttribute("data-oh-story-layout") !== null) {
        throw new Error("A workspace without creative projects still lost its official conversation layout.");
      }

      const beforePlainWrite = (await sessionEvents(origin, plainSession.sessionId)).at(-1)?.seq ?? -1;
      const plainWriteRequest = rpc(origin, "session/prompt", {
        request: {
          requestId: crypto.randomUUID(),
          sessionId: plainSession.sessionId,
          mode: "queue",
          content: [{ type: "text", text: plainWritePrompt }]
        }
      });
      const plainApproval = page.getByRole("button", { name: /^(?:Allow once|允许一次)$/u });
      try {
        await plainApproval.waitFor({ state: "visible", timeout: 8_000 });
        await plainApproval.click();
      } catch { /* workspace writes may already be allowed by the active preset */ }
      await plainWriteRequest;
      await waitForCompletedTurn(origin, plainSession.sessionId, beforePlainWrite);
      await page.getByRole("navigation", { name: "小说项目文件" }).waitFor({ state: "visible", timeout: 20_000 });
      const workbenchChatWidth = await chatWidth();
      if (await layoutScroller.getAttribute("data-oh-story-layout") !== "wide"
        || plainChatWidth < workbenchChatWidth + 200) {
        throw new Error(`The first creative file did not hand the layout to the workbench: ${JSON.stringify({ plainChatWidth, workbenchChatWidth })}`);
      }
      const plainWorkbenchTabs = page.getByRole("tablist", { name: "创作工作台" });
      await plainWorkbenchTabs.getByRole("tab", { name: "游戏", exact: true }).click();
      const emptyGameStudio = page.locator(".oh-game-studio");
      await emptyGameStudio.waitFor({ state: "visible", timeout: 10_000 });
      if (await emptyGameStudio.getByRole("combobox", { name: "游戏项目" }).inputValue() !== ""
        || await emptyGameStudio.getByRole("option", { name: "新建游戏想法", exact: true }).count() !== 1
        || await emptyGameStudio.getByRole("button", { name: /内置示例/u }).count() !== 0
        || await emptyGameStudio.getByRole("button", { name: "和 AI 讨论游戏想法", exact: true }).count() !== 1) {
        throw new Error("A creative workspace without a game did not open the new-game state.");
      }
      // An empty Video Studio keeps technical runtime details out of the main flow,
      // while the explicit details dialog still exposes them when requested.
      await plainWorkbenchTabs.getByRole("tab", { name: "视频", exact: true }).click();
      const emptyVideoStudio = page.locator(".oh-video-studio");
      await emptyVideoStudio.getByText("把这段故事，讲给更多人听", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      await emptyVideoStudio.getByRole("button", { name: "制作详情", exact: true }).click();
      const emptyVideoDetails = page.getByRole("dialog", { name: "视频制作详情" });
      await emptyVideoDetails.waitFor({ state: "visible", timeout: 10_000 });
      await emptyVideoDetails.locator("summary").filter({ hasText: "运行环境" }).click();
      await emptyVideoDetails.getByLabel("视频运行环境").getByText(/^Python /u).waitFor({ state: "visible", timeout: 10_000 });
      await emptyVideoDetails.getByRole("button", { name: "关闭", exact: true }).click();
      await plainWorkbenchTabs.getByRole("tab", { name: "小说", exact: true }).click();

      const collapseWorkbench = page.getByRole("button", { name: "收起创作工作台" }).first();
      await collapseWorkbench.click();
      const workbenchLauncher = page.getByRole("button", { name: "打开创作工作台" });
      await workbenchLauncher.waitFor({ state: "visible", timeout: 10_000 });
      await page.locator(".oh-story-tree").waitFor({ state: "detached", timeout: 10_000 });
      const collapsedChatWidth = await chatWidth();
      const [launcherBox, launcherScroller] = await Promise.all([workbenchLauncher.boundingBox(), layoutScroller.boundingBox()]);
      if (await layoutScroller.getAttribute("data-oh-story-layout") !== null
        || collapsedChatWidth < workbenchChatWidth + 200
        || launcherBox === null || launcherScroller === null
        || launcherBox.x < launcherScroller.x - 1
        || launcherBox.x + launcherBox.width > launcherScroller.x + launcherScroller.width + 1
        || launcherBox.y < launcherScroller.y - 1
        || launcherBox.y + launcherBox.height > launcherScroller.y + launcherScroller.height + 1) {
        throw new Error(`Collapsing the workbench did not restore the official conversation: ${JSON.stringify({ collapsedChatWidth, workbenchChatWidth, launcherBox, launcherScroller })}`);
      }

      // The Session Store is not persisted, so the choice has to survive on its own:
      // a new Session in the same workspace must open collapsed.
      const plainBlankSession = page.getByRole("button", { name: /^(?:New session|新建会话)$/u }).filter({ visible: true }).first();
      await plainBlankSession.waitFor({ state: "visible", timeout: 10_000 });
      await plainBlankSession.click();
      await page.getByRole("treeitem", { selected: true }).filter({ hasText: /^(?:New Session|新会话)$/iu })
        .waitFor({ state: "visible", timeout: 10_000 });
      await workbenchLauncher.waitFor({ state: "visible", timeout: 10_000 });
      if (await page.locator(".oh-story-tree").count() !== 0
        || await layoutScroller.getAttribute("data-oh-story-layout") !== null) {
        throw new Error("A collapsed workbench reopened itself in a new Session of the same workspace.");
      }
      await workbenchLauncher.click();
      await page.getByRole("navigation", { name: "小说项目文件" }).waitFor({ state: "visible", timeout: 10_000 });
      if (await layoutScroller.getAttribute("data-oh-story-layout") !== "wide") {
        throw new Error("The launcher did not hand the layout back to the workbench.");
      }

      await selectSession(page, storyWorkspace.workspace.title, storySessionTitle);
      const storyTree = page.getByRole("navigation", { name: "小说项目文件" });
      try { await storyTree.waitFor({ state: "visible", timeout: 20_000 }); }
      catch (error) {
        const tabs = await page.getByRole("tab").allTextContents();
        const body = (await page.locator("body").innerText()).slice(0, 4_000);
        throw new Error(`Three-column story surface was not visible; tabs=${JSON.stringify(tabs)}; pageErrors=${JSON.stringify(pageErrors)}; body=${JSON.stringify(body)}`, { cause: error });
      }
      const storyKind = page.locator(".oh-story-kind");
      await storyKind.waitFor({ state: "visible", timeout: 10_000 });
      const storyWorkbenchTabs = page.getByRole("tablist", { name: "创作工作台" });
      await storyWorkbenchTabs.waitFor({ state: "visible", timeout: 10_000 });
      if (await storyKind.textContent() !== "小说"
        || await storyWorkbenchTabs.getByRole("tab", { name: "小说", exact: true }).count() !== 1
        || await storyWorkbenchTabs.getByRole("tab", { name: "短剧", exact: true }).count() !== 1
        || await storyWorkbenchTabs.getByRole("tab", { name: "游戏", exact: true }).count() !== 1
        || await storyWorkbenchTabs.getByRole("tab", { name: "视频", exact: true }).count() !== 1) {
        throw new Error("Story workspace did not expose all four persistent creation workbenches.");
      }
      if (await page.getByRole("button", { name: "刷新项目文件", exact: true }).count() !== 1) {
        throw new Error("The workspace refresh control has no descriptive accessible name.");
      }
      try { await page.getByText(storyPrompt, { exact: true }).waitFor({ state: "visible", timeout: 20_000 }); }
      catch (error) {
        const selectedRows = await page.getByRole("treeitem", { selected: true }).allTextContents();
        const body = (await page.locator("body").innerText()).slice(0, 4_000);
        const history = await sessionEvents(origin, storySession.sessionId);
        throw new Error(`Story Session selection did not render its Chat; selected=${JSON.stringify(selectedRows)}; url=${page.url()}; historyTail=${JSON.stringify(history.slice(-8).map((event) => event.type))}; body=${JSON.stringify(body)}`, { cause: error });
      }
      if (!useRealDeepSeek) await page.getByText(`已读取《${storyProjectName}》工程。`, { exact: false }).waitFor({ state: "visible", timeout: 10_000 });
      if (await page.getByText("This turn failed", { exact: false }).isVisible()) throw new Error("Story Chat contains a failed turn.");

      if (!useRealDeepSeek) {
        const mutationPrompt = rpc(origin, "session/prompt", {
          request: {
            requestId: crypto.randomUUID(),
            sessionId: storySession.sessionId,
            mode: "queue",
            content: [{ type: "text", text: agentMutationPrompt }]
          }
        });
        const streamedEditor = page.getByRole("textbox", { name: agentMutationPath });
        const streamedValues = new Set<string>();
        for (let sample = 0; sample < 120; sample += 1) {
          // Check-then-act: the editor can re-render between isVisible() and inputValue(), leaving
          // the resolved handle detached and the read blocked for the full default timeout. Bound
          // the read and skip the sample instead of failing the whole run on a transient rerender.
          if (await streamedEditor.isVisible()) {
            try { streamedValues.add(await streamedEditor.inputValue({ timeout: 2_000 })); }
            catch { /* sampled mid-rerender; the next iteration picks the value up */ }
          }
          if (streamedValues.size > 1 && await page.getByText(agentMutationReply, { exact: true }).isVisible()) break;
          await page.waitForTimeout(75);
        }
        await mutationPrompt;
        if (streamedValues.size === 0) {
          const history = await sessionEvents(origin, storySession.sessionId);
          const selected = await page.locator("button[data-file-path][aria-current='page']").getAttribute("data-file-path");
          const target = page.locator(`button[data-file-path=${JSON.stringify(agentMutationPath)}]`);
          const targetCurrent = await target.count() === 0 ? null : await target.getAttribute("aria-current");
          throw new Error(`Agent write never reached the editor; selected=${JSON.stringify(selected)}; targetCurrent=${JSON.stringify(targetCurrent)}; tailEvents=${JSON.stringify(history.slice(-12).map((event) => event.type))}`);
        }
        const approval = page.getByRole("button", { name: /^(?:Allow once|允许一次)$/u });
        try {
          await approval.waitFor({ state: "visible", timeout: 3_000 });
          await approval.click();
        } catch { /* workspace writes may already be allowed by the active preset */ }
        await page.getByText(agentMutationReply, { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
        await waitForCompletedTurn(origin, storySession.sessionId);
        const agentFileUrl = `${origin}/oh-story/file?sessionId=${encodeURIComponent(storySession.sessionId)}&path=${encodeURIComponent(agentMutationPath)}`;
        const agentFileResponse = await dshFetch(agentFileUrl);
        const agentFile = await agentFileResponse.json() as { readonly content?: string };
        if (!agentFileResponse.ok || agentFile.content !== agentMutationContent) {
          throw new Error(`Real DSH Agent write was not authoritative on disk: ${JSON.stringify(agentFile)}`);
        }
        if (streamedValues.size < 2 || ![...streamedValues].some((value) => value.length > 0 && value.length < agentMutationContent.length)) {
          throw new Error(`Editor did not expose incremental Agent write content: ${JSON.stringify([...streamedValues].map((value) => value.length))}`);
        }
        const agentTreeFile = page.locator(`button[data-file-path=${JSON.stringify(agentMutationPath)}]`);
        await agentTreeFile.waitFor({ state: "visible", timeout: 10_000 });
        // The tree button becomes visible one render before follow-the-agent sets aria-current, so read
        // the attribute through an auto-retrying locator instead of a single racy getAttribute().
        try {
          await page.locator(`button[data-file-path=${JSON.stringify(agentMutationPath)}][aria-current="page"]`)
            .waitFor({ state: "visible", timeout: 10_000 });
        } catch {
          throw new Error("Agent write did not automatically select its file in the tree.");
        }
        const chapterButton = page.locator(`button[data-file-path=${JSON.stringify(chapterPath)}]`);
        await chapterButton.waitFor({ state: "visible", timeout: 10_000 });
        // Keep the probe's browser callback free of local function bindings:
        // the tsx keepNames transform inlines `__name()` calls that the browser
        // context cannot resolve, so every measurement is inline expression.
        const chapterProbe = await chapterButton.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          const top = document.elementFromPoint(x, y);
          const topBox = top === null ? null : top.getBoundingClientRect();
          const scroller = document.querySelector("[data-conversation-scroll]");
          const tree = (() => { const node = document.querySelector(".oh-story-tree"); const b = node?.getBoundingClientRect(); return node === null || b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height }; })();
          const editor = (() => { const node = document.querySelector(".oh-story-editor"); const b = node?.getBoundingClientRect(); return node === null || b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height }; })();
          const treeCell = (() => { const node = document.querySelector('.oh-split-cell[data-leaf="tree"]'); const b = node?.getBoundingClientRect(); return node === null || b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height }; })();
          const editorCell = (() => { const node = document.querySelector('.oh-split-cell[data-leaf="editor"]'); const b = node?.getBoundingClientRect(); return node === null || b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height }; })();
          const pane = (() => { const node = document.querySelector(".oh-split-pane"); const b = node?.getBoundingClientRect(); return node === null || b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height }; })();
          return {
            button: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            center: { x, y },
            top: top === null || topBox === null ? null : { tag: top.tagName, className: typeof top.className === "string" ? top.className : null, x: topBox.x, y: topBox.y, width: topBox.width, height: topBox.height },
            topIsButton: top === element || element.contains(top),
            tree,
            editor,
            treeCell,
            editorCell,
            pane,
            layout: scroller?.getAttribute("data-oh-story-layout") ?? null,
            grid: scroller === null ? null : getComputedStyle(scroller).gridTemplateColumns
          };
        });
        if (chapterProbe.topIsButton !== true
          && chapterProbe.center.y >= 0 && chapterProbe.center.y <= 900
          && chapterProbe.center.x >= 0 && chapterProbe.center.x <= 1_440) {
          throw new Error(`Chapter tree button is covered at click time: ${JSON.stringify(chapterProbe)}`);
        }
        await selectFile(page, chapterPath);
        const agentFolder = page.locator(".oh-story-file-folder > summary").filter({ hasText: /^角色\d+$/u }).first();
        await agentFolder.click();
        await page.waitForFunction((path) => {
          const button = document.querySelector(`button[data-file-path=${JSON.stringify(path)}]`);
          return button === null || !button.checkVisibility();
        }, agentMutationPath);
        const officialWriteFile = page.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface) button').filter({ hasText: new RegExp(`^${agentMutationPath}$`, "u") }).first();
        // DSH 0.1.2 keeps off-screen Chat flow items at zero height, so bring the row in before reading it.
        await expandTurnProcesses(page);
        await officialWriteFile.waitFor({ state: "visible", timeout: 10_000 });
        const clickProbe = await officialWriteFile.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          const top = document.elementFromPoint(x, y);
          const topBox = top === null ? null : top.getBoundingClientRect();
          const editor = document.querySelector('.oh-split-cell[data-leaf="editor"] .oh-story-editor');
          const editorBox = editor === null ? null : editor.getBoundingClientRect();
          const scroller = document.querySelector("[data-conversation-scroll]");
          const editorCellNode = document.querySelector('.oh-split-cell[data-leaf="editor"]');
          const editorCellBox = editorCellNode === null ? null : editorCellNode.getBoundingClientRect();
          const chatFlowNode = document.querySelector('[data-slot="conversation.session"] > :not(.oh-story-split-surface)');
          const chatFlowBox = chatFlowNode === null ? null : chatFlowNode.getBoundingClientRect();
          return {
            buttonText: element.textContent,
            buttonRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            center: { x, y },
            top: top === null || topBox === null ? null : { tag: top.tagName, className: typeof top.className === "string" ? top.className : null, ariaLabel: top.getAttribute("aria-label"), dataLeaf: top.closest("[data-leaf]")?.getAttribute("data-leaf") ?? null, x: topBox.x, y: topBox.y, width: topBox.width, height: topBox.height },
            topIsButton: top === element || element.contains(top),
            editor: editor === null || editorBox === null ? null : { x: editorBox.x, y: editorBox.y, width: editorBox.width, height: editorBox.height },
            editorCell: editorCellNode === null || editorCellBox === null ? null : { x: editorCellBox.x, y: editorCellBox.y, width: editorCellBox.width, height: editorCellBox.height },
            chatFlow: chatFlowNode === null || chatFlowBox === null ? null : { x: chatFlowBox.x, y: chatFlowBox.y, width: chatFlowBox.width, height: chatFlowBox.height },
            layout: scroller?.getAttribute("data-oh-story-layout") ?? null,
            grid: scroller === null ? null : getComputedStyle(scroller).gridTemplateColumns
          };
        });
        if (clickProbe.topIsButton !== true
          && clickProbe.center.y >= 0 && clickProbe.center.y <= 900
          && clickProbe.center.x >= 0 && clickProbe.center.x <= 1_440) {
          throw new Error(`Official Chat tool file button is covered by another element: ${JSON.stringify(clickProbe)}`);
        }
        // elementFromPoint() has the button on top, yet Playwright's actionability
        // hit-test still reports DSH's sticky workbench cell as intercepting the
        // same point (layered resize strips / sticky header). The DOM is correct,
        // so dispatch directly; the tree re-selection below verifies the click
        // semantically instead of trusting the hit-test artifact.
        await officialWriteFile.click({ force: true });
        await agentTreeFile.waitFor({ state: "visible", timeout: 10_000 });
        if (await agentTreeFile.getAttribute("aria-current") !== "page") throw new Error("Official Chat tool file did not expand and locate the Agent-written file.");
        await selectFile(page, chapterPath);
        await page.getByRole("tab", { name: "源码", exact: true }).click();
        const protectedEditor = page.getByRole("textbox", { name: chapterPath });
        const protectedDraft = `${chapter.content}\n<!-- focused human draft -->\n`;
        await protectedEditor.fill(protectedDraft);
        await protectedEditor.focus();
        const repliesBefore = await page.getByText(agentMutationReply, { exact: true }).count();
        await rpc(origin, "session/prompt", {
          request: {
            requestId: crypto.randomUUID(),
            sessionId: storySession.sessionId,
            mode: "queue",
            content: [{ type: "text", text: agentMutationPrompt }]
          }
        });
        await page.waitForFunction((path) => document.querySelector(`button[data-file-path=${JSON.stringify(path)}][data-agent-target]`)?.checkVisibility() === true, agentMutationPath);
        const protectedSelected = page.locator(`button[data-file-path=${JSON.stringify(chapterPath)}]`);
        if (await protectedSelected.getAttribute("aria-current") !== "page" || !await protectedEditor.evaluate((element) => document.activeElement === element)) {
          throw new Error("Agent auto-follow interrupted a focused human draft.");
        }
        await protectedEditor.pressSequentially("继续输入");
        if (!await protectedEditor.inputValue().then((value) => value.endsWith("继续输入"))) {
          throw new Error("Typing after a concurrent Agent write did not stay in the human draft.");
        }
        const replyDeadline = Date.now() + 20_000;
        while (await page.getByText(agentMutationReply, { exact: true }).count() <= repliesBefore) {
          if (Date.now() >= replyDeadline) throw new Error("The concurrent Agent write did not settle.");
          await page.waitForTimeout(100);
        }
        const concurrentAgentFile = await (await dshFetch(agentFileUrl)).json() as { readonly content?: string };
        if (concurrentAgentFile.content !== agentMutationContent || !await protectedEditor.inputValue().then((value) => value.endsWith("继续输入"))) {
          throw new Error("Concurrent Agent and human edits did not remain isolated.");
        }

        await rm(join(storyRoot, agentMutationPath));
        await page.getByTitle("刷新").click();
        await agentTreeFile.waitFor({ state: "detached", timeout: 10_000 });

        const mixedMarker = join(storyRoot, "short-drama.json");
        await writeFile(mixedMarker, '{"title":"mixed-workspace-smoke"}\n');
        await page.getByRole("button", { name: "刷新项目文件", exact: true }).click();
        const workbenchTabs = page.getByRole("tablist", { name: "创作工作台" });
        await workbenchTabs.waitFor({ state: "visible", timeout: 10_000 });
        const storyTab = workbenchTabs.getByRole("tab", { name: "小说", exact: true });
        const dramaTab = workbenchTabs.getByRole("tab", { name: "短剧", exact: true });
        await dramaTab.waitFor({ state: "visible", timeout: 10_000 });
        await storyTab.focus();
        await storyTab.press("ArrowRight");
        if (await dramaTab.getAttribute("aria-selected") !== "true" || !await dramaTab.evaluate((element) => document.activeElement === element)) {
          throw new Error("Workspace tabs did not support roving ArrowRight navigation.");
        }
        await dramaTab.press("ArrowLeft");
        if (await storyTab.getAttribute("aria-selected") !== "true" || !await storyTab.evaluate((element) => document.activeElement === element)) {
          throw new Error("Workspace tabs did not support roving ArrowLeft navigation.");
        }
        await rm(mixedMarker);
        await page.getByRole("button", { name: "刷新项目文件", exact: true }).click();
        await dramaTab.waitFor({ state: "visible", timeout: 10_000 });
        await dramaTab.click();
        await page.getByText("从第一集开始，让故事慢慢生长", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: "和 AI 讨论第一集", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await storyTab.click();
        await page.locator(".oh-story-kind").filter({ hasText: "小说" }).waitFor({ state: "visible", timeout: 10_000 });
        const diagnosticsButton = page.getByRole("button", { name: "自诊断", exact: true });
        await diagnosticsButton.waitFor({ state: "visible", timeout: 10_000 });
        await diagnosticsButton.click();
        const diagnosticsPanel = page.locator(".oh-diag-panel");
        await diagnosticsPanel.waitFor({ state: "visible", timeout: 10_000 });
        const diagnosticsMeta = diagnosticsPanel.locator(".oh-diag-meta");
        await diagnosticsMeta.filter({ hasText: "诊断于" }).waitFor({ state: "visible", timeout: 10_000 });
        for (const group of ["宿主", "运行时", "工作区", "数据", "凭据", "集成"]) {
          await diagnosticsPanel.getByRole("heading", { name: group, exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        }
        if (await diagnosticsPanel.locator(".oh-diag-error").count() > 0) {
          throw new Error(`Diagnostics panel rendered an error: ${await diagnosticsPanel.locator(".oh-diag-error").innerText()}`);
        }
        const p0Chip = await diagnosticsPanel.locator(".oh-diag-chip[data-kind='p0']").innerText();
        if (p0Chip !== "P0 0") {
          throw new Error(`Diagnostics panel reported a P0 in the packaged smoke: ${p0Chip}`);
        }
        const panelText = await diagnosticsPanel.innerText();
        if (panelText.includes(storyRoot) || panelText.includes(homedir())) {
          throw new Error("Diagnostics panel leaked an absolute workspace or home path.");
        }
        const metaBeforeRefresh = await diagnosticsMeta.innerText();
        await diagnosticsPanel.getByRole("button", { name: "刷新", exact: true }).click();
        await page.waitForFunction(
          ({ selector, before }) => document.querySelector(selector)?.textContent !== before,
          { selector: ".oh-diag-meta", before: metaBeforeRefresh },
          { timeout: 10_000 }
        );
        await diagnosticsButton.click();
        await diagnosticsPanel.waitFor({ state: "detached", timeout: 10_000 });
        const continuityButton = page.getByRole("button", { name: "驾驶舱", exact: true });
        await continuityButton.waitFor({ state: "visible", timeout: 10_000 });
        await continuityButton.click();
        const cockpitPanel = page.locator(".oh-diag-panel");
        await cockpitPanel.waitFor({ state: "visible", timeout: 10_000 });
        await cockpitPanel.getByRole("heading", { name: "今天", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await cockpitPanel.getByRole("heading", { name: "风险", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        if (await cockpitPanel.locator(".oh-diag-error").count() > 0) {
          throw new Error(`Continuity panel rendered an error: ${await cockpitPanel.locator(".oh-diag-error").innerText()}`);
        }
        const riskChips = cockpitPanel.getByRole("group", { name: "风险汇总" });
        if (!(await riskChips.innerText()).includes("P0 0")) {
          throw new Error(`Continuity panel reported a P0 in the packaged smoke: ${await riskChips.innerText()}`);
        }
        for (const action of ["刷新", "创建快照", "复制交接清单", "校验交接清单"]) {
          if (await cockpitPanel.getByRole("button", { name: action, exact: true }).count() !== 1) {
            throw new Error(`Continuity panel is missing the ${action} action.`);
          }
        }
        const cockpitText = await cockpitPanel.innerText();
        if (cockpitText.includes(storyRoot) || cockpitText.includes(homedir())) {
          throw new Error("Continuity panel leaked an absolute workspace or home path.");
        }
        await continuityButton.click();
        await cockpitPanel.waitFor({ state: "detached", timeout: 10_000 });
        const fleetButton = page.getByRole("button", { name: "书库总览", exact: true });
        await fleetButton.waitFor({ state: "visible", timeout: 10_000 });
        const fleetErrorsBefore = pageErrors.length;
        await fleetButton.click();
        const fleetPanel = page.locator(".oh-fleet-panel");
        await fleetPanel.waitFor({ state: "visible", timeout: 10_000 });
        const fleetSummary = fleetPanel.getByRole("group", { name: "书库汇总" });
        await fleetSummary.waitFor({ state: "visible", timeout: 20_000 });
        const fleetCard = fleetPanel.locator(".oh-fleet-card").first();
        await fleetCard.waitFor({ state: "visible", timeout: 20_000 });
        const fleetSummaryText = await fleetSummary.innerText();
        const fleetWorkspaceTotal = Number(/工作区 (\d+)/u.exec(fleetSummaryText)?.[1] ?? "0");
        if (!fleetSummaryText.includes("工作区") || fleetWorkspaceTotal < 1
          || await fleetPanel.locator(".oh-fleet-card").count() !== fleetWorkspaceTotal) {
          throw new Error(`Fleet panel missed workspace totals: ${JSON.stringify(fleetSummaryText)}`);
        }
        if (!(await fleetPanel.innerText()).includes(storyWorkspace.workspace.title)) {
          throw new Error("Fleet panel did not render the story workspace card.");
        }
        if (await fleetPanel.locator(".oh-fleet-error").count() > 0) {
          throw new Error(`Fleet panel rendered an error: ${await fleetPanel.locator(".oh-fleet-error").innerText()}`);
        }
        const fleetText = await fleetPanel.innerText();
        if (fleetText.includes(storyRoot) || fleetText.includes(homedir())) {
          throw new Error("Fleet panel leaked an absolute workspace or home path.");
        }
        if (pageErrors.length !== fleetErrorsBefore) {
          throw new Error(`Fleet panel raised browser errors: ${pageErrors.slice(fleetErrorsBefore).join("; ")}`);
        }
        await fleetButton.click();
        await fleetPanel.waitFor({ state: "detached", timeout: 10_000 });
        const consistencyButton = page.getByRole("button", { name: "一致性", exact: true });
        await consistencyButton.waitFor({ state: "visible", timeout: 10_000 });
        const consistencyErrorsBefore = pageErrors.length;
        await consistencyButton.click();
        const consistencyChapterBar = page.locator(".oh-consistency-chapter-bar");
        await consistencyChapterBar.waitFor({ state: "visible", timeout: 15_000 });
        await page.waitForFunction(
          () => document.querySelectorAll(".oh-consistency-chapter-bar select option").length >= 20,
          undefined,
          { timeout: 15_000 }
        );
        const consistencyChapterCount = await consistencyChapterBar.locator("select option").count();
        if (consistencyChapterCount < 20) {
          throw new Error(`Consistency panel listed ${String(consistencyChapterCount)} chapters.`);
        }
        const consistencyRoot = page.locator(".oh-diag-panel").filter({ has: consistencyChapterBar });
        const consistencyChips = consistencyRoot.getByRole("group", { name: "问题汇总" });
        await consistencyChips.waitFor({ state: "visible", timeout: 10_000 });
        if (await consistencyRoot.locator(".oh-diag-error").count() > 0) {
          throw new Error(`Consistency panel rendered an error: ${await consistencyRoot.locator(".oh-diag-error").innerText()}`);
        }
        const consistencyText = await consistencyRoot.innerText();
        if (consistencyText.includes(storyRoot) || consistencyText.includes(homedir())) {
          throw new Error("Consistency panel leaked an absolute workspace or home path.");
        }
        if (pageErrors.length !== consistencyErrorsBefore) {
          throw new Error(`Consistency panel raised browser errors: ${pageErrors.slice(consistencyErrorsBefore).join("; ")}`);
        }
        await consistencyButton.click();
        await consistencyChapterBar.waitFor({ state: "detached", timeout: 10_000 });
        const vaultButton = page.getByRole("button", { name: "保险库", exact: true });
        await vaultButton.waitFor({ state: "visible", timeout: 10_000 });
        await vaultButton.click();
        const vaultPanel = page.locator(".oh-vault-panel");
        await vaultPanel.waitFor({ state: "visible", timeout: 10_000 });
        if (!(await vaultPanel.innerText()).includes("DSH_MIAOWU_VAULT_ENABLED=1")) {
          throw new Error("Vault panel did not render the default-off guidance.");
        }
        if (await vaultPanel.getByRole("button", { name: "写入 / 更新", exact: true }).count() !== 0) {
          throw new Error("Vault panel exposed write controls while the vault is disabled.");
        }
        await vaultButton.click();
        await vaultPanel.waitFor({ state: "detached", timeout: 10_000 });
        // The audiobook panel is read-only here: it loads the overview, shows the
        // preflight and must not create a project or call TTS. The TTS key is set
        // in the Host environment, so the positive key chip is the only accepted
        // state — a "missing" chip would mean the env wiring broke. The chip text,
        // never the key value, reaches the page.
        const audiobookButton = page.getByRole("button", { name: "有声剧", exact: true });
        await audiobookButton.waitFor({ state: "visible", timeout: 10_000 });
        const audiobookErrorsBefore = pageErrors.length;
        await audiobookButton.click();
        const audiobookDrawer = page.getByRole("complementary", { name: "有声剧", exact: true });
        await audiobookDrawer.waitFor({ state: "visible", timeout: 10_000 });
        await audiobookDrawer.getByRole("heading", { name: "有声剧", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        const audiobookPreflight = audiobookDrawer.getByRole("group", { name: "有声剧预检" });
        await audiobookPreflight.waitFor({ state: "visible", timeout: 10_000 });
        const audiobookPreflightText = await audiobookPreflight.innerText();
        if (!audiobookPreflightText.includes("TTS 密钥已配置")) {
          throw new Error(`Audiobook panel did not report a configured TTS key: ${JSON.stringify(audiobookPreflightText)}`);
        }
        if (!/ffmpeg (?:就绪|未就绪)/u.test(audiobookPreflightText) || !/ffprobe (?:就绪|未就绪)/u.test(audiobookPreflightText)) {
          throw new Error(`Audiobook panel missed the ffmpeg/ffprobe preflight: ${JSON.stringify(audiobookPreflightText)}`);
        }
        if (await audiobookDrawer.locator(".oh-diag-error").count() > 0) {
          throw new Error(`Audiobook panel rendered an error: ${await audiobookDrawer.locator(".oh-diag-error").innerText()}`);
        }
        const audiobookText = await audiobookDrawer.innerText();
        if (audiobookText.includes(storyRoot) || audiobookText.includes(homedir())) {
          throw new Error("Audiobook panel leaked an absolute workspace/home path.");
        }
        // The markup is scanned too: a value that only reaches an attribute would
        // not show up in innerText.
        const audiobookMarkup = await audiobookDrawer.innerHTML();
        if (audiobookTtsNeedles.some((needle) => audiobookText.includes(needle) || audiobookMarkup.includes(needle))) {
          throw new Error("Audiobook panel leaked the TTS key.");
        }
        if (pageErrors.length !== audiobookErrorsBefore) {
          throw new Error(`Audiobook panel raised browser errors: ${pageErrors.slice(audiobookErrorsBefore).join("; ")}`);
        }
        await audiobookButton.click();
        await audiobookDrawer.waitFor({ state: "detached", timeout: 10_000 });
        // 拆书面板走两阶段:先在未摆「拆文库」的工程里验证空态引导,再把冒烟语料写进
        // 本脚本临时目录下的 story 工程(与上方其余 fixture 同一摆放机制,不触碰用户
        // 工作区),重开面板验证计数/命中渲染。面板挂载即自动跑一次增量解析,所以
        // 「打开面板→出现计数」本身就是解析管线的真实渲染路径。
        const analysisButton = page.getByRole("button", { name: "拆书结构化", exact: true });
        await analysisButton.waitFor({ state: "visible", timeout: 10_000 });
        const analysisErrorsBefore = pageErrors.length;
        await analysisButton.click();
        const analysisDrawer = page.getByRole("complementary", { name: "拆书结构化", exact: true });
        await analysisDrawer.waitFor({ state: "visible", timeout: 10_000 });
        const analysisParseButton = analysisDrawer.getByRole("button", { name: "解析（增量）", exact: true });
        const analysisForceButton = analysisDrawer.getByRole("button", { name: "强制全量", exact: true });
        const analysisExportButton = analysisDrawer.getByRole("button", { name: "导出 JSON", exact: true });
        for (const button of [analysisParseButton, analysisForceButton, analysisExportButton]) {
          await button.waitFor({ state: "visible", timeout: 10_000 });
        }
        const analysisSelect = analysisDrawer.getByRole("combobox", { name: "选择书", exact: true });
        // 空库:服务端对缺失「拆文库」返回空 books(lib/types.d.ts 的 stat 契约),面板
        // 挂载解析收敛为空态引导;「导出 JSON」因没有可导出的书保持禁用。
        const analysisEmptyState = analysisDrawer.locator(".oh-analysis-empty").filter({ hasText: "拆文库为空" });
        await analysisEmptyState.waitFor({ state: "visible", timeout: 15_000 });
        const analysisEmptyText = await analysisEmptyState.textContent();
        if (analysisEmptyText !== "拆文库为空——先用拆书技能生成 拆文库/<书名>/ 再解析") {
          throw new Error(`Analysis panel empty-library guidance drifted: ${JSON.stringify(analysisEmptyText)}`);
        }
        const analysisEmptyOptions = await analysisSelect.locator("option").allTextContents();
        if (analysisEmptyOptions.length !== 1 || analysisEmptyOptions[0] !== "（尚无解析结果）") {
          throw new Error(`Analysis panel book select is not empty before any parse: ${JSON.stringify(analysisEmptyOptions)}`);
        }
        if (await analysisExportButton.isDisabled() !== true) {
          throw new Error("Analysis panel enabled 导出 JSON without a parsed book.");
        }
        const analysisEmptyPanelText = await analysisDrawer.innerText();
        if (analysisEmptyPanelText.includes(storyRoot) || analysisEmptyPanelText.includes(homedir())) {
          throw new Error("Analysis panel leaked an absolute workspace or home path.");
        }
        if (pageErrors.length !== analysisErrorsBefore) {
          throw new Error(`Analysis panel raised browser errors: ${pageErrors.slice(analysisErrorsBefore).join("; ")}`);
        }
        await analysisButton.click();
        await analysisDrawer.waitFor({ state: "detached", timeout: 10_000 });
        // 有书阶段:语料落盘后重开面板,挂载自动解析拾取书目录;断言只锁「五类都有
        // 产出」与总/当前行渲染,不锁具体数字,避免解析器增强时冒烟跟着误报。
        await mkdir(join(storyRoot, "拆文库", analysisBookName), { recursive: true });
        await Promise.all(analysisFixtureDocs.map((doc) => writeFile(join(storyRoot, doc.path), doc.content)));
        const analysisFixtureErrorsBefore = pageErrors.length;
        await analysisButton.click();
        await analysisDrawer.waitFor({ state: "visible", timeout: 10_000 });
        const analysisCounts = analysisDrawer.locator(".oh-analysis-counts").filter({ hasText: "实体" });
        await analysisCounts.waitFor({ state: "visible", timeout: 15_000 });
        const analysisCountsMatch = /实体 (\d+) · 关系 (\d+) · 时间线 (\d+) · 伏笔 (\d+) · 场景 (\d+)/u.exec(await analysisCounts.first().innerText());
        if (analysisCountsMatch === null || analysisCountsMatch.slice(1).some((value) => Number(value) === 0)) {
          throw new Error(`Analysis panel did not render per-kind counts: ${JSON.stringify(await analysisCounts.first().innerText())}`);
        }
        await analysisSelect.locator("option").filter({ hasText: analysisBookName }).waitFor({ state: "attached", timeout: 15_000 });
        const analysisTotalLine = analysisDrawer.locator(".oh-analysis-counts").filter({ hasText: "共 " });
        await analysisTotalLine.waitFor({ state: "visible", timeout: 15_000 });
        if (!/共 \d+ 条，当前 \d+ 条/u.test(await analysisTotalLine.innerText())) {
          throw new Error(`Analysis panel did not render the hit total line: ${JSON.stringify(await analysisTotalLine.innerText())}`);
        }
        const analysisHitItems = analysisDrawer.locator(".oh-analysis-hits li");
        await analysisHitItems.first().waitFor({ state: "visible", timeout: 15_000 });
        if (await analysisHitItems.count() === 0) throw new Error("Analysis panel rendered no hits for the smoke book.");
        // 两个解析按钮各真实点击一次:POST 请求与响应落定 + busy 态收敛回空闲文案,
        // 挂载自动解析与按钮点击共享同一条 parse 管线。
        const analysisForceResponse = page.waitForResponse(
          (response) => response.url().includes("/oh-story/analysis/parse")
            && response.request().method() === "POST"
            && response.request().postData() === "{\"mode\":\"force\"}",
          { timeout: 15_000 }
        );
        await analysisForceButton.click();
        const forceParseResult = await analysisForceResponse;
        if (!forceParseResult.ok()) throw new Error(`Analysis panel force parse returned HTTP ${String(forceParseResult.status())}.`);
        await analysisParseButton.waitFor({ state: "visible", timeout: 15_000 });
        await analysisCounts.first().waitFor({ state: "visible", timeout: 15_000 });
        const analysisAutoResponse = page.waitForResponse(
          (response) => response.url().includes("/oh-story/analysis/parse")
            && response.request().method() === "POST"
            && response.request().postData() === null,
          { timeout: 15_000 }
        );
        await analysisParseButton.click();
        const autoParseResult = await analysisAutoResponse;
        if (!autoParseResult.ok()) throw new Error(`Analysis panel incremental parse returned HTTP ${String(autoParseResult.status())}.`);
        await analysisParseButton.waitFor({ state: "visible", timeout: 15_000 });
        await analysisCounts.first().waitFor({ state: "visible", timeout: 15_000 });
        // 健康语料的终态:无失败徽标、无孤儿/过期/失败告警。
        if (await analysisDrawer.locator(".oh-analysis-failures").count() !== 0) {
          throw new Error("Analysis panel rendered a failure badge for a healthy fixture book.");
        }
        if (await analysisDrawer.locator(".oh-analysis-notice").count() !== 0) {
          throw new Error(`Analysis panel rendered a notice for a healthy fixture book: ${JSON.stringify(await analysisDrawer.locator(".oh-analysis-notice").first().innerText())}`);
        }
        const analysisFixturePanelText = await analysisDrawer.innerText();
        if (analysisFixturePanelText.includes(storyRoot) || analysisFixturePanelText.includes(homedir())) {
          throw new Error("Analysis panel leaked an absolute workspace or home path.");
        }
        if (pageErrors.length !== analysisFixtureErrorsBefore) {
          throw new Error(`Analysis panel raised browser errors: ${pageErrors.slice(analysisFixtureErrorsBefore).join("; ")}`);
        }
        await analysisButton.click();
        await analysisDrawer.waitFor({ state: "detached", timeout: 10_000 });
      }
      await prepareDemoSurface(page);
      const previewTab = page.getByRole("tab", { name: "预览" });
      await previewTab.waitFor({ state: "visible", timeout: 10_000 });
      if (await page.getByRole("button", { name: "已保存", exact: true }).count() !== 0) throw new Error("Editor header still renders a redundant saved button.");
      if (await page.locator(".oh-story-meta").count() !== 0) throw new Error("Workbench still renders the redundant project meta row.");
      await selectFile(page, chapterPath);
      await page.getByRole("article", { name: `${chapterPath} 渲染预览` }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "story", 1);
      const sourceTab = page.getByRole("tab", { name: "源码", exact: true });
      await previewTab.focus();
      await previewTab.press("End");
      if (await sourceTab.getAttribute("aria-selected") !== "true" || !await sourceTab.evaluate((element) => document.activeElement === element)) {
        throw new Error("Editor tabs did not support End-key navigation.");
      }
      await sourceTab.press("Home");
      if (await previewTab.getAttribute("aria-selected") !== "true" || !await previewTab.evaluate((element) => document.activeElement === element)) {
        throw new Error("Editor tabs did not support Home-key navigation.");
      }
      await sourceTab.click();
      const chapterEditor = page.getByRole("textbox", { name: chapterPath });
      await chapterEditor.waitFor({ state: "visible", timeout: 10_000 });
      const editorPosition = await chapterEditor.evaluate((element) => {
        const textarea = element as HTMLTextAreaElement;
        textarea.focus();
        textarea.setSelectionRange(420, 438);
        textarea.scrollTop = 5_000;
        return { scrollTop: textarea.scrollTop, selectionStart: textarea.selectionStart, selectionEnd: textarea.selectionEnd };
      });
      await previewTab.click();
      await sourceTab.click();
      const restoredPosition = await chapterEditor.evaluate((element) => {
        const textarea = element as HTMLTextAreaElement;
        return {
          scrollTop: textarea.scrollTop,
          selectionStart: textarea.selectionStart,
          selectionEnd: textarea.selectionEnd
        };
      });
      if (Math.abs(restoredPosition.scrollTop - editorPosition.scrollTop) > 1
        || restoredPosition.selectionStart !== editorPosition.selectionStart
        || restoredPosition.selectionEnd !== editorPosition.selectionEnd) {
        throw new Error(`Editor preview/source toggle lost its position: ${JSON.stringify({ editorPosition, restoredPosition })}`);
      }
      const draftChapter = `${chapter.content}\n<!-- session draft smoke -->\n`;
      await chapterEditor.fill(draftChapter);
      await selectSession(page, dramaWorkspace.workspace.title, dramaSessionTitle);
      await selectSession(page, storyWorkspace.workspace.title, storySessionTitle);
      const restoredDraft = page.getByRole("textbox", { name: chapterPath });
      await restoredDraft.waitFor({ state: "visible", timeout: 10_000 });
      if (await restoredDraft.inputValue() !== draftChapter) {
        throw new Error("Switching DSH Sessions discarded the unsaved editor draft.");
      }
      const editedChapter = `${chapter.content}\n<!-- native DSH editor smoke -->\n`;
      await restoredDraft.fill(editedChapter);
      const saveButton = page.getByRole("button", { name: "保存", exact: true });
      const saveRequest = page.waitForResponse((response) => (
        response.request().method() === "PUT"
        && response.url() === chapterUrl
      ));
      await saveButton.click();
      const browserSaveResponse = await saveRequest;
      if (!browserSaveResponse.ok()) {
        throw new Error(`Browser editor save returned HTTP ${String(browserSaveResponse.status())}.`);
      }
      await saveButton.waitFor({ state: "hidden", timeout: 10_000 });
      const savedResponse = await dshFetch(chapterUrl);
      const savedChapter = await savedResponse.json() as { readonly content?: string; readonly version?: string };
      if (!savedResponse.ok || savedChapter.content !== editedChapter || savedChapter.version === undefined) {
        throw new Error(`Browser editor did not save through the versioned route: ${JSON.stringify(savedChapter)}`);
      }
      const restoredResponse = await dshFetch(chapterUrl, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: chapter.content, baseVersion: savedChapter.version })
      });
      if (!restoredResponse.ok) throw new Error(`Could not restore the editor smoke fixture: ${String(restoredResponse.status)}.`);

      await openGroup(page, "大纲");
      await selectFile(page, "大纲/细纲_第001章.md");
      await selectFile(page, chapterPath);
      await page.getByRole("tab", { name: "源码", exact: true }).click();
      const conflictEditor = page.getByRole("textbox", { name: chapterPath });
      await conflictEditor.waitFor({ state: "visible", timeout: 10_000 });
      if (await conflictEditor.inputValue() !== chapter.content) throw new Error("Editor did not reconcile the authoritative restored file.");
      await conflictEditor.fill(`${chapter.content}\n<!-- local conflict draft -->\n`);
      const conflictBaseResponse = await dshFetch(chapterUrl);
      const conflictBase = await conflictBaseResponse.json() as { readonly content?: string; readonly version?: string };
      if (!conflictBaseResponse.ok || conflictBase.content === undefined || conflictBase.version === undefined) throw new Error("Could not prepare browser conflict fixture.");
      const externalChapter = `${chapter.content}\n<!-- external conflict edit -->\n`;
      const externalResponse = await dshFetch(chapterUrl, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: externalChapter, baseVersion: conflictBase.version })
      });
      const external = await externalResponse.json() as { readonly version?: string };
      if (!externalResponse.ok || external.version === undefined) throw new Error("Could not stage the external browser conflict.");
      await page.getByTitle("刷新").click();
      const conflictAlert = page.getByRole("alert").filter({ hasText: chapterPath });
      await conflictAlert.waitFor({ state: "visible", timeout: 10_000 });
      await selectFile(page, "大纲/细纲_第001章.md");
      if (await page.getByRole("alert").count() !== 0) throw new Error("A file conflict leaked into a different editor tab.");
      await selectFile(page, chapterPath);
      await conflictAlert.waitFor({ state: "visible", timeout: 10_000 });
      await page.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
      await page.getByRole("tab", { name: "源码", exact: true }).click();
      if (await page.getByRole("textbox", { name: chapterPath }).inputValue() !== externalChapter) {
        throw new Error("Conflict resolution did not load the authoritative disk version.");
      }
      const conflictRestore = await dshFetch(chapterUrl, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: chapter.content, baseVersion: external.version })
      });
      if (!conflictRestore.ok) throw new Error("Could not restore the browser conflict fixture.");
      await previewTab.click();
      await openGroup(page, "大纲");
      await selectFile(page, "大纲/细纲_第001章.md");
      const outline = page.getByRole("article", { name: "大纲/细纲_第001章.md 渲染预览" });
      await outline.waitFor({ state: "visible", timeout: 10_000 });
      if (await outline.locator("h1, h2, h3").count() === 0 || await outline.locator("li").count() === 0) throw new Error("Markdown preview did not render the real outline structure.");
      await captureDemoFrame(page, "story", 2);
      await openGroup(page, "设定");
      await openFolder(page, "角色");
      await selectFile(page, "设定/角色/江晨.md");
      await page.getByRole("article", { name: "设定/角色/江晨.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "story", 3);
      await openGroup(page, "追踪");
      await selectFile(page, "追踪/_tracking-state.json");
      await page.getByRole("textbox", { name: "追踪/_tracking-state.json" }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "story", 4);

      await selectSession(page, storyWorkspace.workspace.title, gameSessionTitle);
      if (!useRealDeepSeek) await page.getByText("Game Studio 已就绪。", { exact: false }).waitFor({ state: "visible", timeout: 10_000 });
      const gameWorkbenchTabs = page.getByRole("tablist", { name: "创作工作台" });
      await gameWorkbenchTabs.getByRole("tab", { name: "游戏", exact: true }).click();
      const gameStudio = page.locator(".oh-game-studio");
      await gameStudio.waitFor({ state: "visible", timeout: 20_000 });
      const gameTabs = gameStudio.getByRole("tablist", { name: "游戏工作台", exact: true });
      await gameTabs.getByRole("tab", { name: "试玩", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      // Fork keeps the 质检 tab alongside upstream #104's canvas workbench; the third
      // label follows the selected project's source (workspace 项目文件 / example 说明).
      const gameTabLabels = await gameTabs.getByRole("tab").allTextContents();
      if (JSON.stringify(gameTabLabels) !== JSON.stringify(["试玩", "创作画布", "项目文件", "质检"])
        && JSON.stringify(gameTabLabels) !== JSON.stringify(["试玩", "创作画布", "说明", "质检"])
        || await gameTabs.getByRole("tab", { name: "质检", exact: true }).count() !== 1) {
        throw new Error(`Game Studio exposed unexpected workbench tabs: ${JSON.stringify(gameTabLabels)}`);
      }
      const projectSelect = page.getByRole("combobox", { name: "游戏项目" });
      await projectSelect.selectOption(`workspace:${generatedGameId}`);
      const generatedFrame = page.frameLocator('iframe[title="《DSH Game Studio Smoke》可试玩预览"]');
      const generatedPlay = generatedFrame.getByRole("button", { name: "试玩成功", exact: true });
      try { await generatedPlay.waitFor({ state: "visible", timeout: 20_000 }); }
      catch (error) {
        const iframe = page.locator('iframe[title="《DSH Game Studio Smoke》可试玩预览"]');
        const iframeCount = await iframe.count();
        const diagnostics = {
          project: await projectSelect.inputValue(),
          options: await projectSelect.locator("option").allTextContents(),
          studio: (await gameStudio.innerText()).slice(0, 2_000),
          iframeCount,
          iframeSrc: iframeCount === 0 ? undefined : await iframe.getAttribute("src"),
          iframeTitles: await page.locator("iframe").evaluateAll((frames) => frames.map((frame) => {
            const iframe = frame as HTMLIFrameElement;
            return { title: iframe.title, src: iframe.src };
          })),
          frames: page.frames().map((frame) => frame.url()),
          responses: gamePreviewResponses,
          pageErrors
        };
        throw new Error(`Generated workspace game was not playable: ${JSON.stringify(diagnostics)}`, { cause: error });
      }
      const generatedIframe = page.locator('iframe[title="《DSH Game Studio Smoke》可试玩预览"]');
      await generatedFrame.locator("#play:enabled").waitFor({ state: "visible", timeout: 10_000 });
      await generatedIframe.evaluate((element) => {
        element.setAttribute("data-e2e-instance", "generated-preserved");
        element.closest('[data-slot="conversation.session"]')?.setAttribute("data-e2e-anchor", "game-before-input");
        element.closest(".oh-story-split-surface")?.setAttribute("data-e2e-surface", "game-before-input");
      });
      const nativeGameChat = page.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface)').first();
      await nativeGameChat.waitFor({ state: "attached", timeout: 10_000 });
      await nativeGameChat.evaluate((element) => { element.setAttribute("data-game-native-smoke", "persistent"); });
      const closeGameChat = gameStudio.getByRole("button", { name: "收起原生 Chat", exact: true });
      await closeGameChat.click();
      await gameStudio.getByRole("button", { name: "展开原生 Chat", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      if (await nativeGameChat.getAttribute("data-game-native-smoke") !== "persistent"
        || await generatedIframe.getAttribute("data-e2e-instance") !== "generated-preserved") {
        throw new Error("Collapsing native Game Chat remounted Chat or the active game iframe.");
      }
      await gameStudio.getByRole("button", { name: "展开原生 Chat", exact: true }).click();
      await closeGameChat.waitFor({ state: "visible", timeout: 10_000 });
      const generatedInputState = async () => {
        const frame = page.frames().find((candidate) => candidate.url().includes("/oh-story/game-preview/workspace/"));
        const button = await generatedFrame.locator("#play").boundingBox();
        return {
          browserVersion: browser.version(),
          button,
          parentHit: button === null ? null : await page.evaluate(({ x, y, width, height }) => {
            const point = { x: x + width / 2, y: y + height / 2 };
            return {
              point,
              elements: document.elementsFromPoint(point.x, point.y).slice(0, 6).map((element) => ({
                tag: element.tagName, id: element.id, class: element.className,
                title: element.getAttribute("title"), bounds: element.getBoundingClientRect().toJSON()
              }))
            };
          }, button),
          project: await projectSelect.inputValue(),
          tabs: await gameTabs.getByRole("tab", { selected: true }).allTextContents(),
          anchors: await page.locator('[data-slot="conversation.session"]').evaluateAll((elements) => elements.map((element) => element.getAttribute("data-e2e-anchor"))),
          surfaces: await page.locator(".oh-story-split-surface").evaluateAll((elements) => elements.map((element) => element.getAttribute("data-e2e-surface"))),
          frames: await page.locator("iframe").evaluateAll((elements) => elements.map((element) => {
            const iframe = element as HTMLIFrameElement;
            return {
              src: iframe.src, marker: iframe.getAttribute("data-e2e-instance"), title: iframe.title,
              bounds: iframe.getBoundingClientRect().toJSON(), display: getComputedStyle(iframe).display
            };
          })),
          responses: gamePreviewResponses.slice(-12),
          inner: await frame?.evaluate(() => ({
            instance: document.body.dataset.fixtureInstance, clicks: document.body.dataset.clicks,
            readyState: document.readyState, text: document.querySelector("#play")?.textContent,
            disabled: document.querySelector<HTMLButtonElement>("#play")?.disabled
          }))
        };
      };
      let inputBeforeClick = await generatedInputState();
      const requireGeneratedInput = async (phase: string): Promise<void> => {
        try { await generatedFrame.getByRole("button", { name: "输入已验证", exact: true }).waitFor({ state: "visible", timeout: 10_000 }); }
        catch (error) {
          const after = await generatedInputState().then(
            (value) => ({ ok: true, value }),
            (diagnosticError) => ({ ok: false, error: String(diagnosticError) })
          );
          throw new Error(`Generated game input failed ${phase}: ${JSON.stringify({ error: String(error), before: inputBeforeClick, after, pageErrors })}`, { cause: error });
        }
      };
      await generatedPlay.click();
      await requireGeneratedInput("after initial click");

      const gameComposer = page.locator('[data-composer-seat] textarea, [data-composer-seat] [contenteditable="true"]').first();
      const protectedGameDraft = "先保留这段游戏讨论草稿";
      await gameComposer.fill(protectedGameDraft);
      if (await gameStudio.getByText(/试玩笔记|正在创作|看看创作画布|Oh Story/u).count() !== 0) {
        throw new Error("Game preview kept a removed notes entry or repeated heading.");
      }
      await mkdir(gameProductEvidenceDirectory, { recursive: true });
      await page.screenshot({ path: join(gameProductEvidenceDirectory, "game-preview.png"), animations: "disabled" });
      await gameTabs.getByRole("tab", { name: "项目文件", exact: true }).click();
      // Notes written by an earlier version stay on disk and open as an ordinary project file.
      // Fork's design panel (GameDesign) browses documents through the 项目文件 select.
      const existingNotesPath = `game-adaptations/${generatedGameId}/PLAYTEST_NOTES.md`;
      const gameDesignSelect = gameStudio.getByRole("combobox", { name: "项目文件", exact: true });
      await gameDesignSelect.selectOption(existingNotesPath);
      await gameStudio.getByText("第一次结算后，按钮反馈太弱。", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      const removedNotesRoute = await dshFetch(`${origin}/oh-story/game-notes?sessionId=${encodeURIComponent(gameSession.sessionId)}&project=${encodeURIComponent(generatedGame.root)}`);
      if (removedNotesRoute.status !== 404) throw new Error(`The removed playtest notes route still responds: ${String(removedNotesRoute.status)}.`);
      if (await readFile(join(generatedGameRoot, "PLAYTEST_NOTES.md"), "utf8") !== existingPlaytestNotes) throw new Error("Existing playtest notes on disk changed.");

      await gameTabs.getByRole("tab", { name: "创作画布", exact: true }).click();
      const gameCanvas = gameStudio.getByRole("application", { name: "游戏创作无限画布视野" });
      await gameCanvas.waitFor({ state: "visible", timeout: 10_000 });
      const gameCanvasNodes = gameCanvas.locator("article.oh-game-canvas-node");
      const gameBriefPath = `game-adaptations/${generatedGameId}/PRODUCT_BRIEF.md`;
      const gameBriefNode = gameCanvas.locator(`article.oh-game-canvas-node:has(button[data-document-path=${JSON.stringify(gameBriefPath)}])`);
      await gameBriefNode.waitFor({ state: "visible", timeout: 10_000 });
      if (await gameCanvasNodes.count() !== 7 || await gameCanvas.locator("article").filter({ hasText: /QA|verification\.json/u }).count() !== 0) {
        throw new Error("Game canvas did not project only the six real creator documents and current playable build.");
      }
      if (!/创作方向：DSH Game Studio Smoke/u.test(await gameBriefNode.getAttribute("aria-label") ?? "")) {
        throw new Error("Game canvas exposed the template filename instead of its creator-facing title.");
      }
      await page.screenshot({ path: join(gameProductEvidenceDirectory, "game-canvas.png"), animations: "disabled" });
      const briefLeft = await gameBriefNode.evaluate((element) => (element as HTMLElement).style.left);
      await gameBriefNode.press("Shift+ArrowRight");
      const movedBriefLeft = await gameBriefNode.evaluate((element) => (element as HTMLElement).style.left);
      if (briefLeft === movedBriefLeft) throw new Error("Keyboard canvas editing did not move the selected game document.");
      await gameBriefNode.getByRole("button", { name: "在 Chat 中继续", exact: true }).click();
      const retainedGameContext = page.getByRole("complementary", { name: "带到 Chat 的讨论内容", exact: true });
      await retainedGameContext.waitFor({ state: "visible", timeout: 10_000 });
      if (!await retainedGameContext.getByRole("button", { name: "复制讨论内容", exact: true }).isVisible()) throw new Error("The selected context was lost while preserving an existing Chat draft.");
      if (await gameComposer.evaluate((element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element.value : element.textContent ?? "") !== protectedGameDraft) {
        throw new Error("Taking a game document to Chat overwrote the creator's existing Composer draft.");
      }
      await retainedGameContext.getByRole("button", { name: "关闭讨论内容", exact: true }).click();
      await gameComposer.fill("");

      const assertActiveWorkbench = async (expected: string): Promise<void> => {
        await page.waitForFunction((mode) => document.querySelector("[data-conversation-scroll]")?.getAttribute("data-oh-story-workbench") === mode, expected);
        await page.evaluate(() => new Promise<void>((accept) => { requestAnimationFrame(() => { requestAnimationFrame(() => { accept(); }); }); }));
        const actual = await page.locator("[data-conversation-scroll]").getAttribute("data-oh-story-workbench");
        if (actual !== expected) throw new Error(`A hidden document workspace stole navigation: expected ${expected}, got ${String(actual)}`);
      };
      await gameTabs.getByRole("tab", { name: "项目文件", exact: true }).click();
      // Fork's design panel keeps the selected project file across workbench switches;
      // the browser editor save/conflict UI is covered by the story chapter flow above.
      const gameDesignPath = `game-adaptations/${generatedGameId}/design/GAME_DESIGN.md`;
      await gameDesignSelect.selectOption(gameDesignPath);
      await gameStudio.getByRole("heading", { name: "核心循环", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      for (const [mode, label] of [["story", "小说"], ["drama", "短剧"], ["video", "视频"]] as const) {
        await gameStudio.getByRole("tab", { name: label, exact: true }).click();
        await assertActiveWorkbench(mode);
        await page.getByRole("tablist", { name: "创作工作台", exact: true }).getByRole("tab", { name: "游戏", exact: true }).click();
        await assertActiveWorkbench("game");
        await gameTabs.getByRole("tab", { name: "项目文件", exact: true }).click();
        // GameDesign follows the global editor selection, so the select may legitimately
        // reset to another project file; it must stay inside the same project though.
        const designValue = await gameDesignSelect.inputValue();
        if (!designValue.startsWith(`game-adaptations/${generatedGameId}/`)) {
          throw new Error(`Game document selection left the project after visiting ${label}: ${JSON.stringify(designValue)}`);
        }
      }
      if (await readFile(join(storyRoot, gameDesignPath), "utf8") !== "# 玩法设计\n\n## 核心循环\n\n观察线索 → 做出选择 → 记录得失 → 回到街市。\n") {
        throw new Error("Game design document on disk changed while browsing the design panel.");
      }

      await gameTabs.getByRole("tab", { name: "试玩", exact: true }).click();
      if (await generatedIframe.getAttribute("data-e2e-instance") !== "generated-preserved") {
        throw new Error("Preview/Canvas/Document switching remounted the generated game iframe.");
      }
      await requireGeneratedInput("after Preview/Design restoration");
      const generatedBrowserFrame = page.frames().find((frame) => frame.url().includes("/oh-story/game-preview/workspace/"));
      if (generatedBrowserFrame === undefined) throw new Error("Generated workspace game frame was not attached.");
      const previewEscapeBlocked = await generatedBrowserFrame.evaluate(async (sessionId) => {
        try {
          await dshFetch(`/oh-story/workspace?sessionId=${encodeURIComponent(sessionId)}`);
          return false;
        } catch { return true; }
      }, gameSession.sessionId);
      if (!previewEscapeBlocked) throw new Error("Generated game CSP allowed access to the workspace API outside its preview asset prefix.");
      await projectSelect.selectOption(`workspace:${altGameId}`);
      if (!await projectSelect.inputValue().then((value) => value === `workspace:${altGameId}`)) {
        throw new Error("Game Studio did not select the second workspace game.");
      }
      await gameTabs.getByRole("tab", { name: "创作画布", exact: true }).click();
      const altBriefPath = `game-adaptations/${altGameId}/PRODUCT_BRIEF.md`;
      await gameCanvas.locator(`article.oh-game-canvas-node:has(button[data-document-path=${JSON.stringify(altBriefPath)}])`).waitFor({ state: "visible", timeout: 10_000 });
      if (await gameBriefNode.count() !== 0 || await gameCanvas.getByText("DSH Game Studio Smoke", { exact: false }).count() !== 0) {
        throw new Error("Switching game projects leaked generated-project documents or canvas state into the second game.");
      }
      await projectSelect.selectOption(`workspace:${generatedGameId}`);
      await gameTabs.getByRole("tab", { name: "创作画布", exact: true }).click();
      await gameBriefNode.waitFor({ state: "visible", timeout: 10_000 });
      if (await gameBriefNode.evaluate((element) => (element as HTMLElement).style.left) !== movedBriefLeft) {
        throw new Error("Returning to a workspace game lost its project-isolated canvas layout.");
      }
      await projectSelect.selectOption(`workspace:${altGameId}`);
      await gameTabs.getByRole("tab", { name: "试玩", exact: true }).click();
      const gameFrame = page.frameLocator(`iframe[title="《${altGameTitle}》可试玩预览"]`);
      const startGame = gameFrame.locator("#start:enabled");
      await startGame.waitFor({ state: "visible", timeout: 30_000 });
      const gameScroller = page.locator("[data-conversation-scroll]");
      const gameChat = page.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface)');
      const expandGameChat = gameStudio.getByRole("button", { name: "展开原生 Chat", exact: true });
      if (await expandGameChat.isVisible()) await expandGameChat.click();
      await gameStudio.getByRole("button", { name: "收起原生 Chat", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      const [studioBox, gameChatBox] = await Promise.all([gameStudio.boundingBox(), gameChat.boundingBox()]);
      if (studioBox === null || gameChatBox === null
        || await gameScroller.getAttribute("data-oh-story-workbench") !== "game"
        || studioBox.x + studioBox.width > gameChatBox.x + 1
        || studioBox.width <= gameChatBox.width) {
        throw new Error(`Game Studio did not render as preview-left/chat-right: ${JSON.stringify({ studioBox, gameChatBox })}`);
      }
      await prepareDemoSurface(page);
      await captureGameEvidence(page, "game-studio-title");
      await captureDemoFrame(page, "game", 1);
      await startGame.click();
      // A real game's quick-save goes through the sandboxed preview's localStorage.
      const gameOpening = gameFrame.locator("#text");
      await gameOpening.filter({ hasText: "第一幕" }).waitFor({ state: "visible", timeout: 10_000 });
      await gameFrame.getByRole("button", { name: "快存", exact: true }).click();
      await gameOpening.click();
      await gameOpening.click();
      await gameOpening.filter({ hasText: "第三幕" }).waitFor({ state: "visible", timeout: 10_000 });
      await gameFrame.getByRole("button", { name: "快读", exact: true }).click();
      await gameOpening.filter({ hasText: "第一幕" }).waitFor({ state: "visible", timeout: 10_000 });
      const gameIframe = page.locator(`iframe[title="《${altGameTitle}》可试玩预览"]`);
      await gameIframe.evaluate((element) => { element.setAttribute("data-e2e-instance", "alt-game-preserved"); });
      await captureGameEvidence(page, "game-studio-playable");
      await captureDemoFrame(page, "game", 2);
      await gameTabs.getByRole("tab", { name: "项目文件", exact: true }).click();
      // Fork's design panel selects the second project's own files (no leak from the first).
      const altDesignValue = await gameDesignSelect.inputValue();
      if (!altDesignValue.startsWith(`game-adaptations/${altGameId}/`)) {
        throw new Error(`Second game design panel left its project: ${JSON.stringify(altDesignValue)}`);
      }
      await captureGameEvidence(page, "game-studio-design");
      await captureDemoFrame(page, "game", 3);
      await gameTabs.getByRole("tab", { name: "试玩", exact: true }).click();
      if (await gameIframe.getAttribute("data-e2e-instance") !== "alt-game-preserved") {
        throw new Error("Preview/Design switching remounted the second game's iframe.");
      }
      await gameOpening.waitFor({ state: "visible", timeout: 10_000 });
      const fullscreenButton = gameStudio.getByRole("button", { name: "全屏试玩", exact: true });
      await fullscreenButton.click();
      await page.waitForFunction(() => document.fullscreenElement?.classList.contains("oh-game-preview-shell") === true);
      await page.evaluate(async () => { await document.exitFullscreen(); });
      await page.waitForFunction(() => document.fullscreenElement === null);
      if (!await fullscreenButton.evaluate((element) => document.activeElement === element)) {
        throw new Error("Exiting fullscreen did not restore focus to the fullscreen control.");
      }

      await page.setViewportSize({ width: 500, height: 900 });
      await page.waitForFunction(() => document.querySelector("[data-conversation-scroll]")?.getAttribute("data-oh-story-layout") === "compact");
      const compactGameTabs = page.getByRole("tablist", { name: "窄屏游戏工作台" });
      await compactGameTabs.waitFor({ state: "visible", timeout: 10_000 });
      const compactStudioTab = compactGameTabs.getByRole("tab", { name: "制作", exact: true });
      const compactChatTab = compactGameTabs.getByRole("tab", { name: "对话", exact: true });
      const compactAria = await Promise.all([compactStudioTab, compactChatTab].map(async (tab) => {
        const controlled = await tab.getAttribute("aria-controls");
        return controlled !== null && await page.locator(`[id=${JSON.stringify(controlled)}]`).getAttribute("role") === "tabpanel";
      }));
      const compactGameOverflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth);
      const compactGameBoxes = await Promise.all([
        gameStudio.boundingBox(),
        gameStudio.locator(".oh-game-toolbar").boundingBox(),
        projectSelect.boundingBox(),
        gameTabs.boundingBox(),
        compactGameTabs.boundingBox()
      ]);
      if (compactAria.some((value) => !value) || compactGameOverflow > 1 || compactGameBoxes.some((box) => box === null)
        || compactGameBoxes.some((box) => box !== null && (box.x < -1 || box.x + box.width > 501))) {
        throw new Error(`500px Game Studio clipped controls or broke its tab contract: ${JSON.stringify({ compactAria, compactGameOverflow, compactGameBoxes })}`);
      }
      if (await gameStudio.locator(".oh-game-chat-toggle").isVisible()) throw new Error("500px Game Studio repeated the 制作/对话 switch with a Chat button.");
      const [, compactGameToolbar, compactGameProject, compactGameViews] = compactGameBoxes;
      if (!compactGameToolbar || !compactGameProject || !compactGameViews || compactGameToolbar.height > 100 || Math.abs(compactGameProject.y + compactGameProject.height / 2 - compactGameViews.y - compactGameViews.height / 2) > 4) {
        throw new Error(`500px Game Studio stacked its project and view controls: ${JSON.stringify(compactGameBoxes)}`);
      }
      const compactGameModeTabs = gameStudio.getByRole("tablist", { name: "创作工作台" });
      const compactSwitcher = await compactGameTabs.boundingBox();
      const compactModes = await compactGameModeTabs.boundingBox();
      if (compactSwitcher === null || compactModes === null || compactModes.x + compactModes.width > compactSwitcher.x) throw new Error("500px workbench tabs ran under the 制作/对话 switch.");
      await compactChatTab.click();
      const composer = page.locator('[data-composer-seat] textarea, [data-composer-seat] [contenteditable="true"]').first();
      await composer.waitFor({ state: "visible", timeout: 10_000 });
      await composer.fill("窄屏对话草稿");
      if (!await composer.evaluate((element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element.value === "窄屏对话草稿" : element.textContent === "窄屏对话草稿")) {
        throw new Error("500px Game Studio Chat pane did not accept Composer input.");
      }
      await compactStudioTab.click();
      await gameStudio.waitFor({ state: "visible", timeout: 10_000 });
      await compactChatTab.click();
      if (!await composer.evaluate((element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element.value === "窄屏对话草稿" : element.textContent === "窄屏对话草稿")) {
        throw new Error("500px 制作/对话 switching lost the Composer draft.");
      }
      await composer.fill("");
      await compactStudioTab.click();
      await gameStudio.waitFor({ state: "visible", timeout: 10_000 });
      if (await gameIframe.getAttribute("data-e2e-instance") !== "alt-game-preserved"
        || await nativeGameChat.getAttribute("data-game-native-smoke") !== "persistent") {
        throw new Error("Compact Studio/Chat switching remounted the game iframe or native Chat.");
      }
      await gameOpening.waitFor({ state: "visible", timeout: 10_000 });
      await captureGameEvidence(page, "game-studio-compact");
      await page.screenshot({ path: join(gameProductEvidenceDirectory, "game-compact.png"), animations: "disabled" });
      await page.setViewportSize({ width: 1_440, height: 900 });
      await page.waitForFunction(() => document.querySelector("[data-conversation-scroll]")?.getAttribute("data-oh-story-layout") === "wide");
      await gameStudio.getByRole("tab", { name: "小说", exact: true }).click();
      await storyTree.waitFor({ state: "visible", timeout: 10_000 });
      await page.getByRole("tablist", { name: "创作工作台" }).getByRole("tab", { name: "游戏", exact: true }).click();
      await gameStudio.waitFor({ state: "visible", timeout: 10_000 });
      if (await gameIframe.getAttribute("data-e2e-instance") !== "alt-game-preserved"
        || await nativeGameChat.getAttribute("data-game-native-smoke") !== "persistent") {
        throw new Error("Novel/Game switching remounted the active game iframe or native Chat.");
      }
      await gameOpening.waitFor({ state: "visible", timeout: 10_000 });
      if (!useRealDeepSeek) {
        await projectSelect.selectOption(`workspace:${generatedGameId}`);
        await generatedFrame.getByRole("button", { name: "试玩成功", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await generatedFrame.locator("#play:enabled").waitFor({ state: "visible", timeout: 10_000 });
        // Selecting a different project intentionally creates a fresh iframe.
        // Diagnose this click against that instance, not the discarded first one.
        await generatedIframe.evaluate((element) => {
          element.setAttribute("data-e2e-instance", "generated-return-input");
          element.closest('[data-slot="conversation.session"]')?.setAttribute("data-e2e-anchor", "game-return-input");
          element.closest(".oh-story-split-surface")?.setAttribute("data-e2e-surface", "game-return-input");
        });
        inputBeforeClick = await generatedInputState();
        await generatedFrame.getByRole("button", { name: "试玩成功", exact: true }).click();
        await requireGeneratedInput("after returning from the second game");
        await generatedIframe.evaluate((element) => { element.setAttribute("data-e2e-instance", "new-build-preserved"); });
        inputBeforeClick = await generatedInputState();
        const beforeGameUpdate = (await sessionEvents(origin, gameSession.sessionId)).at(-1)?.seq ?? -1;
        await rpc(origin, "session/prompt", {
          request: {
            requestId: crypto.randomUUID(),
            sessionId: gameSession.sessionId,
            mode: "queue",
            content: [{ type: "text", text: gameUpdatePrompt }]
          }
        });
        await waitForCompletedTurn(origin, gameSession.sessionId, beforeGameUpdate);
        await page.getByText("新版本已就绪 · 由你决定何时载入", { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
        if (await generatedIframe.getAttribute("data-e2e-instance") !== "new-build-preserved") {
          throw new Error("A newly built preview silently remounted after the game iframe lost focus.");
        }
        await requireGeneratedInput("after pending build completion");
        await gameStudio.getByRole("button", { name: "载入新版本", exact: true }).click();
        await generatedFrame.getByRole("button", { name: "试玩成功", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        if (await generatedIframe.getAttribute("data-e2e-instance") !== null) {
          throw new Error("Explicit new-version loading did not replace the generated game iframe.");
        }
      }
      if (videoSession === undefined) {
        await gameStudio.getByRole("tab", { name: "视频", exact: true }).click();
      } else {
        await selectSession(page, storyWorkspace.workspace.title, videoSessionTitle);
        await page.getByRole("tablist", { name: "创作工作台" }).getByRole("tab", { name: "视频", exact: true }).click();
      }
      const videoStudio = page.locator(".oh-video-studio");
      await videoStudio.waitFor({ state: "visible", timeout: 10_000 });
      const videoProject = videoStudio.getByRole("combobox", { name: "视频项目", exact: true });
      if (await videoProject.inputValue() !== "smoke-recap" || await videoProject.locator("option").count() !== 2) {
        throw new Error("Video Studio did not discover the manifest-driven smoke project.");
      }
      const videoTabs = videoStudio.getByRole("tablist", { name: "视频工作台", exact: true });
      for (const label of ["预览", "创作画布", "文稿"]) {
        if (await videoTabs.getByRole("tab", { name: label, exact: true }).count() !== 1) throw new Error(`Video Studio missed ${label}.`);
      }
      const videoChatToggle = videoStudio.getByRole("button", { name: "Chat", exact: true });
      if (await videoChatToggle.getAttribute("aria-pressed") !== "false") throw new Error("Video Studio did not start with Chat collapsed.");
      const recapPlayer = videoStudio.locator(".oh-video-player-stage > video");
      await recapPlayer.waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForFunction(() => (document.querySelector(".oh-video-studio video") as HTMLVideoElement | null)?.readyState !== 0);
      if (await page.locator("[data-conversation-scroll]").getAttribute("data-oh-story-workbench") !== "video") throw new Error("Video Studio did not claim the native conversation layout.");
      await prepareDemoSurface(page);
      await captureDemoFrame(page, "video", 1);
      await mkdir(videoEvidenceDirectory, { recursive: true });
      await page.screenshot({ path: join(videoEvidenceDirectory, "video-preview.png"), animations: "disabled" });
      if (await videoStudio.getByText(/视频解说|段落概览|在画布里看故事|讨论这一段|边看画面|文稿用于定位|完整文稿|已载入/u).count() !== 0 || await videoStudio.locator(".oh-video-player-caption").count() !== 0) {
        throw new Error("Video preview kept a removed heading, information bar or explanatory line.");
      }
      for (const label of ["解说稿", "讨论当前画面", "全屏预览", "制作详情"]) {
        if (!await videoStudio.getByRole("button", { name: label, exact: true }).isVisible()) throw new Error(`Video preview lost its ${label} action.`);
      }
      if (!await videoStudio.getByRole("link", { name: "导出视频", exact: true }).isVisible()) throw new Error("Video preview lost its export action.");
      const scriptToggle = videoStudio.getByRole("button", { name: "解说稿", exact: true });
      const scriptPanel = videoStudio.getByRole("complementary", { name: "分段解说稿", exact: true });
      await scriptToggle.click();
      await scriptPanel.waitFor({ state: "hidden", timeout: 10_000 });
      await scriptToggle.click();
      await scriptPanel.waitFor({ state: "visible", timeout: 10_000 });
      const versionTabs = videoStudio.getByRole("tablist", { name: "预览版本", exact: true });
      for (const label of ["原片", "剪后画面", "成片"]) {
        if (await versionTabs.getByRole("tab", { name: label, exact: true }).count() !== 1) throw new Error(`Video Studio missed ${label}.`);
      }

      const videoSegment = videoStudio.locator("article.oh-video-script-segment[data-segment-id]").first();
      await videoSegment.waitFor({ state: "visible", timeout: 10_000 });
      if (!await videoSegment.getByText("视频工作台烟测", { exact: true }).isVisible()
        || !await videoSegment.getByText("输出 00:00–00:02", { exact: true }).isVisible()) {
        throw new Error("Video Studio did not project the authoritative narration onto the output clock.");
      }
      await videoSegment.getByRole("button", { name: "原片 00:02–00:04", exact: true }).click();
      await page.waitForFunction(() => {
        const element = document.querySelector(".oh-video-studio video") as HTMLVideoElement | null;
        return element !== null && element.readyState >= 2 && !element.seeking && element.paused && Math.abs(element.currentTime - 2) < 0.2;
      });
      if (await versionTabs.getByRole("tab", { name: "原片", exact: true }).getAttribute("aria-selected") !== "true") {
        throw new Error("Source-time navigation did not load the source preview.");
      }
      await videoStudio.locator(".oh-video-player-caption").getByText("核对 00:02–00:04", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      if (await videoStudio.getByRole("button", { name: "讨论这一段", exact: true }).count() !== 0 || await videoStudio.getByText("正在核对这段解说").count() !== 0) {
        throw new Error("Locating a segment brought back the removed current-segment bar.");
      }
      await videoSegment.locator("button.oh-video-segment-jump").click();
      await page.waitForFunction(() => {
        const element = document.querySelector(".oh-video-studio video") as HTMLVideoElement | null;
        return element !== null && element.readyState >= 2 && !element.seeking && element.paused && element.currentTime < 0.2;
      });
      if (await versionTabs.getByRole("tab", { name: "成片", exact: true }).getAttribute("aria-selected") !== "true") {
        throw new Error("Output-time navigation did not return to the final preview.");
      }

      await recapPlayer.evaluate((element) => {
        element.setAttribute("data-video-native-smoke", "tabs-preserved");
        const video = element as HTMLVideoElement; video.currentTime = 0.75; video.pause();
      });
      await page.waitForFunction(() => {
        const element = document.querySelector(".oh-video-player-stage > video") as HTMLVideoElement | null;
        return element !== null && element.readyState >= 2 && !element.seeking && Math.abs(element.currentTime - 0.75) < 0.2;
      });
      await videoTabs.getByRole("tab", { name: "创作画布", exact: true }).click();
      const videoCanvas = videoStudio.getByRole("application", { name: "视频创作无限画布视野" });
      await videoCanvas.waitFor({ state: "visible", timeout: 10_000 });
      const canvasPlayerState = {
        marker: await recapPlayer.getAttribute("data-video-native-smoke"),
        time: await recapPlayer.evaluate((element) => (element as HTMLVideoElement).currentTime),
        source: await recapPlayer.getAttribute("src")
      };
      if (canvasPlayerState.marker !== "tabs-preserved" || Math.abs(canvasPlayerState.time - 0.75) > 0.2) {
        throw new Error(`Preview/Canvas switching remounted or reset the video element: ${JSON.stringify(canvasPlayerState)}`);
      }
      const videoCanvasNodes = videoCanvas.locator("article.oh-game-canvas-node");
      if (await videoCanvasNodes.count() !== 4) throw new Error(`Video canvas did not project its four evidence-backed nodes: ${String(await videoCanvasNodes.count())}.`);
      const narrationNode = videoCanvasNodes.filter({ hasText: "解说第 1 段" });
      await narrationNode.waitFor({ state: "visible", timeout: 10_000 });
      const narrationNodeBox = await narrationNode.boundingBox();
      if (narrationNodeBox === null) throw new Error("Video narration node could not be dragged.");
      const narrationLeftBefore = await narrationNode.evaluate((element) => (element as HTMLElement).style.left);
      await page.mouse.move(narrationNodeBox.x + 24, narrationNodeBox.y + 24);
      await page.mouse.down();
      await page.mouse.move(narrationNodeBox.x + 104, narrationNodeBox.y + 64, { steps: 4 });
      await page.mouse.up();
      const narrationLeftAfter = await narrationNode.evaluate((element) => (element as HTMLElement).style.left);
      if (narrationLeftAfter === narrationLeftBefore) throw new Error("Pointer dragging did not move the video canvas node.");
      await captureDemoFrame(page, "video", 2);
      await page.screenshot({ path: join(videoEvidenceDirectory, "video-canvas.png"), animations: "disabled" });

      await videoProject.selectOption("smoke-recap-alt");
      await page.waitForFunction(() => (document.querySelector('.oh-video-studio select[aria-label="视频项目"]') as HTMLSelectElement | null)?.value === "smoke-recap-alt");
      const alternateNarrationNode = videoCanvas.locator("article.oh-game-canvas-node").filter({ hasText: "解说第 1 段" });
      await alternateNarrationNode.waitFor({ state: "visible", timeout: 10_000 });
      if (await alternateNarrationNode.evaluate((element) => (element as HTMLElement).style.left) === narrationLeftAfter) {
        throw new Error("Video canvas positions leaked into another project.");
      }
      await videoProject.selectOption("smoke-recap");
      await narrationNode.waitFor({ state: "visible", timeout: 10_000 });
      if (await narrationNode.evaluate((element) => (element as HTMLElement).style.left) !== narrationLeftAfter) {
        throw new Error("Video canvas did not restore the project's own node positions.");
      }
      // Changing projects deliberately remounts VideoWorkspace. Establish a new
      // baseline before checking that tabs within this project preserve its player.
      await recapPlayer.evaluate((element) => {
        element.setAttribute("data-video-native-smoke", "tabs-preserved");
        const video = element as HTMLVideoElement; video.currentTime = 0.75; video.pause();
      });
      await page.waitForFunction(() => {
        const element = document.querySelector(".oh-video-player-stage > video") as HTMLVideoElement | null;
        return element !== null && element.readyState >= 2 && !element.seeking && Math.abs(element.currentTime - 0.75) < 0.2;
      });

      await videoTabs.getByRole("tab", { name: "文稿", exact: true }).click();
      const videoDocuments = videoStudio.getByRole("navigation", { name: "视频创作文稿" });
      await videoDocuments.waitFor({ state: "visible", timeout: 10_000 });
      const documentPlayerState = {
        marker: await recapPlayer.getAttribute("data-video-native-smoke"),
        time: await recapPlayer.evaluate((element) => (element as HTMLVideoElement).currentTime),
        source: await recapPlayer.getAttribute("src")
      };
      if (documentPlayerState.marker !== "tabs-preserved" || Math.abs(documentPlayerState.time - 0.75) > 0.2) {
        throw new Error(`Preview/Canvas/Documents switching remounted or reset the video element: ${JSON.stringify(documentPlayerState)}`);
      }
      await videoDocuments.getByRole("button", { name: /^解说稿(?:\s*尚未保存)?$/u }).click();
      await videoStudio.getByRole("button", { name: "编辑解说", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      await page.screenshot({ path: join(videoEvidenceDirectory, "video-documents.png"), animations: "disabled" });
      await videoStudio.getByRole("button", { name: "编辑解说", exact: true }).click();
      const narrationEditor = videoStudio.getByRole("textbox", { name: "第 1 段解说", exact: true });
      await narrationEditor.waitFor({ state: "visible", timeout: 10_000 });
      const narrationPath = "video-recaps/smoke-recap/work/narration.json";
      const narrationFile = join(storyRoot, narrationPath);
      const originalNarrationContent = await readFile(narrationFile, "utf8");
      const originalNarration = JSON.parse(originalNarrationContent) as readonly Record<string, unknown>[];
      await narrationEditor.fill("视频工作台烟测改稿");
      for (const [mode, label] of [["story", "小说"], ["drama", "短剧"], ["game", "游戏"]] as const) {
        await videoStudio.getByRole("tab", { name: label, exact: true }).click();
        await assertActiveWorkbench(mode);
        await page.getByRole("tablist", { name: "创作工作台", exact: true }).getByRole("tab", { name: "视频", exact: true }).click();
        await assertActiveWorkbench("video");
        await videoTabs.getByRole("tab", { name: "文稿", exact: true }).click();
        await videoDocuments.getByRole("button", { name: /^解说稿(?:\s*尚未保存)?$/u }).click();
        if (!await narrationEditor.isVisible()) await videoStudio.getByRole("button", { name: "编辑解说", exact: true }).click();
        if (await narrationEditor.inputValue() !== "视频工作台烟测改稿") throw new Error(`Video document draft was lost after visiting ${label}.`);
      }
      await videoStudio.getByRole("button", { name: "保存文稿", exact: true }).click();
      await videoStudio.getByText("改稿草稿 · 尚未保存", { exact: true }).waitFor({ state: "detached", timeout: 10_000 });
      const savedNarration = JSON.parse(await readFile(narrationFile, "utf8")) as readonly Record<string, unknown>[];
      if (savedNarration[0]?.narration !== "视频工作台烟测改稿"
        || JSON.stringify({ ...savedNarration[0], narration: originalNarration[0]?.narration }) !== JSON.stringify(originalNarration[0])) {
        throw new Error(`Narration editing changed timing or metadata: ${JSON.stringify(savedNarration)}`);
      }

      const activeVideoSessionId = videoSession?.sessionId ?? gameSession.sessionId;
      const narrationUrl = `${origin}/oh-story/file?sessionId=${encodeURIComponent(activeVideoSessionId)}&path=${encodeURIComponent(narrationPath)}`;
      const narrationConflictBaseResponse = await dshFetch(narrationUrl);
      const narrationConflictBase = await narrationConflictBaseResponse.json() as { readonly content?: string; readonly version?: string };
      if (!narrationConflictBaseResponse.ok || narrationConflictBase.content === undefined || narrationConflictBase.version === undefined) throw new Error("Could not prepare video narration conflict fixture.");
      await narrationEditor.fill("本地视频冲突草稿");
      const externalNarration = JSON.parse(narrationConflictBase.content) as Record<string, unknown>[];
      externalNarration[0] = { ...externalNarration[0], narration: "磁盘并发视频改稿" };
      const externalNarrationContent = `${JSON.stringify(externalNarration, null, 2)}\n`;
      const externalNarrationResponse = await dshFetch(narrationUrl, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: externalNarrationContent, baseVersion: narrationConflictBase.version })
      });
      const externalNarrationPayload = await externalNarrationResponse.json() as { readonly version?: string };
      if (!externalNarrationResponse.ok || externalNarrationPayload.version === undefined) throw new Error("Could not stage a concurrent video narration update.");
      await videoStudio.getByRole("button", { name: "保存文稿", exact: true }).click();
      const narrationConflict = videoStudio.getByRole("alert").filter({ hasText: narrationPath });
      await narrationConflict.waitFor({ state: "visible", timeout: 10_000 });
      await narrationConflict.getByRole("button", { name: "使用磁盘版本", exact: true }).click();
      if (await narrationEditor.inputValue() !== "磁盘并发视频改稿") throw new Error("Narration conflict resolution did not load the authoritative disk version.");
      const externalNarrationRow = JSON.parse(await readFile(narrationFile, "utf8")) as readonly Record<string, unknown>[];
      if (JSON.stringify({ ...externalNarrationRow[0], narration: originalNarration[0]?.narration }) !== JSON.stringify(originalNarration[0])) {
        throw new Error("Concurrent narration update did not preserve unknown metadata.");
      }
      const restoreNarration = await dshFetch(narrationUrl, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: originalNarrationContent, baseVersion: externalNarrationPayload.version })
      });
      if (!restoreNarration.ok) throw new Error("Could not restore the video narration conflict fixture.");
      await captureDemoFrame(page, "video", 3);

      await videoTabs.getByRole("tab", { name: "预览", exact: true }).click();
      if (await recapPlayer.getAttribute("data-video-native-smoke") !== "tabs-preserved") throw new Error("Returning to Preview replaced the loaded video.");
      await videoChatToggle.click();
      const nativeVideoChat = page.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface)').first();
      await nativeVideoChat.waitFor({ state: "visible", timeout: 10_000 });
      const videoComposer = page.locator('[data-composer-seat] textarea, [data-composer-seat] [contenteditable="true"]').first();
      await videoComposer.fill("先保留这段视频讨论草稿");
      await videoChatToggle.click();
      await videoSegment.getByRole("button", { name: "讨论第 1 段", exact: true }).click();
      await nativeVideoChat.waitFor({ state: "visible", timeout: 10_000 });
      const retainedVideoDraft = await videoComposer.evaluate((element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element.value : element.textContent);
      if (retainedVideoDraft !== "先保留这段视频讨论草稿") throw new Error("Continuing a video segment in Chat overwrote the user's existing draft.");
      const retainedVideoContext = page.getByRole("complementary", { name: "带到 Chat 的讨论内容", exact: true });
      await retainedVideoContext.waitFor({ state: "visible", timeout: 10_000 });
      await retainedVideoContext.getByRole("button", { name: "关闭讨论内容", exact: true }).click();
      await videoComposer.fill("");
      await videoChatToggle.click();

      await recapPlayer.evaluate((element) => {
        element.setAttribute("data-video-native-smoke", "pending-preserved");
        const video = element as HTMLVideoElement; video.currentTime = 0.65; video.pause();
      });
      await page.waitForFunction(() => {
        const element = document.querySelector(".oh-video-player-stage > video") as HTMLVideoElement | null;
        return element !== null && element.readyState >= 2 && !element.seeking && Math.abs(element.currentTime - 0.65) < 0.2;
      });
      if (!useRealDeepSeek) {
        const assemblyUrl = `${origin}/oh-story/file?sessionId=${encodeURIComponent(activeVideoSessionId)}&path=${encodeURIComponent(videoUpdatePath)}`;
        const assemblyBaseResponse = await dshFetch(assemblyUrl);
        const assemblyBase = await assemblyBaseResponse.json() as { readonly content?: string; readonly version?: string };
        if (!assemblyBaseResponse.ok || assemblyBase.content === undefined || assemblyBase.version === undefined) throw new Error("Could not prepare the pending video version fixture.");
        const stagedAssemblyResponse = await dshFetch(assemblyUrl, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: assemblyBase.content.replace("recap_smoke.mp4", "recap_smoke_v2.mp4"), baseVersion: assemblyBase.version })
        });
        if (!stagedAssemblyResponse.ok) throw new Error(`Could not stage the pending video version: ${String(stagedAssemblyResponse.status)}.`);
        const beforeVideoUpdate = (await sessionEvents(origin, activeVideoSessionId)).at(-1)?.seq ?? -1;
        await rpc(origin, "session/prompt", {
          request: {
            requestId: crypto.randomUUID(), sessionId: activeVideoSessionId, mode: "queue",
            content: [{ type: "text", text: videoUpdatePrompt }]
          }
        });
        await waitForCompletedTurn(origin, activeVideoSessionId, beforeVideoUpdate);
        const tabAfterVideoUpdate = await videoTabs.getByRole("tab", { selected: true }).allTextContents();
        const playerAfterVideoUpdate = {
          marker: await recapPlayer.getAttribute("data-video-native-smoke"),
          time: await recapPlayer.evaluate((element) => (element as HTMLVideoElement).currentTime),
          source: await recapPlayer.getAttribute("src")
        };
        const updatedAssemblyResponse = await dshFetch(assemblyUrl);
        const updatedAssembly = await updatedAssemblyResponse.json() as { readonly content?: string };
        const updatedWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(activeVideoSessionId)}`);
        const updatedWorkspace = await updatedWorkspaceResponse.json() as { readonly videos?: readonly { readonly id: string; readonly previews: readonly { readonly role: string; readonly path: string }[] }[] };
        const updatedFinal = updatedWorkspace.videos?.find((item) => item.id === "smoke-recap")?.previews.find((item) => item.role === "final");
        if (!updatedAssemblyResponse.ok || !updatedAssembly.content?.includes("recap_smoke_v2.mp4")
          || !updatedWorkspaceResponse.ok || updatedFinal?.path !== "video-recaps/smoke-recap/outputs/recap_smoke_v2.mp4") {
          throw new Error(`Video update did not reach the authoritative project: ${JSON.stringify({ tabAfterVideoUpdate, playerAfterVideoUpdate, updatedAssembly, updatedFinal })}`);
        }
        if (JSON.stringify(tabAfterVideoUpdate) !== JSON.stringify(["预览"])) {
          throw new Error(`A video build preempted the active workspace tab: ${JSON.stringify({ tabAfterVideoUpdate, playerAfterVideoUpdate })}`);
        }
        await videoStudio.getByText("新版本已准备好", { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
        const oldVideoSource = await recapPlayer.getAttribute("src") ?? "";
        if (!oldVideoSource.includes("recap_smoke.mp4") || oldVideoSource.includes("recap_smoke_v2.mp4")
          || await recapPlayer.getAttribute("data-video-native-smoke") !== "pending-preserved"
          || Math.abs(await recapPlayer.evaluate((element) => (element as HTMLVideoElement).currentTime) - 0.65) > 0.2) {
          throw new Error("A pending video build replaced or reset the loaded player before explicit consent.");
        }
        await videoStudio.getByRole("button", { name: "载入新版本", exact: true }).click();
        await page.waitForFunction(() => ((document.querySelector(".oh-video-studio video") as HTMLVideoElement | null)?.src ?? "").includes("recap_smoke_v2.mp4"));
        if (await recapPlayer.getAttribute("data-video-native-smoke") !== null) throw new Error("Explicit video version loading did not replace the old player DOM.");
      }

      await recapPlayer.evaluate((element) => { element.setAttribute("data-video-native-smoke", "compact-preserved"); });
      await page.setViewportSize({ width: 500, height: 900 });
      await page.waitForFunction(() => document.querySelector("[data-conversation-scroll]")?.getAttribute("data-oh-story-layout") === "compact");
      const compactVideoTabs = page.getByRole("tablist", { name: "窄屏视频工作台" });
      await compactVideoTabs.waitFor({ state: "visible", timeout: 10_000 });
      const compactVideoStudioTab = compactVideoTabs.getByRole("tab", { name: "制作", exact: true });
      const compactVideoChatTab = compactVideoTabs.getByRole("tab", { name: "对话", exact: true });
      const compactVideoAria = await Promise.all([compactVideoStudioTab, compactVideoChatTab].map(async (tab) => {
        const controlled = await tab.getAttribute("aria-controls");
        return controlled !== null && await page.locator(`[id=${JSON.stringify(controlled)}]`).getAttribute("role") === "tabpanel";
      }));
      const compactVideoOverflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth);
      const compactVideoBoxes = await Promise.all([videoStudio.boundingBox(), videoStudio.locator(".oh-video-toolbar").boundingBox(), videoProject.boundingBox(), videoTabs.boundingBox(), compactVideoTabs.boundingBox()]);
      if (compactVideoAria.some((value) => !value) || compactVideoOverflow > 1 || compactVideoBoxes.some((box) => box === null)
        || compactVideoBoxes.some((box) => box !== null && (box.x < -1 || box.x + box.width > 501))) {
        throw new Error(`500px Video Studio clipped controls or broke its tab contract: ${JSON.stringify({ compactVideoAria, compactVideoOverflow, compactVideoBoxes })}`);
      }
      if (await videoChatToggle.isVisible()) throw new Error("500px Video Studio repeated the 制作/对话 switch with a Chat button.");
      const [, compactVideoToolbar, compactVideoProject, compactVideoViews] = compactVideoBoxes;
      if (!compactVideoToolbar || !compactVideoProject || !compactVideoViews || compactVideoToolbar.height > 110 || Math.abs(compactVideoProject.y + compactVideoProject.height / 2 - compactVideoViews.y - compactVideoViews.height / 2) > 4) {
        throw new Error(`500px Video Studio stacked its project and view controls: ${JSON.stringify(compactVideoBoxes)}`);
      }
      await page.screenshot({ path: join(videoEvidenceDirectory, "video-compact.png"), animations: "disabled" });
      await compactVideoStudioTab.focus();
      await compactVideoStudioTab.press("ArrowRight");
      await videoComposer.waitFor({ state: "visible", timeout: 10_000 });
      await videoComposer.fill("窄屏视频对话草稿");
      await compactVideoChatTab.press("ArrowLeft");
      await videoStudio.waitFor({ state: "visible", timeout: 10_000 });
      await compactVideoStudioTab.press("ArrowRight");
      if (await videoComposer.evaluate((element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element.value : element.textContent) !== "窄屏视频对话草稿") {
        throw new Error("500px 制作/对话 switching lost the video Composer draft.");
      }
      await videoComposer.fill("");
      await compactVideoChatTab.press("ArrowLeft");
      await videoStudio.waitFor({ state: "visible", timeout: 10_000 });
      if (await recapPlayer.getAttribute("data-video-native-smoke") !== "compact-preserved") throw new Error("Compact Video Studio/Chat switching remounted the video player.");
      await page.setViewportSize({ width: 1_440, height: 900 });
      await page.waitForFunction(() => document.querySelector("[data-conversation-scroll]")?.getAttribute("data-oh-story-layout") === "wide");
      await videoTabs.getByRole("tab", { name: "预览", exact: true }).click();
      if (await videoChatToggle.getAttribute("aria-pressed") !== "true") await videoChatToggle.click();
      await videoComposer.waitFor({ state: "visible", timeout: 10_000 });
      const chatOpenScriptToggle = videoStudio.getByRole("button", { name: "解说稿", exact: true });
      if (!await chatOpenScriptToggle.isVisible() || await videoStudio.getByRole("complementary", { name: "分段解说稿", exact: true }).isVisible()) {
        throw new Error("Opening native Chat did not collapse the script panel while keeping its toggle.");
      }
      await page.screenshot({ path: join(videoEvidenceDirectory, "video-chat-open.png"), animations: "disabled" });
      await videoChatToggle.click();

      await videoStudio.getByRole("button", { name: "制作详情", exact: true }).click();
      const videoDetails = page.getByRole("dialog", { name: "视频制作详情" });
      await videoDetails.waitFor({ state: "visible", timeout: 10_000 });
      await videoDetails.locator("summary").filter({ hasText: "运行环境" }).click();
      await videoDetails.getByLabel("视频运行环境").getByText(/^Python /u).waitFor({ state: "visible", timeout: 10_000 });
      await videoDetails.getByRole("combobox", { name: "制作记录", exact: true }).selectOption("video-recaps/smoke-recap/work/recap_run_manifest.json");
      await videoDetails.getByText('"edit_mode": "cut"', { exact: false }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "video", 4);
      await videoDetails.getByRole("button", { name: "关闭", exact: true }).click();
      await videoStudio.getByRole("tab", { name: "小说", exact: true }).click();
      await storyTree.waitFor({ state: "visible", timeout: 10_000 });

      await selectSession(page, dramaWorkspace.workspace.title, dramaSessionTitle);
      // Reading drama files with a real model does not select a UI workbench.
      await page.getByRole("tablist", { name: "创作工作台" }).getByRole("tab", { name: "短剧", exact: true }).click();
      const dramaWorkbenchTabs = page.getByRole("tablist", { name: "创作工作台" });
      await dramaWorkbenchTabs.waitFor({ state: "visible", timeout: 10_000 });
      if (await dramaWorkbenchTabs.getByRole("tab", { name: "短剧", exact: true }).getAttribute("aria-selected") !== "true"
        || await dramaWorkbenchTabs.getByRole("tab", { name: "小说", exact: true }).count() !== 1
        || await dramaWorkbenchTabs.getByRole("tab", { name: "游戏", exact: true }).count() !== 1
        || await dramaWorkbenchTabs.getByRole("tab", { name: "视频", exact: true }).count() !== 1) {
        throw new Error("Drama workspace did not expose all four persistent creation workbenches.");
      }
      const dramaWorkspaceTabs = page.getByRole("tablist", { name: "短剧工作区" });
      const productionTabs = page.getByRole("tablist", { name: "短剧生产视图" });
      const episodeSelector = page.getByRole("combobox", { name: "选择短剧剧集" });
      const dramaSurface = page.locator('.oh-story-split-surface[data-workbench="drama"]');
      const dramaTreeShell = dramaSurface.locator(".oh-story-tree");
      const dramaScroller = page.locator('[data-conversation-scroll][data-oh-story-workbench="drama"]');
      const nativeDramaChat = page.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface)').first();
      await productionTabs.waitFor({ state: "visible", timeout: 10_000 });
      await dramaScroller.waitFor({ state: "attached", timeout: 10_000 });
      await nativeDramaChat.waitFor({ state: "attached", timeout: 10_000 });
      await nativeDramaChat.evaluate((element) => { element.dataset.nativeSmokeMount = "persistent"; });
      if (!useRealDeepSeek && await page.getByRole("button", { name: "镜头清单", exact: true }).getAttribute("aria-pressed") !== "true") {
        throw new Error("The explicit Agent focus_target intent did not open its requested shot-list auxiliary view.");
      }
      if (!useRealDeepSeek && await page.locator(".oh-story-shot-card").filter({ hasText: productionIntentArgs.targetId }).first().getAttribute("data-selected") === null) {
        throw new Error("Agent production intent did not focus the requested semantic shot target.");
      }
      await dramaWorkspaceTabs.getByRole("tab", { name: "制作", exact: true }).click();
      const closedCanvasBox = await page.locator(".oh-story-production").boundingBox();
      if (await dramaWorkspaceTabs.getByRole("tab", { name: "制作", exact: true }).getAttribute("aria-selected") !== "true"
        || await episodeSelector.inputValue() !== "剧集/EP001"
        || await dramaTreeShell.getAttribute("aria-hidden") !== "true"
        || await page.getByRole("button", { name: "展开项目文稿", exact: true }).getAttribute("aria-expanded") !== "false"
        || await page.getByRole("button", { name: "展开原生 Chat", exact: true }).getAttribute("aria-expanded") !== "false"
        || await productionTabs.getByRole("tab").allTextContents().then((labels) => JSON.stringify(labels) !== JSON.stringify(["画布", "素材", "生成记录", "成片", "串播"]))
        || await productionTabs.getByRole("tab", { name: "画布", exact: true }).getAttribute("aria-selected") !== "true"
        || await page.locator(".oh-story-canvas article").count() < 12
        || await page.locator(".oh-story-canvas img.oh-story-media-preview").count() < 1
        || await page.locator(".oh-story-canvas video.oh-story-media-preview").count() < 1
        || closedCanvasBox === null) {
        throw new Error("Drama did not open on the real episode canvas with files and native Chat collapsed.");
      }
      await captureDramaEvidence(page, "01-default-canvas");
      await episodeSelector.selectOption("剧集/EP002");
      await page.locator('.oh-story-canvas article[title="来源条目：SHOT-EP002-001"]').waitFor({ state: "visible", timeout: 10_000 });
      if (await page.locator(".oh-story-canvas .oh-story-media-preview").count() !== 0) {
        throw new Error("The episode selector leaked EP001 media into the EP002 canvas.");
      }
      await episodeSelector.selectOption("剧集/EP001");
      await page.locator('.oh-story-canvas article[title="来源条目：SHOT-EP001-001"]').waitFor({ state: "visible", timeout: 10_000 });

      await page.getByRole("button", { name: "展开原生 Chat", exact: true }).click();
      const openedCanvasBox = await page.locator(".oh-story-production").boundingBox();
      if (openedCanvasBox === null || closedCanvasBox.width <= openedCanvasBox.width
        || await nativeDramaChat.getAttribute("data-native-smoke-mount") !== "persistent") {
        throw new Error(`Collapsing native Chat did not preserve its DOM while giving canvas more room: ${JSON.stringify({ closedCanvasBox, openedCanvasBox })}`);
      }
      const dramaComposer = page.locator('[data-composer-seat] textarea, [data-composer-seat] [contenteditable="true"]').first();
      await dramaComposer.waitFor({ state: "visible", timeout: 10_000 });
      const protectedChatDraft = "保留这段创作草稿，不要让画布操作覆盖";
      await dramaComposer.fill(protectedChatDraft);
      await page.getByRole("button", { name: "收起原生 Chat", exact: true }).click();
      // The explicit Agent focus may have panned to shot 008; frame the canvas
      // before selecting its first story card rather than trying to scroll it.
      await page.getByRole("button", { name: "适应", exact: true }).click();
      await page.locator(".oh-story-canvas article").first().click();
      await page.getByRole("button", { name: "在 Chat 中继续", exact: true }).click();
      await page.getByRole("button", { name: "收起原生 Chat", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      const preservedChatDraft = await dramaComposer.evaluate((element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element.value : element.textContent ?? "");
      if (await nativeDramaChat.getAttribute("data-native-smoke-mount") !== "persistent"
        || preservedChatDraft !== protectedChatDraft) {
        throw new Error("Continuing from canvas remounted native Chat or overwrote its existing draft.");
      }
      await captureDramaEvidence(page, "02-chat-expanded");
      await dramaComposer.fill("");

      await page.getByRole("button", { name: "展开项目文稿", exact: true }).click();
      const dramaTree = page.getByRole("navigation", { name: "短剧项目文件" });
      await dramaTree.waitFor({ state: "visible", timeout: 10_000 });
      await selectFile(page, "剧集/EP001/剧本.md");
      if (await dramaWorkspaceTabs.getByRole("tab", { name: "文稿", exact: true }).getAttribute("aria-selected") !== "true") {
        throw new Error("Opening a drama file did not switch from canvas to the document workspace.");
      }
      await episodeSelector.selectOption("剧集/EP002");
      await page.locator('.oh-story-canvas article[title="来源条目：SHOT-EP002-001"]').waitFor({ state: "visible", timeout: 10_000 });
      if (await page.locator(".oh-story-editor-path").getAttribute("title") !== "剧集/EP001/剧本.md") {
        throw new Error("Selecting an episode replaced the independently selected document.");
      }
      await episodeSelector.selectOption("剧集/EP001");
      await dramaWorkspaceTabs.getByRole("tab", { name: "文稿", exact: true }).click();
      await page.getByRole("tab", { name: "预览", exact: true }).click();
      await page.getByRole("article", { name: "剧集/EP001/剧本.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await page.getByText(dramaPrompt, { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
      if (!useRealDeepSeek) await page.getByText(dramaReply, { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      if (await page.getByText("This turn failed", { exact: false }).isVisible()) throw new Error("Drama Chat contains a failed turn.");
      if (!useRealDeepSeek) {
        const scroller = page.locator("[data-conversation-scroll]");
        await scroller.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
          // 程序化赋值的 scroll 事件是异步派发,与紧随的渲染存在竞态;真实用户
          // 滚动的事件里人就在底部。同步补发一次,让"贴底认领"不依赖派发时机。
          element.dispatchEvent(new Event("scroll", { bubbles: true }));
        });
        // A long answer read to the end must stay readable across a resize. The
        // seat overlaps the Chat column, so a reader carried out of the tail by a
        // reflow does not merely lose the bottom — the lines land behind the
        // Composer (#26).
        await rpc(origin, "session/prompt", { request: { requestId: crypto.randomUUID(), sessionId: dramaSession.sessionId, mode: "queue", content: [{ type: "text", text: longReplyPrompt }] } });
        await page.getByText(longReplyTail, { exact: false }).last().waitFor({ state: "visible", timeout: 30_000 });
        for (const size of [{ width: 1_440, height: 900 }, { width: 1_000, height: 900 }, { width: 1_200, height: 640 }, { width: 600, height: 800 }, { width: 1_440, height: 900 }]) {
          await page.setViewportSize(size);
          await page.waitForTimeout(400);
          const tail = await page.evaluate((marker) => {
            const scroll = Array.from(document.querySelectorAll<HTMLElement>("[data-conversation-scroll]"))
              .find((element) => element.dataset.ohStoryWorkbench === "drama" && element.getBoundingClientRect().width > 0);
            const seat = scroll === undefined
              ? undefined
              : Array.from(scroll.children).find((element): element is HTMLElement => element instanceof HTMLElement && element.hasAttribute("data-composer-seat"));
            const flow = scroll?.querySelector<HTMLElement>("[data-chat-flow]:not([data-step-process-content])");
            if (scroll === undefined || seat === undefined || flow == null) return { found: false };
            const marked = Array.from(flow.querySelectorAll<HTMLElement>("*"))
              .find((element) => element.children.length === 0 && (element.textContent ?? "").includes(marker));
            if (marked === undefined) return { found: false };
            const tailBox = marked.getBoundingClientRect();
            const seatBox = seat.getBoundingClientRect();
            return {
              found: true,
              coveredBySeat: tailBox.bottom > seatBox.top + 1,
              belowViewport: tailBox.bottom > scroll.getBoundingClientRect().bottom + 1,
              clearance: Number.parseFloat(getComputedStyle(flow).paddingBottom) - seatBox.height,
              distanceFromBottom: scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight
            };
          }, longReplyTail);
          if (!tail.found || tail.coveredBySeat === true || tail.belowViewport === true || (tail.clearance ?? 0) < 15) {
            throw new Error(`Long answer lost its tail at ${String(size.width)}x${String(size.height)}: ${JSON.stringify(tail)}`);
          }
        }
        // The creator columns are separate scroll regions: scrolling the Chat
        // flow must not drag the tree/editor along. With a tall conversation the
        // grid row outgrows the viewport, so an unclamped pane would be stretched
        // to the content height and its leaves' sticky would lose all travel.
        const columnAnchor = await page.evaluate(() => {
          const scroll = Array.from(document.querySelectorAll<HTMLElement>("[data-conversation-scroll]"))
            .find((element) => element.dataset.ohStoryWorkbench === "drama" && element.getBoundingClientRect().width > 0);
          if (scroll === undefined) return undefined;
          const pane = scroll.querySelector<HTMLElement>("[data-oh-split-pane]");
          const editor = scroll.querySelector<HTMLElement>(".oh-story-editor");
          // Named inner functions get esbuild's __name helper injected, which
          // does not exist inside page.evaluate — read the tops inline instead.
          const before = {
            pane: pane?.getBoundingClientRect().top,
            editor: editor?.getBoundingClientRect().top
          };
          scroll.scrollTop = Math.max(0, Math.round(scroll.scrollHeight * 0.35));
          const after = {
            pane: pane?.getBoundingClientRect().top,
            editor: editor?.getBoundingClientRect().top
          };
          return { before, after };
        });
        if (columnAnchor === undefined
          || Math.abs((columnAnchor.after.pane ?? -9999) - (columnAnchor.before.pane ?? -9998)) > 2
          || Math.abs((columnAnchor.after.editor ?? -9999) - (columnAnchor.before.editor ?? -9998)) > 2) {
          throw new Error(`Scrolling the chat dragged the creator columns along: ${JSON.stringify(columnAnchor)}`);
        }
        // The same carry must not become a leash: a reader who scrolled up to
        // re-read stays where they put themselves when the layout changes.
        const held = await page.evaluate(() => {
          const scroll = Array.from(document.querySelectorAll<HTMLElement>("[data-conversation-scroll]"))
            .find((element) => element.dataset.ohStoryWorkbench === "drama" && element.getBoundingClientRect().width > 0);
          if (scroll === undefined) return undefined;
          scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: -600, bubbles: true }));
          scroll.scrollTop = Math.max(0, scroll.scrollTop - 600);
          return Math.round(scroll.scrollTop);
        });
        await page.setViewportSize({ width: 1_200, height: 820 });
        await page.waitForTimeout(400);
        const stillHeld = await page.evaluate(() => {
          const scroll = Array.from(document.querySelectorAll<HTMLElement>("[data-conversation-scroll]"))
            .find((element) => element.dataset.ohStoryWorkbench === "drama" && element.getBoundingClientRect().width > 0);
          return scroll === undefined ? undefined : { top: Math.round(scroll.scrollTop), fromBottom: Math.round(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight) };
        });
        if (held === undefined || stillHeld === undefined || stillHeld.fromBottom < 100) {
          throw new Error(`Resize dragged a reader back to the tail: ${JSON.stringify({ held, stillHeld })}`);
        }
        await page.setViewportSize({ width: 1_440, height: 900 });
        await page.waitForTimeout(300);
        // DSH 0.1.7 keeps a reader who scrolled up where they are when a new Turn starts (only a
        // Composer submission returns to the tail), so come back down the way that reader would
        // before checking what the streaming Todo covers.
        await page.evaluate(() => {
          const scroll = Array.from(document.querySelectorAll<HTMLElement>("[data-conversation-scroll]"))
            .find((element) => element.dataset.ohStoryWorkbench === "drama" && element.getBoundingClientRect().width > 0);
          if (scroll === undefined) return;
          scroll.dispatchEvent(new WheelEvent("wheel", { deltaY: 100_000, bubbles: true }));
          scroll.scrollTop = scroll.scrollHeight;
        });
        await page.waitForTimeout(200);
        await rpc(origin, "session/prompt", { request: { requestId: crypto.randomUUID(), sessionId: dramaSession.sessionId, mode: "queue", content: [{ type: "text", text: todoLayoutPrompt }] } });
        const todo = page.locator('[data-testid="todo-panel"]');
        await todo.waitFor({ state: "visible", timeout: 30_000 });
        await todo.getByRole("button").click();
        await todo.locator("li").last().waitFor({ state: "attached", timeout: 20_000 });
        const measureTodoLayout = () => page.evaluate((rowSelector) => {
          const scroller = Array.from(document.querySelectorAll<HTMLElement>("[data-conversation-scroll]"))
            .find((element) => element.dataset.ohStoryWorkbench === "drama" && element.getBoundingClientRect().width > 0);
          const flow = scroller?.querySelector<HTMLElement>("[data-chat-flow]:not([data-step-process-content])");
          const seat = scroller === undefined
            ? undefined
            : Array.from(scroller.children).find((element): element is HTMLElement => element instanceof HTMLElement && element.hasAttribute("data-composer-seat"));
          // DSH may retain hidden/folding rows or auxiliary nodes at the end.
          // Measure the final rendered row in this flow, including its running status.
          const tail = flow === null || flow === undefined ? undefined : Array.from(
            flow.querySelectorAll<HTMLElement>(rowSelector)
          ).filter((element) => element.closest("[data-chat-flow]") === flow
            && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0).at(-1);
          if (!(tail instanceof HTMLElement) || seat === undefined || flow === null || flow === undefined || scroller === undefined) {
            return { ready: false, scroller: scroller !== undefined, flow: flow !== null && flow !== undefined, seat: seat !== undefined, tail: tail?.tagName };
          }
          const tailBox = tail.getBoundingClientRect();
          const seatBox = seat.getBoundingClientRect();
          const scrollBox = scroller.getBoundingClientRect();
          const clearance = Number.parseFloat(getComputedStyle(flow).paddingBottom);
          return {
            ready: clearance >= seatBox.height + 15
              && tailBox.top >= scrollBox.top - 1 && tailBox.bottom <= seatBox.top + 1
              && tailBox.bottom <= scrollBox.bottom + 1,
            clearance,
            seatHeight: Math.round(seatBox.height),
            seatTop: Math.round(seatBox.top),
            tailTop: Math.round(tailBox.top),
            tailBottom: Math.round(tailBox.bottom),
            viewportTop: Math.round(scrollBox.top),
            viewportBottom: Math.round(scrollBox.bottom),
            tailFlowKey: tail.getAttribute("data-chat-flow-key"),
            tail: `${tail.tagName}.${tail.className}`,
            fromBottom: Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight)
          };
        }, CHAT_FLOW_ROW_SELECTOR);
        let todoLayout = await measureTodoLayout();
        for (const deadline = Date.now() + 10_000; !todoLayout.ready && Date.now() < deadline;) {
          await page.waitForTimeout(100);
          todoLayout = await measureTodoLayout();
        }
        if (!todoLayout.ready) throw new Error(`Streaming Todo left the Chat tail behind the Composer: ${JSON.stringify(todoLayout)}`);
      }
      await prepareDemoSurface(page);
      await selectFile(page, "剧集/EP001/剧本.md");
      await page.getByRole("article", { name: "剧集/EP001/剧本.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "drama", 1);
      await selectFile(page, "剧集/EP001/视觉设定.md");
      await page.getByRole("article", { name: "剧集/EP001/视觉设定.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "drama", 2);
      await selectFile(page, "剧集/EP001/图片提示词.md");
      await page.getByRole("article", { name: "剧集/EP001/图片提示词.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await selectFile(page, "剧集/EP001/分镜.md");
      await page.getByRole("article", { name: "剧集/EP001/分镜.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "drama", 3);
      const productionTab = page.getByRole("tab", { name: "生产", exact: true });
      await productionTab.click();
      await productionTabs.waitFor({ state: "visible", timeout: 10_000 });
      await page.getByRole("button", { name: "镜头清单", exact: true }).click();
      if (await page.locator(".oh-story-shot-card").count() !== 22
        || await page.locator(".oh-story-shot-card img.oh-story-media-preview").count() < 1
        || await page.locator(".oh-story-shot-card video.oh-story-media-preview").count() < 1
        || await productionTabs.getByRole("tab").allTextContents().then((labels) => JSON.stringify(labels) !== JSON.stringify(["画布", "素材", "生成记录", "成片", "串播"]))) {
        throw new Error("Production shot board did not project the creator-first documents and DSH workspace media.");
      }
      // Bring the lazy first keyframe into view and await decode before measuring, so this asserts
      // fixture realism independently of whichever canvas or shot selection preceded this board visit.
      const keyframePreview = page.locator(".oh-story-shot-card img.oh-story-media-preview").first();
      await keyframePreview.scrollIntoViewIfNeeded();
      await keyframePreview.evaluate(async (element) => {
        const image = element as HTMLImageElement;
        if (!image.complete || image.naturalWidth === 0) await image.decode();
      });
      const keyframeMetadata = await keyframePreview.evaluate((element) => ({
        width: (element as HTMLImageElement).naturalWidth,
        height: (element as HTMLImageElement).naturalHeight
      }));
      const videoPreview = page.locator(".oh-story-shot-card video.oh-story-media-preview").first();
      const videoMetadata = await videoPreview.evaluate(async (element) => {
        const video = element as HTMLVideoElement;
        if (video.readyState === 0) await new Promise<void>((accept, reject) => {
          video.addEventListener("loadedmetadata", () => { accept(); }, { once: true });
          video.addEventListener("error", () => { reject(new Error("mock video metadata failed to load")); }, { once: true });
        });
        return { width: video.videoWidth, height: video.videoHeight, duration: video.duration };
      });
      if (keyframeMetadata.width < 500 || keyframeMetadata.height < 900
        || videoMetadata.width < 500 || videoMetadata.height < 900 || videoMetadata.duration < 4) {
        throw new Error(`Production mock media was not realistic: ${JSON.stringify({ keyframeMetadata, videoMetadata })}`);
      }
      // 001 卡两个真实图片版本 + 可能随 demo fixtures 带入的配音/成片版本(2026-09 起媒体库收录 audio)。
      // 影像主预览仍优先 image/video;此处按版本条内的图片预览个数断言(下界 2),音频/视频版本不参与计数。
      const firstShotImages = page.locator(".oh-story-shot-card").first().locator(".oh-story-version-strip img.oh-story-media-preview");
      if (await firstShotImages.count() < 2) throw new Error("Production image versions were not grouped under their shot.");
      const firstShotVersionButtons = page.locator(".oh-story-shot-card").first().locator(".oh-story-version-strip").getByRole("button");
      await firstShotVersionButtons.first().click();
      if (await firstShotVersionButtons.first().getAttribute("data-selected") === null) throw new Error("Production version selection did not update the Session projection.");
      await page.locator(".oh-story-shot-card").first().locator("h3").click();
      await productionTabs.getByRole("tab", { name: "素材", exact: true }).click();
      if (await page.locator(".oh-story-asset-card").count() < 6) throw new Error("Production asset board omitted creator-facing assets.");
      // demo fixtures 自带配音/成片/交付示例媒体(2026-09 起),生产库已收录 audio——
      // 媒体库从"恰好三个 smoke 产物"放宽为"至少包含三个 smoke 产物",逐条断言由下方过滤完成。
      if (await page.locator(".oh-story-media-library-grid > article").count() < 3) {
        throw new Error("Project media library did not expose the realistic workspace results.");
      }
      const reusableReference = page.locator(".oh-story-media-library-grid > article").filter({ hasText: productionMediaPath })
        .getByRole("button", { name: /^(?:设为|取消) 攥紧的茶杯 的参考$/u });
      await reusableReference.click();
      await page.waitForTimeout(100);
      if (await reusableReference.getAttribute("aria-pressed") !== "true") throw new Error("Project media could not be attached as an explicit shot reference.");
      await page.locator(".oh-story-media-library").scrollIntoViewIfNeeded();
      await productionTabs.getByRole("tab", { name: "成片", exact: true }).click();
      if (await page.locator(".oh-story-sequence > ol > li").count() !== 22
        || await page.locator(".oh-story-sequence-summary").getByText("20 个阻塞项", { exact: true }).count() !== 1
        || await page.locator(".oh-story-sequence-issues li").count() !== 4
        || await page.getByRole("button", { name: "合成成片", exact: true }).isEnabled()) {
        throw new Error("Production sequence did not expose shot order and missing-media blockers.");
      }
      const explicitStillPath = "交付/EP001/IMG-ZHOUBOSEN-SHEET-select-smoke.png";
      await mkdir(dirname(join(dramaRoot, explicitStillPath)), { recursive: true });
      await cp(keyframeV2MediaFixture, join(dramaRoot, explicitStillPath));
      await page.getByRole("button", { name: "刷新", exact: true }).click();
      const stillSelector = page.getByRole("combobox", { name: "选择 攥紧的茶杯 成片素材", exact: true });
      const stillOption = stillSelector.getByRole("option", { name: /周薄森角色板 · 静帧/u });
      await stillOption.waitFor({ state: "attached", timeout: 10_000 });
      const stillVersionId = await stillOption.getAttribute("value");
      if (stillVersionId === null) throw new Error("Sequence did not expose the same-episode delivery IMG source.");
      await stillSelector.selectOption(stillVersionId);
      const selectedStill = page.locator(".oh-story-sequence > ol > li").first().locator("img");
      if (new URL((await selectedStill.getAttribute("src")) ?? "", origin).searchParams.get("path") !== explicitStillPath) {
        throw new Error("Explicit IMG composition source did not replace its automatic shot keyframe.");
      }
      await page.getByRole("button", { name: "下移 攥紧的茶杯", exact: true }).click();
      if (await page.locator(".oh-story-sequence > ol > li strong").first().getAttribute("title") !== "SHOT-EP001-002") {
        throw new Error("Production sequence did not apply an explicit shot reorder.");
      }
      await page.getByRole("button", { name: "上移 攥紧的茶杯", exact: true }).click();
      await productionTabs.getByRole("tab", { name: "画布", exact: true }).click();
      if (await page.locator(".oh-story-canvas article").count() < 12 || await page.locator(".oh-story-canvas path").count() < 8) {
        throw new Error("Production canvas omitted creator-document relationships.");
      }
      const firstCanvasNode = page.locator(".oh-story-canvas article").first();
      const leftBeforeKeyboardMove = Number.parseFloat(await firstCanvasNode.evaluate((element) => getComputedStyle(element).left));
      await firstCanvasNode.focus();
      await firstCanvasNode.press("ArrowRight");
      const leftAfterKeyboardMove = Number.parseFloat(await firstCanvasNode.evaluate((element) => getComputedStyle(element).left));
      if (leftAfterKeyboardMove !== leftBeforeKeyboardMove + 10) {
        throw new Error("Production canvas did not expose keyboard-operable Session layout controls.");
      }
      const canvasViewport = page.locator(".oh-story-canvas-viewport");
      const canvasWorld = page.locator(".oh-story-canvas");
      const canvasBox = await canvasViewport.boundingBox();
      if (canvasBox === null) throw new Error("Production canvas viewport is not laid out.");
      const canvasTransform = () => canvasWorld.evaluate((element) => (element as HTMLElement).style.transform);
      const canvasCorner = await canvasViewport.evaluate((element) => {
        const box = element.getBoundingClientRect();
        for (let y = box.bottom - 24; y > box.top + 24; y -= 24) {
          for (let x = box.right - 24; x > box.left + 24; x -= 24) {
            if (document.elementFromPoint(x, y) === element) return { x, y };
          }
        }
        throw new Error("Production canvas has no empty background to pan from.");
      });
      const transformBeforePan = await canvasTransform();
      await page.mouse.move(canvasCorner.x, canvasCorner.y);
      await page.mouse.down();
      await page.mouse.move(canvasCorner.x - 240, canvasCorner.y - 160, { steps: 8 });
      await page.mouse.up();
      const transformAfterPan = await canvasTransform();
      if (transformAfterPan === transformBeforePan || Number.parseFloat(await firstCanvasNode.evaluate((element) => getComputedStyle(element).left)) !== leftAfterKeyboardMove) {
        throw new Error(`Dragging the canvas background did not pan the view independently of node layout: ${transformBeforePan} -> ${transformAfterPan}`);
      }
      const zoomLabel = page.locator(".oh-story-canvas-controls span");
      const zoomBeforeWheel = await zoomLabel.textContent();
      await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
      await page.mouse.wheel(0, -240);
      await page.waitForFunction((before) => document.querySelector(".oh-story-canvas-controls span")?.textContent !== before, zoomBeforeWheel, { timeout: 5_000 });
      await page.getByRole("button", { name: "适应", exact: true }).click();
      const framedNodes = await page.locator(".oh-story-canvas article").evaluateAll((elements, box) => elements.every((element) => {
        const rect = element.getBoundingClientRect();
        return rect.left >= box.x - 1 && rect.right <= box.x + box.width + 1;
      }), canvasBox);
      if (!framedNodes) throw new Error("Canvas fit did not frame every node after panning and zooming.");
      await page.getByRole("button", { name: "镜头清单", exact: true }).click();
      await page.locator(".oh-story-shot-card").first().getByRole("button", { name: "周薄森角色板", exact: true }).click();
      await page.getByRole("textbox", { name: "剧集/EP001/图片提示词.md" }).waitFor({ state: "visible", timeout: 10_000 });
      await selectFile(page, "剧集/EP001/分镜.md");
      await productionTab.click();
      await page.locator(".oh-story-shot-card").first().waitFor({ state: "visible", timeout: 10_000 });
      if (!useRealDeepSeek) {
        const beforeShotOne = (await sessionEvents(origin, dramaSession.sessionId)).at(-1)?.seq ?? -1;
        await page.getByRole("button", { name: "收起原生 Chat", exact: true }).click();
        await productionTabs.getByRole("tab", { name: "画布", exact: true }).click();
        await page.getByRole("button", { name: "适应", exact: true }).click();
        const firstShotCanvasNode = page.locator('.oh-story-canvas article[title="来源条目：SHOT-EP001-001"]');
        await firstShotCanvasNode.getByRole("button", { name: "准备关键帧", exact: true }).click();
        await firstShotCanvasNode.locator(".oh-story-canvas-node-meta").getByText("等待确认", { exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: "收起原生 Chat", exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        let preparedCanvasFocus: { readonly selected: boolean; readonly node: Awaited<ReturnType<Locator["boundingBox"]>>; readonly viewport: Awaited<ReturnType<Locator["boundingBox"]>> } = {
          selected: false,
          node: null,
          viewport: null
        };
        for (const deadline = Date.now() + 5_000; Date.now() < deadline;) {
          const [selected, node, viewport] = await Promise.all([
            firstShotCanvasNode.getAttribute("aria-pressed").then((value) => value === "true"),
            firstShotCanvasNode.boundingBox(),
            canvasViewport.boundingBox()
          ]);
          preparedCanvasFocus = { selected, node, viewport };
          if (selected && node !== null && viewport !== null
            && node.x >= viewport.x - 1 && node.y >= viewport.y - 1
            && node.x + node.width <= viewport.x + viewport.width + 1
            && node.y + node.height <= viewport.y + viewport.height + 1) break;
          await page.waitForTimeout(100);
        }
        const preparedNode = preparedCanvasFocus.node;
        const preparedViewport = preparedCanvasFocus.viewport;
        if (await productionTabs.getByRole("tab", { name: "画布", exact: true }).getAttribute("aria-selected") !== "true"
          || await nativeDramaChat.getAttribute("data-native-smoke-mount") !== "persistent"
          || !preparedCanvasFocus.selected || preparedNode === null || preparedViewport === null
          || preparedNode.x < preparedViewport.x - 1 || preparedNode.y < preparedViewport.y - 1
          || preparedNode.x + preparedNode.width > preparedViewport.x + preparedViewport.width + 1
          || preparedNode.y + preparedNode.height > preparedViewport.y + preparedViewport.height + 1) {
          throw new Error(`Preparing production did not keep its selected shot visible on canvas while reopening the same native Chat DOM: ${JSON.stringify(preparedCanvasFocus)}`);
        }
        await productionTabs.getByRole("tab", { name: "生成记录", exact: true }).click();
        await page.locator(".oh-story-task-board article").first().waitFor({ state: "visible", timeout: 10_000 });
        await page.locator('[data-slot="conversation.session"]').getByText("/short-drama-produce", { exact: false }).last()
          .waitFor({ state: "visible", timeout: 20_000 });
        await page.getByText("等待确认", { exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        await waitForCompletedTurn(origin, dramaSession.sessionId, beforeShotOne);

        const taskFor = (targetId: string) => page.locator(".oh-story-task-board article").filter({ hasText: targetId }).first();
        const shotCards = page.locator(".oh-story-shot-card");

        const beforeShotTwo = (await sessionEvents(origin, dramaSession.sessionId)).at(-1)?.seq ?? -1;
        await page.getByRole("button", { name: "镜头清单", exact: true }).click();
        await shotCards.nth(1).getByRole("button", { name: "准备关键帧", exact: true }).click();
        const runningQueueRemovalTask = taskFor("SHOT-EP001-002");
        await runningQueueRemovalTask.getByRole("button", { name: "停止当前生成", exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: "镜头清单", exact: true }).click();
        await shotCards.nth(2).getByRole("button", { name: "准备关键帧", exact: true }).click();
        const removedQueuedTask = taskFor("SHOT-EP001-003");
        const removeQueuedButton = removedQueuedTask.getByRole("button", { name: "从生成队列移除", exact: true });
        await removeQueuedButton.waitFor({ state: "visible", timeout: 10_000 });
        await removeQueuedButton.click();
        await removedQueuedTask.getByText("已取消", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await runningQueueRemovalTask.getByText("等待确认", { exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        // Business confirmation state is not a host Turn-completion barrier.
        await waitForCompletedTurn(origin, dramaSession.sessionId, beforeShotTwo);

        const productionRequestsBeforeCancel = mockDeepSeek?.requests.filter((request) => request === "production").length ?? 0;
        await page.getByRole("button", { name: "镜头清单", exact: true }).click();
        await shotCards.nth(3).getByRole("button", { name: "准备关键帧", exact: true }).click();
        const canceledRunningTask = taskFor("SHOT-EP001-004");
        await canceledRunningTask.getByRole("button", { name: "停止当前生成", exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: "镜头清单", exact: true }).click();
        await shotCards.nth(4).getByRole("button", { name: "准备关键帧", exact: true }).click();
        const preservedQueuedTask = taskFor("SHOT-EP001-005");
        await preservedQueuedTask.getByRole("button", { name: "从生成队列移除", exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        await canceledRunningTask.getByRole("button", { name: "停止当前生成", exact: true }).click();
        await canceledRunningTask.getByText("已取消", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        await preservedQueuedTask.getByText("生成队列", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        const preservedQueueRemove = preservedQueuedTask.getByRole("button", { name: "从生成队列移除", exact: true });
        await preservedQueueRemove.waitFor({ state: "visible", timeout: 10_000 });
        const productionRequestsAfterCancel = mockDeepSeek?.requests.filter((request) => request === "production").length ?? 0;
        if (productionRequestsAfterCancel !== productionRequestsBeforeCancel + 1) {
          throw new Error(`Canceling the current DSH Turn unexpectedly dropped or executed the preserved queued task (production requests ${String(productionRequestsBeforeCancel)} → ${String(productionRequestsAfterCancel)}).`);
        }
        await preservedQueueRemove.click();
        await preservedQueuedTask.getByText("已取消", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });

        await page.getByRole("button", { name: "镜头清单", exact: true }).click();
        await page.getByRole("button", { name: "准备批量视频", exact: true }).click();
        const batchTask = taskFor("BATCH-VIDEOS");
        await batchTask.getByRole("button", { name: "停止当前生成", exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        const batchJobId = await batchTask.getAttribute("data-job-id");
        if (batchJobId === null) throw new Error("Batch production task did not expose its stable projection id.");
        const partialBatchOutput = `剧集/EP001/制作成果/SHOT-EP001-003/SHOT-EP001-003-${batchJobId}.mp4`;
        await mkdir(dirname(join(dramaRoot, partialBatchOutput)), { recursive: true });
        await cp(videoMediaFixture, join(dramaRoot, partialBatchOutput));
        const partialWorkspaceResponse = await dshFetch(`${origin}/oh-story/workspace?sessionId=${encodeURIComponent(dramaSession.sessionId)}`);
        const partialWorkspace = await partialWorkspaceResponse.json() as { readonly files?: readonly { readonly path: string }[] };
        if (!partialWorkspaceResponse.ok || !partialWorkspace.files?.some((file) => file.path === partialBatchOutput)) {
          throw new Error(`Partial batch output was not visible through the Agent FileSystem: ${JSON.stringify({ batchJobId, partialBatchOutput, partialWorkspace })}`);
        }
        await page.getByRole("button", { name: "刷新", exact: true }).click();
        try {
          await batchTask.getByText("1/22 项成果", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        } catch (error) {
          const batchTaskCount = await batchTask.count();
          const productionSummary = page.locator(".oh-story-production-summary");
          const productionSummaryCount = await productionSummary.count();
          const main = page.locator("main");
          const mainCount = await main.count();
          const diagnostic = {
            batchJobId,
            partialBatchOutput,
            batchTaskCount,
            taskText: batchTaskCount === 0 ? undefined : await batchTask.innerText(),
            shotThreeVersions: await page.locator(".oh-story-version-strip[aria-label^='SHOT-EP001-003']").count(),
            productionSummary: productionSummaryCount === 0 ? undefined : await productionSummary.textContent(),
            selectedTabs: await page.getByRole("tab", { selected: true }).allTextContents(),
            mainText: mainCount === 0 ? undefined : (await main.innerText()).slice(0, 4_000),
            pageErrors
          };
          throw new Error(`Partial batch output did not reconcile in the Browser projection: ${JSON.stringify(diagnostic)}`, { cause: error });
        }
        await batchTask.getByText("DSH Turn 已结束，已发现 1/22 项成果；请刷新核对剩余输出。", { exact: true })
          .waitFor({ state: "visible", timeout: 15_000 });

        // Fill all videos; the explicitly selected delivery IMG must still win
        // over shot one's new video and dispatch a genuine mixed sequence.
        const readyVideoPaths = Array.from({ length: 22 }, (_, index) => {
          const shotId = `SHOT-EP001-${String(index + 1).padStart(3, "0")}`;
          return `剧集/EP001/制作成果/${shotId}/${shotId}-ready-smoke.mp4`;
        });
        await Promise.all(readyVideoPaths.map(async (path) => {
          await mkdir(dirname(join(dramaRoot, path)), { recursive: true });
          await cp(videoMediaFixture, join(dramaRoot, path));
        }));
        await page.getByRole("button", { name: "刷新", exact: true }).click();
        await productionTabs.getByRole("tab", { name: "成片", exact: true }).click();
        await page.getByText("已可合成", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
        const composeButton = page.getByRole("button", { name: "合成成片", exact: true });
        if (!await composeButton.isEnabled()) throw new Error("A complete mixed sequence still blocked composition.");
        const sequenceRows = page.locator(".oh-story-sequence > ol > li");
        if (await sequenceRows.first().locator("img").count() !== 1 || await sequenceRows.nth(1).locator("video").count() !== 1) {
          throw new Error("Mixed composition did not preview its actual image and video source types.");
        }
        if (new URL((await sequenceRows.first().locator("img").getAttribute("src")) ?? "", origin).searchParams.get("path") !== explicitStillPath) {
          throw new Error("A new video silently replaced the creator's explicit static IMG source.");
        }
        await page.getByRole("button", { name: "收起原生 Chat", exact: true }).click();
        await page.setViewportSize({ width: 500, height: 900 });
        await page.waitForTimeout(150);
        const sequenceOverflow = await page.locator(".oh-story-sequence").evaluate((element) => element.scrollWidth - element.clientWidth);
        if (sequenceOverflow > 1) throw new Error(`500px sequence source controls overflowed by ${String(sequenceOverflow)}px.`);
        const compactSourcePicker = page.getByRole("combobox", { name: "选择 攥紧的茶杯 成片素材" });
        await compactSourcePicker.scrollIntoViewIfNeeded();
        const compactSourcePickerBox = await compactSourcePicker.boundingBox();
        if (!await compactSourcePicker.isVisible() || compactSourcePickerBox === null || compactSourcePickerBox.width < 100 || compactSourcePickerBox.height < 20) {
          throw new Error(`500px sequence source selector is not usable: ${JSON.stringify(compactSourcePickerBox)}`);
        }
        await page.setViewportSize({ width: 1_440, height: 900 });
        await page.getByRole("button", { name: "展开原生 Chat", exact: true }).click();
        await composeButton.click();
        await page.locator('[data-slot="conversation.session"]').getByText("IMG-ZHOUBOSEN-SHEET · 静帧", { exact: false }).last()
          .waitFor({ state: "visible", timeout: 10_000 });
        const compositionTask = page.locator(".oh-story-task-board article").filter({ hasText: "成片" }).first();
        await compositionTask.getByRole("button", { name: "停止当前生成", exact: true })
          .waitFor({ state: "visible", timeout: 10_000 });
        const compositionJobId = await compositionTask.getAttribute("data-job-id");
        if (compositionJobId === null) throw new Error("Composition task did not expose its stable projection id.");
        // Every composition renders to the same upstream path, so a second one dispatched now
        // would be completed by this one's cut.
        await productionTabs.getByRole("tab", { name: "成片", exact: true }).click();
        if (await composeButton.isEnabled()) throw new Error("合成成片 stayed available while the first assembly was still in flight.");
        await productionTabs.getByRole("tab", { name: "生成记录", exact: true }).click();
        // short-drama-edit renders to this fixed path; the job correlates on the deliverable.
        const compositionOutput = "剧集/EP001/制作成果/成片/成片.mp4";
        await mkdir(dirname(join(dramaRoot, compositionOutput)), { recursive: true });
        await cp(videoMediaFixture, join(dramaRoot, compositionOutput));
        await page.getByRole("button", { name: "刷新", exact: true }).click();
        await compositionTask.getByText("已完成", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
      }
      await selectFile(page, "剧集/EP001/视频提示词.md");
      await page.getByRole("article", { name: "剧集/EP001/视频提示词.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await captureDemoFrame(page, "drama", 4);
      await openFolder(page, "EP002");
      await selectFile(page, "剧集/EP002/分镜.md");
      await page.getByRole("article", { name: "剧集/EP002/分镜.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      await productionTab.click();
      await page.getByRole("button", { name: "镜头清单", exact: true }).click();
      await page.locator(".oh-story-shot-card").first().waitFor({ state: "visible", timeout: 10_000 });
      if (await page.locator(".oh-story-shot-card").count() !== 22
        || await page.locator(".oh-story-shot-card").first().getByText("SHOT-EP002-001", { exact: true }).count() !== 1
        || await page.locator(".oh-story-shot-card .oh-story-media-preview").count() !== 0
        || await page.locator(".oh-story-production-summary").textContent() !== "22 个镜头 · 11 项素材") {
        throw new Error("EP002 production projection leaked EP001 media or task state.");
      }
      await page.locator(".oh-story-shot-card").first().locator("h3").click();
      await productionTabs.getByRole("tab", { name: "素材", exact: true }).click();
      const crossEpisodeMedia = page.locator(".oh-story-media-library-grid > article").filter({ hasText: "剧集/EP001/" });
      if (await crossEpisodeMedia.count() < 3) throw new Error("EP002 could not discover reusable EP001 project media.");
      const ep2Reference = crossEpisodeMedia.filter({ hasText: productionMediaPath })
        .getByRole("button", { name: /^(?:设为|取消) 攥紧的茶杯 的参考$/u });
      await ep2Reference.click();
      await page.waitForTimeout(100);
      if (await ep2Reference.getAttribute("aria-pressed") !== "true") throw new Error("EP002 could not attach an EP001 image as an explicit cross-episode reference.");
      await productionTabs.getByRole("tab", { name: "画布", exact: true }).click();
      const secondEpisodeCanvasLeft = Number.parseFloat(await page.locator(".oh-story-canvas article").first().evaluate((element) => getComputedStyle(element).left));
      if (secondEpisodeCanvasLeft !== 80) throw new Error("EP002 inherited EP001 canvas coordinates.");
      await openFolder(page, "EP001");
      await selectFile(page, "剧集/EP001/分镜.md");
      await productionTab.click();
      await productionTabs.getByRole("tab", { name: "生成记录", exact: true }).click();
      if (!useRealDeepSeek && await page.locator(".oh-story-task-board article").count() < 6) {
        throw new Error("EP001 task projection was not restored after switching episodes.");
      }
      await productionTabs.getByRole("tab", { name: "画布", exact: true }).click();
      const restoredFirstEpisodeCanvasLeft = Number.parseFloat(await page.locator(".oh-story-canvas article").first().evaluate((element) => getComputedStyle(element).left));
      if (restoredFirstEpisodeCanvasLeft !== leftAfterKeyboardMove) throw new Error("EP001 canvas coordinates were not restored after switching episodes.");
      await page.getByRole("button", { name: "镜头清单", exact: true }).click();
      if (await page.locator(".oh-story-shot-card").first().locator(".oh-story-version-strip").getByRole("button").first().getAttribute("data-selected") === null) {
        throw new Error("EP001 media-version selection was not restored after switching episodes.");
      }
      await selectFile(page, "剧集/EP001/视频提示词.md");
      await page.getByRole("article", { name: "剧集/EP001/视频提示词.md 渲染预览" }).waitFor({ state: "visible", timeout: 10_000 });
      if (await page.getByRole("complementary", { name: "Agent 工作详情" }).count() !== 0) {
        throw new Error("Novel workspace still duplicates the official Agent activity UI.");
      }
      const treeBox = await page.locator(".oh-story-tree").boundingBox();
      const editorBox = await page.locator(".oh-story-editor").boundingBox();
      const chatLocator = page.locator('[data-slot="conversation.session"] > :not(.oh-story-split-surface)');
      const chatBox = await chatLocator.boundingBox();
      const composerLocator = page.locator("[data-composer-seat]");
      const composerBox = await composerLocator.boundingBox();
      if (treeBox === null || editorBox === null || chatBox === null || composerBox === null) throw new Error("Missing three-column layout box.");
      const geometry = {
        ordered: treeBox.x + treeBox.width <= editorBox.x + 1 && editorBox.x + editorBox.width <= chatBox.x + 1,
        composerInsideChat: composerBox.x >= chatBox.x - 1 && composerBox.x + composerBox.width <= chatBox.x + chatBox.width + 1,
        widths: [treeBox.width, editorBox.width, chatBox.width]
      };
      if (!geometry.ordered || !geometry.composerInsideChat || geometry.widths.some((width) => width < 120)) {
        throw new Error(`Invalid three-column geometry: ${JSON.stringify(geometry)}`);
      }
      const scrollerLocator = page.locator("[data-conversation-scroll]");
      if (await scrollerLocator.getAttribute("data-oh-story-layout") !== "wide") {
        throw new Error("Workbench did not derive its wide layout from the conversation container.");
      }
      await assertChatAnchorContract(page, chatLocator, scrollerLocator, composerLocator, "wide");
      const scrollViewport = await scrollerLocator.boundingBox();
      if (scrollViewport === null) throw new Error("Missing conversation scroll viewport.");
      const priorMinHeight = await chatLocator.evaluate((element) => element.style.minHeight);
      const viewportHeight = await scrollerLocator.evaluate((element) => element.clientHeight);
      await chatLocator.evaluate((element, height) => { element.style.minHeight = height; }, `${String(viewportHeight * 4)}px`);
      const scrollHeight = await scrollerLocator.evaluate((element) => element.scrollHeight);
      const composerScroll: { readonly top: number; readonly visible: boolean }[] = [];
      for (const top of [0, (scrollHeight - viewportHeight) / 2, scrollHeight]) {
        await scrollerLocator.evaluate((element, nextTop) => { element.scrollTo({ top: nextTop }); }, top);
        await page.waitForTimeout(50);
        const input = await composerLocator.boundingBox();
        if (input === null) throw new Error("Official Composer disappeared while scrolling.");
        composerScroll.push({
          top: input.y,
          visible: input.y >= scrollViewport.y - 1 && input.y + input.height <= scrollViewport.y + scrollViewport.height + 1
        });
      }
      await chatLocator.evaluate((element, height) => { element.style.minHeight = height; }, priorMinHeight);
      await scrollerLocator.evaluate((element) => { element.scrollTo({ top: 0 }); });
      if (composerScroll.some((sample) => !sample.visible) || Math.max(...composerScroll.map((sample) => sample.top)) - Math.min(...composerScroll.map((sample) => sample.top)) > 1) {
        throw new Error(`Official Composer did not remain fixed while Chat scrolled: ${JSON.stringify(composerScroll)}`);
      }
      // DSH's navigation/sidebar width differs by platform and font metrics.
      // Calibrate the browser until the conversation center itself reaches
      // roughly its documented 640 px minimum instead of guessing a viewport.
      let narrowViewportWidth = 842;
      let narrowScroller = { clientWidth: 0, scrollWidth: 0 };
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await page.setViewportSize({ width: narrowViewportWidth, height: 900 });
        await page.waitForTimeout(100);
        narrowScroller = await scrollerLocator.evaluate((element) => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth
        }));
        if (narrowScroller.clientWidth >= 620) break;
        narrowViewportWidth += 640 - narrowScroller.clientWidth;
      }
      const narrowTree = await page.locator(".oh-story-tree").boundingBox();
      const narrowEditor = await page.locator(".oh-story-editor").boundingBox();
      const narrowChat = await chatLocator.boundingBox();
      const narrowWorkbench = await page.locator(".oh-story-split-surface").evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth
      }));
      if (narrowTree === null || narrowEditor === null || narrowChat === null
        || narrowScroller.clientWidth < 620
        || await scrollerLocator.getAttribute("data-oh-story-layout") !== "medium"
        || narrowWorkbench.scrollWidth > narrowWorkbench.clientWidth + 1
        || narrowTree.width < 100 || narrowEditor.width < 200 || narrowChat.width < 240) {
        throw new Error(`Workbench overflowed the minimum DSH center width: ${JSON.stringify({ narrowViewportWidth, narrowScroller, narrowWorkbench, narrowTree, narrowEditor, narrowChat })}`);
      }
      await assertChatAnchorContract(page, chatLocator, scrollerLocator, composerLocator, "medium");
      await openGroup(page, "剧集");
      await openFolder(page, "EP001");
      const compactPath = "剧集/EP001/分镜.md";
      await selectFile(page, compactPath);
      await page.getByRole("article", { name: `${compactPath} 渲染预览` }).waitFor({ state: "visible", timeout: 10_000 });
      await page.setViewportSize({ width: 500, height: 900 });
      await page.waitForTimeout(100);
      const compactScroller = await scrollerLocator.evaluate((element) => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
      const compactChatBoxes = await Promise.all([
        chatLocator.boundingBox(), composerLocator.boundingBox(),
        composerLocator.getByRole("button", { name: /^(?:Select model|选择模型)/u }).boundingBox(),
        composerLocator.getByRole("button", { name: /^(?:Send message|发送消息)$/u }).boundingBox()
      ]);
      if (compactChatBoxes.some((box) => box === null)) throw new Error("Compact Chat mode lost native DSH controls.");
      const compactVisible = (compactChatBoxes as Exclude<(typeof compactChatBoxes)[number], null>[])
        .every((box) => box.x >= -1 && box.x + box.width <= 501);
      const compactEditorWhileChatOpen = await page.locator(".oh-story-editor").boundingBox();
      const compactTreeWhileChatOpen = await page.locator(".oh-story-tree").boundingBox();
      const pageOverflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth);
      if (!compactVisible || compactEditorWhileChatOpen !== null || compactTreeWhileChatOpen !== null
        || await scrollerLocator.getAttribute("data-oh-story-layout") !== "compact" || pageOverflow > 1) {
        throw new Error(`500px Chat mode did not give the native conversation the compact surface: ${JSON.stringify({ compactScroller, compactChatBoxes, compactEditorWhileChatOpen, compactTreeWhileChatOpen, pageOverflow })}`);
      }
      await assertChatAnchorContract(page, chatLocator, scrollerLocator, composerLocator, "compact");
      await page.getByRole("button", { name: "收起原生 Chat", exact: true }).click();
      await page.locator(".oh-story-editor").waitFor({ state: "visible", timeout: 10_000 });
      const compactFileTextWidth = await page.locator(`button[data-file-path=${JSON.stringify(compactPath)}]`).evaluate((element) => {
        const style = getComputedStyle(element);
        return element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      });
      const compactHeaderWidth = await page.locator(".oh-story-editor-path > strong").evaluate((element) => element.getBoundingClientRect().width);
      if (compactFileTextWidth < 32 || compactHeaderWidth < 40) {
        throw new Error(`500px document mode made the project tree or editor unreadable: ${JSON.stringify({ compactFileTextWidth, compactHeaderWidth })}`);
      }
      await page.getByRole("button", { name: "收起项目文稿", exact: true }).click();
      await page.getByRole("tab", { name: "生产", exact: true }).click();      await page.getByRole("button", { name: "镜头清单", exact: true }).click();
      await page.locator(".oh-story-shot-card").first().waitFor({ state: "visible", timeout: 10_000 });
      const compactShotHeadingWidth = await page.getByRole("heading", { name: "攥紧的茶杯", exact: true }).first().evaluate((element) => element.getBoundingClientRect().width);
      const compactProductionOverflow = await page.evaluate(() => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - document.documentElement.clientWidth);
      const compactProduction = await page.locator(".oh-story-production").evaluate((element) => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
      if (compactShotHeadingWidth < 32 || compactProductionOverflow > 1 || compactProduction.scrollWidth > compactProduction.clientWidth + 1) {
        throw new Error(`500px production view overflowed or made its shot list unreadable: ${JSON.stringify({ compactShotHeadingWidth, compactProductionOverflow, compactProduction })}`);
      }
      // The production view floats out as a fork free window and docks back intact.
      const productionFloatButton = page.getByRole("button", { name: "将生产视图拖出为浮窗", exact: true });
      await productionFloatButton.waitFor({ state: "visible", timeout: 10_000 });
      await productionFloatButton.click();
      const productionWindow = page.locator('.oh-float-window[data-oh-float="drama-production"]');
      await productionWindow.waitFor({ state: "visible", timeout: 10_000 });
      await productionWindow.getByRole("tablist", { name: "短剧生产视图" }).waitFor({ state: "visible", timeout: 10_000 });
      if (await productionWindow.getByRole("tab", { name: "素材", exact: true }).count() !== 1) {
        throw new Error("Floating drama production view lost its material tab.");
      }
      await productionWindow.getByRole("button", { name: "将短剧生产（浮窗）放回工作台", exact: true }).click();
      await productionWindow.waitFor({ state: "detached", timeout: 10_000 });
      await page.locator(".oh-story-production").waitFor({ state: "visible", timeout: 10_000 });
      // The drama workspace tabs keep upstream's roving-tabindex keyboard contract.
      const dramaProductionTab = dramaWorkspaceTabs.getByRole("tab", { name: "制作", exact: true });
      const dramaDocumentsTab = dramaWorkspaceTabs.getByRole("tab", { name: "文稿", exact: true });
      const dramaTabHasFocus = async (tab: typeof dramaProductionTab): Promise<boolean> => await tab.getAttribute("aria-selected") === "true" && await tab.getAttribute("tabindex") === "0" && await tab.evaluate((element) => document.activeElement === element);
      await dramaProductionTab.focus();
      await dramaProductionTab.press("ArrowRight");
      if (!await dramaTabHasFocus(dramaDocumentsTab)) throw new Error("ArrowRight did not move the drama workspace tabs to 文稿.");
      await dramaDocumentsTab.press("ArrowLeft");
      if (!await dramaTabHasFocus(dramaProductionTab)) throw new Error("ArrowLeft did not move the drama workspace tabs to 制作.");
      await dramaProductionTab.press("ArrowRight");
      await page.getByRole("button", { name: "收起项目文稿", exact: true }).click();
      await page.getByRole("tab", { name: "源码" }).click();
      const compactSource = page.getByRole("textbox", { name: compactPath });
      await compactSource.press("End");
      await compactSource.type(" ");
      const compactHeaderControls = await page.locator(".oh-story-editor-actions").evaluate((element) => {
        const editor = element.closest(".oh-story-editor")?.getBoundingClientRect();
        const tabs = element.querySelector(".oh-story-editor-tabs")?.getBoundingClientRect();
        const save = element.querySelector(".oh-story-save")?.getBoundingClientRect();
        return { editor, tabs, save };
      });
      if (compactHeaderControls.editor === undefined || compactHeaderControls.tabs === undefined || compactHeaderControls.save === undefined
        || compactHeaderControls.tabs.right > compactHeaderControls.save.left + 1
        || compactHeaderControls.tabs.left < compactHeaderControls.editor.left - 1
        || compactHeaderControls.save.right > compactHeaderControls.editor.right + 1) {
        throw new Error(`500px dirty editor controls overlapped or escaped the editor: ${JSON.stringify(compactHeaderControls)}`);
      }
      // Phase C free windows: float a feature panel out, keep it inside the
      // viewport, prove the split+floats layout persists per session across a
      // reload, then dock it back and confirm the payload forgets it.
      await page.setViewportSize({ width: 1_440, height: 900 });
      await page.waitForTimeout(120);
      const layoutStorageKey = `oh-story.layout.v1.${dramaSession.sessionId}`;
      // Upstream's compact contract leaves 项目文稿 collapsed; fork's feature
      // drawer lives in the tree, so re-open it before the Phase C probes.
      const filesReopen = page.getByRole("button", { name: "展开项目文稿", exact: true });
      if (await filesReopen.isVisible()) await filesReopen.click();
      const featureToggle = page.locator(".oh-story-brand-actions button[aria-pressed]").first();
      const featureLabel = await featureToggle.getAttribute("aria-label");
      if (featureLabel === null || featureLabel === "") throw new Error("Feature drawer toggle lost its label.");
      await featureToggle.click();
      const featureDrawer = page.locator(`.oh-feature-drawer[role="complementary"]`);
      await featureDrawer.waitFor({ state: "visible", timeout: 10_000 });
      await page.getByRole("button", { name: `将${featureLabel}拖出为浮窗`, exact: true }).click();
      const floatWindow = page.locator(".oh-float-window[data-oh-float]");
      await floatWindow.waitFor({ state: "visible", timeout: 10_000 });
      const floated = await floatWindow.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { id: element.getAttribute("data-oh-float"), x: box.x, y: box.y, width: box.width, height: box.height };
      });
      if (floated.id === null || floated.x < -1 || floated.y < -1
        || floated.x + floated.width > 1_441 || floated.y + floated.height > 901
        || floated.width < 280 || floated.height < 200) {
        throw new Error(`Floated panel escaped the viewport or undersized: ${JSON.stringify(floated)}`);
      }
      if (await featureDrawer.count() !== 0) throw new Error("Floating a feature left the docked drawer mounted.");
      await page.waitForTimeout(300);
      const persistedLayout = await page.evaluate((key) => localStorage.getItem(key), layoutStorageKey);
      if (persistedLayout === null) throw new Error(`No persisted layout for ${layoutStorageKey}.`);
      const layoutPayload = JSON.parse(persistedLayout) as { readonly split?: unknown; readonly floats?: Record<string, unknown> };
      if (layoutPayload.split === undefined || layoutPayload.floats?.[floated.id ?? ""] === undefined) {
        throw new Error(`Persisted layout missed split/floats: ${JSON.stringify({ key: layoutStorageKey, layoutPayload })}`);
      }
      await page.reload({ waitUntil: "domcontentloaded" });
      await selectSession(page, dramaWorkspace.workspace.title, dramaSessionTitle);
      await page.locator('.oh-story-split-surface[data-open="true"]').waitFor({ state: "visible", timeout: 10_000 });
      // The pane starts closed after a reload; the persisted float geometry
      // applies when the creator reopens the feature (never force-opens panels).
      const filesReopenAfterReload = page.getByRole("button", { name: "展开项目文稿", exact: true });
      if (await filesReopenAfterReload.isVisible()) await filesReopenAfterReload.click();
      const restoredToggle = page.locator(".oh-story-brand-actions button[aria-pressed]").first();
      await restoredToggle.click();
      const restoredFloat = page.locator(`.oh-float-window[data-oh-float=${JSON.stringify(floated.id)}]`);
      await restoredFloat.waitFor({ state: "visible", timeout: 10_000 });
      const restored = await restoredFloat.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
      });
      if (restored.width !== Math.round(floated.width) || restored.height !== Math.round(floated.height)) {
        throw new Error(`Floated panel geometry did not restore across reload: ${JSON.stringify({ floated, restored })}`);
      }
      await page.getByRole("button", { name: `将${featureLabel}放回工作台`, exact: true }).click();
      await floatWindow.waitFor({ state: "detached", timeout: 10_000 });
      await featureDrawer.waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(300);
      const afterDock = await page.evaluate((key) => localStorage.getItem(key), layoutStorageKey);
      if (afterDock !== null) {
        const dockedPayload = JSON.parse(afterDock) as { readonly floats?: Record<string, unknown> };
        if (dockedPayload.floats?.[floated.id ?? ""] !== undefined) throw new Error("Docking a panel left it in the persisted floats.");
      }
      if (pageErrors.length > 0) throw new Error(`Browser module raised errors: ${pageErrors.join("; ")}`);
      } finally {
        await browser.close();
      }
    }

    process.stdout.write(`${JSON.stringify({
      ok: true,
      dshVersion,
      previewNotice,
      architecture: "pure-plugin",
      sessionApi: true,
      skills: ohStorySkills.length,
      dramaSkills: dramaSkills.length,
      gameSkills: gameSkills.length,
      userInvocableVideoSkills: videoSkills.length,
      provider: useRealDeepSeek ? "deepseek-official" : "local-fixture",
      fixtures: [storyProjectName, dramaProjectName, generatedGameId, altGameId],
      uiSlots: ["shell.overlay", "tool.call.toolview"],
      workbenchGate: "creative-project-only",
      workbenchCollapse: "per-workspace",
      threeColumn: true,
      gameStudio: "preview-left-chat-right",
      videoStudio: "preview-canvas-documents",
      videoPreviewRoles: ["source", "edited", "final"],
      playableIframe: true,
      gameSaveRestore: true,
      mixedStaticComposition: !useRealDeepSeek,
      previewCsp: "asset-prefix-only",
      gameModeExit: true,
      gameModeState: "preserved",
      qaArtifactChecks: 6,
      qaSurface: "hidden",
      gamePreviewState: "preserved-across-tabs",
      qaArtifactBinding: "current-build-aware",
      compactGameViewport: 500,
      agentWriteStreaming: !useRealDeepSeek,
      roleToolE2e: !useRealDeepSeek,
      comfyuiToolE2e: !useRealDeepSeek,
      atomicCasWriters: candidates.length,
      compactViewport: 500,
      workbenchFloat: "clamped-in-viewport",
      layoutPersistence: "per-session-localStorage"
    })}\n`);
  } catch (error) {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    const redact = (value: string): string => apiKey === undefined ? value : value.replaceAll(apiKey, "[REDACTED]");
    // eslint-disable-next-line preserve-caught-error -- The original cause may contain credentials; retain only redacted diagnostics.
    throw new Error(`${redact(String(error))}\nMock requests: ${JSON.stringify(mockDeepSeek?.requests ?? [])}\nDSH logs:\n${redact(logs.join("").slice(-16_000))}`);
  } finally {
    if (firstRunBrowser !== undefined) await firstRunBrowser.close();
    if (child !== undefined) await stop(child);
    if (mockDeepSeek !== undefined) await closeServer(mockDeepSeek.server);
    if (mockComfyUI !== undefined) await closeServer(mockComfyUI.server);
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

await main();
