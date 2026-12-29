import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJsonBody, responseSignal, sendJson } from "./http.js";
import type { DashboardRoutePorts } from "./routes.js";

export async function handleDesignCanvasRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: Pick<DashboardRoutePorts, "locateTask" | "access">,
  principalId: string
) {
  const match = /^\/api\/tasks\/([^/]+)\/design-edit$/.exec(url.pathname);
  if (request.method !== "POST" || !match) return false;
  if (ports.access.isRunRequest(request))
    throw new HttpError(403, "请在客户端编辑设计稿", "human_session_required");
  const { canvasRequest, changeCanvas } = await import("../workspace/design-canvas.js");
  const input = canvasRequest.safeParse(await readJsonBody(request, 65536));
  if (!input.success) throw new HttpError(400, "图层编辑参数无效", "bad_design_edit");
  const taskId = decodeURIComponent(match[1]);
  const { workspaceRoot } = await ports.locateTask(taskId);
  const result = await changeCanvas(
    { workspaceRoot, taskId },
    principalId,
    input.data,
    responseSignal(response)
  );
  response.setHeader("cache-control", "no-store");
  sendJson(response, 200, result);
  return true;
}
