// A gap may include a rewrite even when the last change was only a rename.
export function catalogUpdate(previous, task) {
  return (
    task &&
    previous &&
    task.taskId === previous.taskId &&
    task.projectId === previous.projectId &&
    task.createdAt === previous.createdAt &&
    task.activeRunId === previous.activeRunId &&
    task.status === previous.status &&
    task.catalogOnlyVersion === task.version &&
    previous.version + 1 === task.version
  );
}

export function revision(task) {
  if (!task || task.version == null || task.archived || task.status === "queued") return;
  return JSON.stringify([
    task.taskId,
    task.projectId,
    task.createdAt,
    task.version,
    task.activeRunId,
    task.status
  ]);
}

export function createRecentConversations(api, { maxEntries = 6, maxBytes = 12 * 1024 * 1024 } = {}) {
  const recent = new Map();
  const pending = new Map();
  let intent;

  function cancelIntent() {
    if (!intent) return;
    clearTimeout(intent.timer);
    intent.controller.abort();
    intent = undefined;
  }

  function forget(taskId) {
    if (intent?.taskId === taskId) cancelIntent();
    recent.delete(taskId);
    pending.delete(taskId);
  }

  function matches(task, entry) {
    const version = revision(task);
    if (!entry || !version) return false;
    if (entry.revision === version) return true;
    if (!catalogUpdate(entry.detail?.task, task)) return false;
    entry.detail = { ...entry.detail, task };
    entry.revision = version;
    return true;
  }

  function reconcile(tasks, changedId) {
    if (
      intent &&
      (!changedId || changedId === intent.taskId) &&
      revision(tasks.find((item) => item.taskId === intent.taskId)) !== intent.revision
    )
      cancelIntent();
    for (const [id, entry] of recent) {
      if (changedId && id !== changedId) continue;
      const task = tasks.find((item) => item.taskId === id);
      if (!matches(task, entry)) recent.delete(id);
    }
    for (const [id, entry] of pending) {
      if (changedId && id !== changedId) continue;
      if (revision(tasks.find((item) => item.taskId === id)) !== entry.revision) pending.delete(id);
    }
  }

  function put(task, entry) {
    const { detail, pages } = entry;
    const snapshot = pages.snapshot(detail);
    if (!snapshot || snapshot.bytes > maxBytes) return;
    const item = { ...entry, ...snapshot, revision: revision(detail.task) };
    if (!matches(task, item)) return;
    recent.set(task.taskId, item);
    let total = 0;
    for (const item of recent.values()) total += item.bytes;
    for (const [id, item] of recent) {
      if (recent.size <= maxEntries && total <= maxBytes) break;
      total -= item.bytes;
      recent.delete(id);
    }
  }

  function take(task) {
    const entry = recent.get(task.taskId);
    recent.delete(task.taskId);
    if (matches(task, entry)) return entry;
  }

  async function fetchPage(taskId, headers, signal) {
    let bytes;
    const response = await api(`/api/tasks/${encodeURIComponent(taskId)}`, {
      headers,
      signal,
      onResponseSize: (size) => {
        bytes = size;
      }
    });
    return { response, bytes };
  }

  // One speculative read. Never select the row or open a second event stream.
  function prefetch(task, headers) {
    const version = revision(task);
    if (!version || recent.has(task.taskId) || pending.has(task.taskId) || intent?.revision === version)
      return;
    cancelIntent();
    const controller = new AbortController();
    const promise = fetchPage(task.taskId, headers, controller.signal);
    const reading = {
      taskId: task.taskId,
      revision: version,
      key: JSON.stringify(headers),
      controller,
      promise
    };
    intent = reading;
    void promise.then(
      ({ bytes }) => {
        if (intent !== reading) return;
        if (
          bytes > maxBytes ||
          task.status === "running" ||
          task.status === "waiting" ||
          task.pendingQuestion
        )
          return cancelIntent();
        // A click normally follows the hover directly. Don't keep a completed
        // response as a substitute for validating a much later visit.
        reading.timer = setTimeout(cancelIntent, 2000);
      },
      () => {
        // No reader has claimed the failure. A click will retry normally.
        if (intent === reading) intent = undefined;
      }
    );
  }

  // Share only the transport. Each selection owns its own render and SSE guards.
  function read(task, headers, navigation) {
    const { taskId } = task;
    const version = navigation && revision(task);
    const key = version && JSON.stringify(headers);
    const existing = pending.get(taskId);
    if (version && existing?.revision === version && existing.key === key) return existing.promise;
    pending.delete(taskId);
    const prepared = version && intent?.revision === version && intent.key === key ? intent : undefined;
    if (prepared) {
      clearTimeout(prepared.timer);
      intent = undefined;
    } else if (navigation || intent?.taskId === taskId) cancelIntent();
    const promise = (prepared?.promise ?? fetchPage(taskId, headers)).finally(() => {
      if (pending.get(taskId)?.promise === promise) pending.delete(taskId);
    });
    if (version) pending.set(taskId, { revision: version, key, promise });
    return promise;
  }

  return {
    put,
    take,
    matches,
    read,
    reconcile,
    forget,
    prefetch,
    clear() {
      cancelIntent();
      recent.clear();
      pending.clear();
    }
  };
}
