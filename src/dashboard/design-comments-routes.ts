import type { IncomingMessage, ServerResponse } from "node:http";
import { reviewIntro } from "../kit/prototype/review.js";
import { HttpError, readJsonBody, sendJson } from "./http.js";
import type { DashboardRoutePorts } from "./routes.js";

type Ports = Pick<DashboardRoutePorts, "access" | "locateTask">;

// The accepted prompt stays the source of the original user review. A secondary
// index failure must not cause a client retry to launch the same Run twice.
export async function saveAcceptedReview(
  request: IncomingMessage,
  ports: Ports,
  taskId: string,
  text: string
) {
  if (
    !Object.values(reviewIntro).some((intro) => text.startsWith(intro + "\n")) ||
    ports.access.isRunRequest(request)
  )
    return;
  try {
    const { recordDesignReview } = await import("../workspace/design-comments.js");
    const { workspaceRoot } = await ports.locateTask(taskId);
    await recordDesignReview({ workspaceRoot, taskId, runId: "" }, text);
  } catch (error) {
    console.error(
      "[formicand] Failed to index a sent design review",
      taskId,
      error instanceof Error ? error.name : typeof error
    );
  }
}

export async function handleDesignCommentsRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: Ports
) {
  const match = /^\/api\/tasks\/([^/]+)\/design-comments$/.exec(url.pathname);
  if (request.method !== "POST" || !match) return false;
  if (ports.access.isRunRequest(request))
    throw new HttpError(403, "请使用设计评论工具", "human_session_required");
  const body = await readJsonBody(request);
  const taskId = decodeURIComponent(match[1]);
  const { workspaceRoot } = await ports.locateTask(taskId);
  const { clientDesignComments } = await import("../workspace/design-comments.js");
  const data = await clientDesignComments({ workspaceRoot, taskId, runId: "" }, body);
  response.setHeader("cache-control", "no-store");
  sendJson(response, 200, data);
  return true;
}
