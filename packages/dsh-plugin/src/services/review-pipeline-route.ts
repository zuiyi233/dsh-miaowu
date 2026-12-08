import type { Context } from "@deepseek-ai/cordis";
import type { IncomingMessage, ServerResponse } from "node:http";
import { jsonBody, send, workspaceRealm, WorkspaceHttpError } from "../workspace-route.js";
import { registerWorkspaceExtension } from "./registry.js";
import { buildReviewPipeline, recordReviewFeedback } from "./review-pipeline.js";
import { REVIEW_PIPELINE_ROUTES } from "./review-pipeline-contract.js";

const BODY_LIMIT = 64 * 1024;

function chapterOf(value: string | null): number | undefined {
  if (value === null || value === "") return undefined;
  const chapter = Number(value);
  if (!Number.isInteger(chapter) || chapter < 1) throw new WorkspaceHttpError(400, "chapter 必须是正整数。");
  return chapter;
}

export async function handleReviewPipelineRequest(context: Context, request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (url.pathname === REVIEW_PIPELINE_ROUTES.get && request.method === "GET") {
      send(response, 200, await buildReviewPipeline(await workspaceRealm(context, url), {
        book: url.searchParams.get("book") ?? "",
        chapter: chapterOf(url.searchParams.get("chapter"))
      }));
      return true;
    }
    if (url.pathname === REVIEW_PIPELINE_ROUTES.feedback && request.method === "POST") {
      const body = await jsonBody(request, BODY_LIMIT);
      if (body.confirm !== true) throw new WorkspaceHttpError(400, "登记审阅反馈需要显式确认（confirm: true）。");
      const chapter = body.chapter === undefined ? undefined : Number(body.chapter);
      if (chapter !== undefined && (!Number.isInteger(chapter) || chapter < 1)) throw new WorkspaceHttpError(400, "chapter 必须是正整数。");
      send(response, 200, await recordReviewFeedback(await workspaceRealm(context, url), {
        book: typeof body.book === "string" ? body.book : "",
        chapter,
        key: typeof body.key === "string" ? body.key : "",
        reason: typeof body.reason === "string" ? body.reason : "",
        note: typeof body.note === "string" ? body.note : undefined,
        confirm: true
      }));
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof WorkspaceHttpError) {
      send(response, error.status, { error: error.message });
      return true;
    }
    const message = error instanceof Error ? error.message : "审阅管线请求失败。";
    context.logger("oh-story").error("review pipeline route failed", error);
    send(response, 400, { error: message });
    return true;
  }
}

registerWorkspaceExtension({ name: "review-pipeline", handle: handleReviewPipelineRequest });
