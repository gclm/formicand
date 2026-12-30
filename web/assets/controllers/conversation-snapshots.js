import { catalogUpdate, revision } from "./recent-conversations.js";
import { PAGE_SIZE } from "./conversation-pages.js";

const limit = 2 * 1024 * 1024;

function validTail(detail, task) {
  const p = detail?.historyPage;
  const key = revision(task);
  return (
    key &&
    (revision(detail?.task) === key || catalogUpdate(detail?.task, task)) &&
    p?.mode === "replace" &&
    p.limit === PAGE_SIZE &&
    /^[a-f0-9]{64}$/.test(p.digest) &&
    Array.isArray(detail.messages) &&
    detail.messages.length === p.messageCount &&
    Array.isArray(detail.runtimeEvents) &&
    detail.runtimeEvents.length === p.eventCount &&
    (detail.messages.length || detail.runtimeEvents.length) &&
    (detail.contextWindows === undefined || Array.isArray(detail.contextWindows)) &&
    (detail.events === undefined || Array.isArray(detail.events))
  );
}

// A cache miss, an unavailable disk and a damaged entry all leave the
// independent backend read in charge of the page.
export function createConversationSnapshots(cache, backend) {
  const scheduled = new Map();
  function failed(error) {
    console.warn("近期会话缓存不可用", error.name);
  }
  async function request(input) {
    const backendId = backend();
    if (!cache || !backendId) return;
    try {
      return await cache({ ...input, backendId });
    } catch (error) {
      failed(error);
    }
  }
  return {
    async read(task) {
      if (!revision(task)) return;
      const payload = await request({ action: "get", taskId: task.taskId });
      if (typeof payload !== "string" || !payload || payload.length > limit) return;
      try {
        const detail = JSON.parse(payload);
        if (!validTail(detail, task)) return;
        const {
          messages,
          runtimeEvents,
          events,
          contextWindows,
          historyPage,
          conversationVersion,
          contextUsage,
          storageRoot,
          runtime
        } = detail;
        return {
          detail: {
            task,
            messages,
            runtimeEvents,
            events,
            contextWindows,
            historyPage,
            conversationVersion,
            contextUsage,
            storageRoot,
            runtime
          },
          revision: revision(task),
          bytes: new TextEncoder().encode(payload).length
        };
      } catch (error) {
        failed(error);
      }
    },
    save(pages, detail) {
      if (!cache || !backend() || !revision(detail.task)) return;
      const tail = pages.tail(detail, limit);
      if (!validTail(tail, detail.task)) return;
      const { taskId } = detail.task;
      scheduled.set(taskId, tail);
      const write = () => {
        if (scheduled.get(taskId) !== tail) return;
        scheduled.delete(taskId);
        try {
          const payload = JSON.stringify(tail);
          if (payload.length <= limit && new TextEncoder().encode(payload).length <= limit)
            void request({ action: "put", taskId, payload });
          else void request({ action: "drop", taskId });
        } catch (error) {
          failed(error);
        }
      };
      if (globalThis.requestIdleCallback) globalThis.requestIdleCallback(write, { timeout: 800 });
      else queueMicrotask(write);
    },
    forget(taskId) {
      scheduled.delete(taskId);
      void request({ action: "drop", taskId });
    },
    reset(revoke = false) {
      scheduled.clear();
      if (revoke) void request({ action: "revoke" });
    }
  };
}
