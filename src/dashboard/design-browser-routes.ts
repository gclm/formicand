import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJsonBody, responseSignal, sendJson } from "./http.js";
import { browserViewInput, type DesignBrowsers } from "./design-browser.js";
import type { DashboardRoutePorts } from "./routes.js";

export async function handleDesignBrowserRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: Pick<DashboardRoutePorts, "locateTask" | "access"> & { designBrowsers?: DesignBrowsers },
  principalId: string
) {
  const match = /^\/api\/tasks\/([^/]+)\/design-browser$/.exec(url.pathname);
  if (request.method !== "POST" || !match) return false;
  if (ports.access.isRunRequest(request))
    throw new HttpError(403, "请在客户端操作网页预览", "human_session_required");
  if (!ports.designBrowsers) throw new HttpError(503, "网页预览不可用");
  const input = browserViewInput.safeParse(await readJsonBody(request, 8192));
  if (!input.success) throw new HttpError(400, "网页预览参数无效");
  const taskId = decodeURIComponent(match[1]);
  const location = await ports.locateTask(taskId);
  const frame = await ports.designBrowsers.request(
    location.workspaceRoot,
    taskId,
    principalId,
    input.data,
    responseSignal(response)
  );
  response.setHeader("cache-control", "no-store");
  sendJson(response, 200, frame);
  return true;
}
