import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import { channelProblem } from "./transport.js";

export const webhookPath = "/github/webhook";
const maxBytes = 2 * 1024 * 1024;
const positive = z.number().int().positive();
const payload = z.object({
  repository: z.object({ id: positive }),
  hook_id: positive.optional(),
  hook: z
    .object({
      id: positive.optional(),
      active: z.boolean().optional(),
      config: z.object({ url: z.string().optional() }).optional(),
      events: z.array(z.string()).optional()
    })
    .optional(),
  issue: z.object({ number: positive, pull_request: z.object({}).nullish() }).optional(),
  pull_request: z.object({ number: positive }).optional()
});

export type WebhookEvent = { ping: true } | { ping: false; number: number; pull: boolean };
export interface Receiver {
  repo: number;
  url: string;
  secret: string;
  receive(id: number, delivery: string, event: WebhookEvent): boolean;
}

function decode(bytes: Buffer, event: string, id: number, handler: Receiver): WebhookEvent | undefined {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return;
    throw error;
  }
  const parsed = payload.safeParse(json);
  if (!parsed.success || parsed.data.repository.id !== handler.repo) return;
  const { hook_id, hook, issue, pull_request } = parsed.data;
  if (event === "ping") {
    const events = hook?.events;
    if (
      hook_id !== id ||
      (hook?.id !== undefined && hook.id !== id) ||
      hook?.active === false ||
      (hook?.config?.url !== undefined && hook.config.url !== handler.url) ||
      (events &&
        !events.includes("*") &&
        !["issues", "issue_comment", "pull_request"].every((name) => events.includes(name)))
    )
      return;
    return { ping: true };
  }
  if (event === "pull_request" && pull_request)
    return { ping: false, number: pull_request.number, pull: true };
  if ((event === "issues" || event === "issue_comment") && issue)
    return { ping: false, number: issue.number, pull: Boolean(issue.pull_request) };
}

/** The owner's TLS proxy forwards the path unchanged. Never mount the Queen control handler here. */
export class GitHubWebhookServer {
  private server?: Server;
  constructor(private readonly lookup: (id: number) => Receiver | undefined) {}

  get port() {
    const address = this.server?.address();
    return address && typeof address !== "string" ? address.port : undefined;
  }

  async listen(port: number) {
    if (this.server) return;
    const server = createServer(
      { requestTimeout: 10000, headersTimeout: 5000, connectionsCheckingInterval: 1000 },
      (request, response) => {
        response.setHeader("Connection", "close");
        void this.handle(request, response).catch((error: unknown) => {
          if (!response.destroyed)
            console.error(channelProblem(error, "[github] 未能保存推送，请检查本机存储。"));
          if (!response.headersSent) response.writeHead(503).end();
        });
      }
    );
    server.maxConnections = 32;
    server.setTimeout(10000);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.server = server;
  }

  async close() {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private async handle(request: IncomingMessage, response: ServerResponse) {
    const end = (status: number) => {
      if (request.complete) return response.writeHead(status).end();
      response.writeHead(status, { "Content-Length": 0 });
      // Send a complete empty rejection now. Drain without buffering so a writer in flight sees
      // the HTTP status instead of a reset. The server's request timeout also covers this drain.
      response.flushHeaders();
      request.once("end", () => response.end());
      request.resume();
    };
    if (request.url !== webhookPath || request.method !== "POST") return end(404);
    const headers = request.headers;
    const signature = headers["x-hub-signature-256"];
    const hook = headers["x-github-hook-id"];
    const event = headers["x-github-event"];
    const delivery = headers["x-github-delivery"];
    if (Number(headers["content-length"]) > maxBytes) return end(413);
    if (
      typeof signature !== "string" ||
      !/^sha256=[0-9a-f]{64}$/i.test(signature) ||
      typeof hook !== "string" ||
      !/^[1-9]\d*$/.test(hook) ||
      !Number.isSafeInteger(Number(hook))
    )
      return end(401);
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      if (!Buffer.isBuffer(chunk)) return end(400);
      length += chunk.length;
      if (length > maxBytes) return end(413);
      chunks.push(chunk);
    }
    // Look up after the last byte: a slow sender must not outlive a revoked subscription.
    const id = Number(hook);
    const handler = this.lookup(id);
    if (!handler) return end(401);
    const bytes = Buffer.concat(chunks, length);
    const mac = createHmac("sha256", handler.secret).update(bytes).digest();
    if (!timingSafeEqual(mac, Buffer.from(signature.slice(7), "hex"))) return end(401);
    if (typeof delivery !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(delivery) || typeof event !== "string")
      return end(400);
    const data = decode(bytes, event, id, handler);
    if (!data) return end(400);
    return end(handler.receive(id, delivery, data) ? 204 : 409);
  }
}
