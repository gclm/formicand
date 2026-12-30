export const PAGE_SIZE = 12;

// Each window keeps the server projection separate from live SSE additions.
// Reopening a saved window reuses its history and metadata revisions together.
export function createConversationPages() {
  let metadata, revision;
  let saved,
    limit = PAGE_SIZE;
  function reset() {
    saved = undefined;
    metadata = undefined;
    revision = undefined;
    limit = PAGE_SIZE;
  }
  function header(taskId, incremental) {
    const p = saved?.taskId === taskId && saved.page;
    if (!p || !incremental) return String(limit);
    return [
      limit,
      p.limit,
      p.stamp || "-",
      p.messageCount,
      p.eventCount,
      p.digest,
      Math.max(0, Math.floor(p.oldestTime || 0)),
      /^[a-zA-Z0-9._-]{1,256}$/.test(p.oldestRun ?? "") ? p.oldestRun : "-"
    ].join(";");
  }
  function adopt(taskId, detail, responseBytes = 0) {
    const patch = detail.metadataPatch;
    if (patch) {
      const {
        messages,
        runtimeEvents,
        contextWindows,
        events,
        historyPage,
        metadataPatch: _patch,
        ...changes
      } = detail;
      metadata = patch.base ? { ...metadata, ...changes } : changes;
      for (const key of patch.removed) delete metadata[key];
      revision = patch.revision;
      detail = { ...metadata, messages, runtimeEvents, contextWindows, events, historyPage };
    }
    const p = detail.historyPage;
    if (!p) {
      reset();
      return detail;
    }
    const previous = saved;
    if (p.mode === "unchanged") {
      // The server can change metadata without resending the history.
      previous.bytes = Math.max(previous.bytes, responseBytes);
      detail.historyPage = previous.page;
      detail.messages = previous.messages;
      detail.runtimeEvents = previous.records;
      detail.contextWindows = previous.windows;
      detail.events = previous.events;
    } else {
      if (p.mode === "prepend" || p.mode === "append") {
        responseBytes += previous.bytes;
        const prepend = p.mode === "prepend";
        detail.messages = prepend
          ? [...detail.messages, ...previous.messages]
          : [...previous.messages, ...detail.messages];
        detail.runtimeEvents = prepend
          ? [...detail.runtimeEvents, ...previous.records]
          : [...previous.records, ...detail.runtimeEvents];
      }
      saved = {
        taskId,
        page: p,
        bytes: responseBytes,
        messages: detail.messages,
        records: detail.runtimeEvents,
        events: detail.events,
        windows: detail.contextWindows
      };
    }
    return detail;
  }
  return {
    reset,
    headers(taskId, incremental) {
      return {
        "x-formicand-history": header(taskId, incremental),
        ...(incremental && saved?.taskId === taskId && revision
          ? { "x-formicand-detail-revision": revision }
          : {})
      };
    },
    adopt,
    expand() {
      if (!saved) return false;
      limit = saved.page.limit + PAGE_SIZE;
      return true;
    },
    // Only keep the unmodified server window. An optimistic edit can replace
    // the messages and the event stream can extend the visible records.
    snapshot(detail) {
      if (
        !saved?.bytes ||
        saved.messages !== detail.messages ||
        (!saved.messages.length && !saved.records.length)
      )
        return;
      const page = saved.page;
      // Running turns have a digest but no stable stamp. Their live tail
      // belongs to the stream, not to the cursor acknowledged by the server.
      const live = ["running", "waiting"].includes(detail.task.status) || detail.task.pendingQuestion;
      if (!live && (detail.runtime?.active || saved.records.length !== detail.runtimeEvents?.length)) return;
      if (
        !page.stamp &&
        !(
          live &&
          /^[a-f0-9]{64}$/.test(page.digest) &&
          page.messageCount === saved.messages.length &&
          page.eventCount === saved.records.length
        )
      )
        return;
      return {
        bytes: saved.bytes,
        detail: live
          ? {
              ...detail,
              runtimeEvents: saved.records.slice(),
              humanRequests: undefined
            }
          : detail
      };
    },
    // A restart opens the tail. Never serialize the expanded scrollback, the
    // mutable stream, uploads being composed or pending approval controls.
    tail(detail, maxBytes) {
      if (
        saved?.page.limit !== PAGE_SIZE ||
        !saved.bytes ||
        saved.bytes > maxBytes ||
        saved.messages !== detail.messages
      )
        return;
      const { taskId, projectId, createdAt, version, status, activeRunId } = detail.task;
      return {
        task: { taskId, projectId, createdAt, version, status, activeRunId },
        messages: saved.messages,
        runtimeEvents: saved.records,
        events: saved.events,
        contextWindows: saved.windows,
        historyPage: { ...saved.page, mode: "replace" },
        contextUsage: detail.contextUsage,
        storageRoot: detail.storageRoot,
        runtime: detail.runtime && { active: detail.runtime.active, mainRunning: detail.runtime.mainRunning },
        conversationVersion: detail.conversationVersion
      };
    },
    get savedCount() {
      return saved?.records.length ?? 0;
    }
  };
}

export function bindConversationScrollback(scroll, button, state, loadEarlier) {
  let last = scroll.scrollTop,
    loading = false;
  let selected, frame;
  const update = () => {
    const current = state.subagent || state.selected;
    if (selected !== current) {
      selected = current;
      last = scroll.scrollTop;
      cancelAnimationFrame(frame);
      frame = undefined;
    }
    const more = state.subagent
      ? state.subagent.firstPage > 0
      : state.selected && state.detail?.task?.taskId === state.selected && state.detail.historyPage?.hasMore;
    const hidden = !more || scroll.scrollTop > 96;
    if (button.hidden !== hidden) button.hidden = hidden;
  };
  async function load() {
    if (loading || button.hidden) return;
    loading = true;
    button.disabled = true;
    try {
      await loadEarlier();
    } finally {
      loading = false;
      button.disabled = false;
      update();
    }
  }
  scroll.addEventListener(
    "scroll",
    () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        update();
        const up = scroll.scrollTop < last;
        last = scroll.scrollTop;
        if (up && !button.hidden) void load();
      });
    },
    { passive: true }
  );
  button.addEventListener("click", () => void load());
  return update;
}

// Round the displacement symmetrically in device pixels. Rounding the absolute
// scrollTop instead loses a pixel on each round trip through a half-pixel change.
export function restoreAnchorTop(scroll, anchor, top) {
  const scale = globalThis.devicePixelRatio || 1;
  const delta = (anchor.getBoundingClientRect().top - top) * scale;
  scroll.scrollTop += (Math.sign(delta) * Math.round(Math.abs(delta))) / scale;
}

/** Capture immediately before painting, so scrolling during the network request is respected. */
export function historyScrollAnchor(scroll) {
  const top = scroll.getBoundingClientRect().top;
  const marker = Array.from(scroll.children).find(
    (el) => el.dataset.historyMessage && el.getBoundingClientRect().bottom > top
  );
  const height = scroll.scrollHeight,
    position = scroll.scrollTop;
  const key = marker?.dataset.historyMessage,
    offset = marker ? marker.getBoundingClientRect().top - top : 0;
  return () => {
    const node = key && Array.from(scroll.children).find((el) => el.dataset.historyMessage === key);
    if (node) restoreAnchorTop(scroll, node, scroll.getBoundingClientRect().top + offset);
    else scroll.scrollTop = position + scroll.scrollHeight - height;
  };
}

export function latestSavedUser(messages) {
  const u = messages?.findLast((m) => m.role === "user");
  return u ? JSON.stringify(u.id ?? u.timestamp ?? u.content) : "";
}
