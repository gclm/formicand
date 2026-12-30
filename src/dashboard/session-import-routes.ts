import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { LOCAL_PROGRAMS } from "../local-agents/selection.js";
import { sessionReference } from "./omnisession.js";
import { HttpError, readJsonBody, responseSignal, sendJson } from "./http.js";
import type { LocalPrincipal } from "./local-access.js";
import type { DashboardRoutePorts } from "./routes.js";

const list = z.strictObject({ provider: z.enum(LOCAL_PROGRAMS) });
const preview = z.strictObject({ session: sessionReference, revision: z.string().regex(/^[0-9a-f]{64}$/) });
const commit = preview.extend({ projectId: z.string().max(128).optional() });

export async function handleSessionImportRequest(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  { sessionImport, access }: Pick<DashboardRoutePorts, "sessionImport" | "access">,
  principal: LocalPrincipal
) {
  if (!sessionImport || !url.pathname.startsWith("/api/session-import/")) return false;
  if (access.isRunRequest(request) || (principal.kind === "session" && principal.sessionId === "queen-link"))
    throw new HttpError(403, "请在客户端设置中导入会话。");
  if (request.method !== "POST") throw new HttpError(405, "method not allowed");
  if (url.search) throw new HttpError(400, "不接受查询参数");
  const body = await readJsonBody(request, 4096);
  const signal = responseSignal(response);
  response.setHeader("cache-control", "no-store");
  switch (url.pathname) {
    case "/api/session-import/list": {
      const input = list.safeParse(body);
      if (!input.success) throw new HttpError(400, "会话来源无效");
      sendJson(response, 200, await sessionImport.list(input.data.provider, signal));
      return true;
    }
    case "/api/session-import/preview": {
      const input = preview.safeParse(body);
      if (!input.success) throw new HttpError(400, "会话编号无效");
      sendJson(response, 200, await sessionImport.preview(input.data.session, input.data.revision, signal));
      return true;
    }
    case "/api/session-import/import": {
      const input = commit.safeParse(body);
      if (!input.success) throw new HttpError(400, "导入参数无效");
      sendJson(
        response,
        200,
        await sessionImport.importSession(
          input.data.session,
          input.data.revision,
          input.data.projectId,
          signal
        )
      );
      return true;
    }
    default:
      return false;
  }
}
