import { isMachineTurn, runtimeLogIndex } from "../conversation.js";
import { prototypeReceipt, savedPrototypes } from "./messages.js";

// A single resident run can span many requests. Receipts say which request
// saved a file. Only an authoritative artifact index makes it openable.
export function createDesignStreams({ begin, change }) {
  let taskId,
    runId,
    snapshot,
    highWater = -1,
    request = -1;
  const known = new Set(),
    pending = new Map(),
    paths = new Set(),
    offered = new Map();
  function reset() {
    taskId = runId = snapshot = undefined;
    highWater = request = -1;
    known.clear();
    pending.clear();
    paths.clear();
  }
  function remember(messageId) {
    offered.set(runId, {
      through: Math.max(request, highWater, offered.get(runId)?.through ?? -1),
      messageId
    });
    if (offered.size > 128) offered.delete(offered.keys().next().value);
  }
  function receive(record) {
    if (record.taskId !== taskId || record.runId !== runId || (record.agentId && record.agentId !== "main"))
      return;
    const index = runtimeLogIndex(record);
    if (index !== undefined) {
      if (index <= highWater) return;
      highWater = index;
    }
    const event = record.payload;
    if (
      event?.message?.role === "user" &&
      !isMachineTurn(event.message) &&
      (event.type === "message_start" || event.type === "message_end")
    ) {
      request = highWater;
      // A user can close the empty canvas after sending, before the runtime
      // echoes the saved message. Its start and end still belong to that turn.
      const prior = offered.get(runId);
      if (prior?.messageId && prior.messageId === event.message.id)
        prior.through = Math.max(prior.through, request);
      paths.clear();
      pending.clear();
      return;
    }
    const receipt = prototypeReceipt(event);
    if (!receipt) return;
    const first = !paths.size;
    paths.add(receipt.artifactPath);
    if (!known.has(receipt.artifactId)) pending.set(receipt.artifactId, record);
    if (first) change?.();
  }
  function sync(detail) {
    if (!detail?.task || detail.loading || snapshot === detail) return;
    if (taskId !== detail.task.taskId) {
      reset();
      taskId = detail.task.taskId;
    }
    const artifacts = detail.artifacts ?? [];
    if (runId !== detail.task.activeRunId) {
      runId = detail.task.activeRunId;
      paths.clear();
      pending.clear();
      highWater = request = -1;
    }
    const initial = !snapshot;
    snapshot = detail;
    // Consume only the new tail. Detail may beat SSE or coalesce many saves.
    const events = detail.runtimeEvents ?? [];
    let from = events.length;
    while (from > 0) {
      const entry = events[from - 1];
      if (entry.runId === runId && runtimeLogIndex(entry) <= highWater) break;
      from--;
      if (
        entry.runId === runId &&
        entry.payload?.message?.role === "user" &&
        (!entry.agentId || entry.agentId === "main") &&
        !isMachineTurn(entry.payload.message)
      )
        break;
    }
    for (; from < events.length; from++) receive(events[from]);
    if (initial) {
      if (!detail.runtime?.active) {
        paths.clear();
        pending.clear();
      }
      for (const item of artifacts) known.add(item.artifactId);
    }
    let path;
    for (const [id, event] of pending) {
      const [current] = savedPrototypes([event], taskId, artifacts).keys();
      if (!current) continue;
      known.add(id);
      pending.delete(id);
      path = current;
    }
    change?.();
    if (path && (!offered.has(runId) || request > offered.get(runId).through)) {
      remember();
      begin({ path, taskId, runId });
    }
  }
  function drawing() {
    return Boolean(snapshot?.runtime?.active && runId && paths.size);
  }
  function active(path, detail) {
    return (
      drawing() && detail?.task?.activeRunId === runId && detail.task.taskId === taskId && paths.has(path)
    );
  }
  function dismiss() {
    if (!runId || !snapshot?.runtime?.active) return;
    const user = snapshot.messages?.findLast(
      (message) => message.role === "user" && !message.pending && !isMachineTurn(message)
    );
    remember(user?.id);
  }
  return { reset, receive, sync, active, dismiss, drawing };
}
