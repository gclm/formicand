// Only settled conversations can be shown before their next server check.
// A new catalog version can include a rewrite, even when the Run hasn't changed.
function revision(task) {
  if (
    !task ||
    task.version == null ||
    task.archived ||
    task.pendingQuestion ||
    task.status === "queued" ||
    task.status === "running" ||
    task.status === "waiting"
  )
    return;
  return JSON.stringify([task.taskId, task.projectId, task.version, task.activeRunId, task.status]);
}

export function createRecentConversations(api, { maxEntries = 6, maxBytes = 12 * 1024 * 1024 } = {}) {
  const recent = new Map();
  const pending = new Map();

  function forget(taskId) {
    recent.delete(taskId);
    pending.delete(taskId);
  }

  function matches(task, entry) {
    return entry && entry.revision === revision(task);
  }

  function reconcile(tasks, changedId) {
    for (const [id, entry] of [...recent, ...pending]) {
      if (changedId && id !== changedId) continue;
      const task = tasks.find((item) => item.taskId === id);
      if (!matches(task, entry)) forget(id);
    }
  }

  function put(task, entry) {
    const { detail, pages } = entry;
    const bytes = pages.retainedBytes(detail);
    const version = revision(task);
    if (
      !version ||
      revision(detail.task) !== version ||
      !detail.historyPage?.stamp ||
      detail.runtime?.active ||
      !detail.messages?.length ||
      !bytes ||
      bytes > maxBytes
    )
      return;
    recent.set(task.taskId, { ...entry, bytes, revision: version });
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

  // Share only the transport. Each selection owns its own render and SSE guards.
  function read(task, headers, navigation) {
    const { taskId } = task;
    const version = navigation && revision(task);
    const key = version && JSON.stringify(headers);
    const existing = pending.get(taskId);
    if (version && existing?.revision === version && existing.key === key) return existing.promise;
    pending.delete(taskId);
    let bytes;
    const promise = api(`/api/tasks/${encodeURIComponent(taskId)}`, {
      headers,
      onResponseSize: (size) => {
        bytes = size;
      }
    })
      .then((response) => ({ response, bytes }))
      .finally(() => {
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
    clear() {
      recent.clear();
      pending.clear();
    }
  };
}
