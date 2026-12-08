import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { send, WorkspaceHttpError, workspaceRealm } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { BENCHMARK_ROUTES } from "./benchmark-contract.js";
import { listBenchmarkCards } from "./benchmark.js";

export async function handleBenchmarkRequest(
  context: Context,
  request: IncomingMessage,
  response: ServerResponse
): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== BENCHMARK_ROUTES.list || request.method !== "GET") return false;
  try {
    const realm = await workspaceRealm(context, url);
    send(response, 200, await listBenchmarkCards(realm));
    return true;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    context.logger("oh-story").error("benchmark route failed", error);
    send(response, 500, { error: "读取对标基准卡失败。" });
    return true;
  }
}

registerWorkspaceExtension({ name: "benchmark", handle: handleBenchmarkRequest });
