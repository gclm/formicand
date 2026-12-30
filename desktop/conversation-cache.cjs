const { createHash } = require("node:crypto");
const { createPreviewStore } = require("./preview-store.cjs");

// The renderer's origin changes when the backend restarts. Use the profile's
// cache directory and the verified session identity, never the listener port.
function createConversationCache(folder) {
  const store = createPreviewStore(folder, { count: 12, limit: 16 * 1024 * 1024, ttl: 7 * 86400000 });
  let owner;
  function revoke() {
    owner = undefined;
    return store.clear();
  }
  return {
    bind(backendId, sessionId) {
      owner = backendId && sessionId ? { backendId, sessionId } : undefined;
    },
    unbind() {
      owner = undefined;
    },
    revoke,
    usage: store.usage,
    clear: store.clear,
    async request(input) {
      const current = owner;
      if (!current || input?.backendId !== current.backendId) return;
      const { taskId, action, payload } = input;
      if (action === "revoke") return revoke();
      if (typeof taskId !== "string" || !taskId || taskId.length > 512) throw new Error("无效的会话缓存标识");
      const entry = store.begin(JSON.stringify([1, current.backendId, current.sessionId, taskId]), false);
      if (action === "drop") return entry.drop();
      if (action === "put") {
        if (typeof payload !== "string" || Buffer.byteLength(payload) > 2 * 1024 * 1024)
          throw new Error("无效的会话缓存内容");
        const version = createHash("sha256").update(payload).digest("hex");
        return entry.write(version, "application/json", Buffer.from(payload));
      }
      if (action !== "get") throw new Error("无效的会话缓存操作");
      const data = await entry.read();
      if (!data || current !== owner || !entry.current()) return;
      await entry.touch();
      if (current === owner && entry.current()) return data.body.toString("utf8");
    }
  };
}

module.exports = { createConversationCache };
