import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { request } from "node:http";
import { waitFor } from "./queen.mjs";

export const address = "https://queen.example.test";

export function sign(secret, bytes) {
  return "sha256=" + createHmac("sha256", secret).update(bytes).digest("hex");
}

export function fakeHooks() {
  let next = 700;
  const current = new Map();
  const hooks = {
    created: [],
    attempts: [],
    removed: [],
    probes: [],
    automatic: true,
    async handle(url, body, req, res, auth) {
      const [, , owner, name, path, id, action] = url.pathname.split("/");
      const repository = auth.repos.find((r) => r.full_name === owner + "/" + name);
      assert.equal(path, "hooks");
      assert.ok(repository);
      if (!id) {
        assert.equal(req.method, "POST");
        assert.equal(req.headers["content-type"], "application/json");
        const input = JSON.parse(body);
        assert.equal(input.active, true);
        assert.equal(input.name, "web");
        assert.deepEqual([...input.events].sort(), ["issue_comment", "issues", "pull_request"]);
        assert.equal(input.config.content_type, "json");
        assert.equal(input.config.insecure_ssl, "0");
        assert.ok(input.config.secret.length >= 32);
        assert.equal(new URL(input.config.url).pathname, "/github/webhook");
        if (hooks.refuse && (!hooks.refusedRepo || hooks.refusedRepo === repository.id))
          return hooks.refuse(res, repository);
        const hook = { id: next++, repository, ...input };
        current.set(hook.id, hook);
        hooks.created.push(hook);
        // Race the HTTP response just like GitHub's automatic creation ping can.
        if (hooks.automatic) assert.equal(await hooks.ping(hook), 204);
        if (hooks.loseResponse) {
          res.destroy();
          return;
        }
        res.statusCode = 201;
        return { id: hook.id, config: { url: input.config.url } };
      }
      const hook = current.get(Number(id));
      assert.ok(hook, "must never manage a hook the fixture did not create for Queen");
      assert.equal(hook.repository.id, repository.id);
      if (action === "pings") {
        assert.equal(req.method, "POST");
        hooks.probes.push(hook.id);
        if (hooks.failPing) return hooks.failPing(res);
        if (hooks.automatic) assert.equal(await hooks.ping(hook), 204);
      } else {
        assert.equal(req.method, "DELETE");
        hooks.attempts.push(hook.id);
        if (hooks.failDelete) return hooks.failDelete(res);
        hooks.removed.push(hook.id);
        current.delete(hook.id);
      }
      res.writeHead(204).end();
    },
    wait: (n = 1) => waitFor(() => hooks.created[n - 1], "webhook created"),
    active: (n = 1) => waitFor(async () => (await hooks.status()).push.active === n, "webhook active"),
    ping(hook, changes = {}, options) {
      return hooks.send(
        hook,
        "ping",
        {
          hook_id: hook.id,
          hook: { id: hook.id, events: hook.events, active: true, config: { url: hook.config.url } },
          ...changes
        },
        options
      );
    },
    async send(hook, event, payload, options = {}) {
      const port = (await hooks.status()).push.port;
      assert.ok(port > 0);
      const raw = options.raw ?? Buffer.from(JSON.stringify({ repository: hook.repository, ...payload }));
      const headers = {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": options.signature ?? sign(hook.config.secret, raw),
        "X-GitHub-Hook-ID": String(hook.id),
        "X-GitHub-Event": event,
        "X-GitHub-Delivery": options.delivery ?? randomUUID(),
        ...options.headers
      };
      return new Promise((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port,
            path: options.path ?? new URL(hook.config.url).pathname,
            method: options.method ?? "POST",
            headers,
            agent: false,
            timeout: 5000
          },
          (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
              if (Buffer.concat(chunks).length)
                reject(new Error("webhook must never return internal information"));
              else resolve(res.statusCode);
            });
          }
        );
        req.on("error", reject);
        req.on("timeout", () => req.destroy(new Error("webhook did not acknowledge")));
        if (options.split) {
          req.write(raw.subarray(0, options.split));
          setImmediate(() => req.end(raw.subarray(options.split)));
        } else req.end(raw);
      });
    }
  };
  return hooks;
}
