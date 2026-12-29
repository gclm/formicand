import { isMachineTurn, runtimeLogIndex } from "../conversation.js";
import { prototypeReceipt, savedPrototypeArtifact } from "./messages.js";

// A single resident run can span many requests. Receipts say which request
// saved a file. Only an authoritative artifact index makes it openable.
export function createDesignStreams({ begin, change }) {
  let taskId,
    runId,
    snapshot,
    activation,
    preparing = false,
    firstPath,
    highWater = -1,
    request = -1;
  const known = new Set(),
    pending = new Map(),
    paths = new Set(),
    offered = new Map();
  function resetRequest() {
    activation = firstPath = undefined;
    preparing = false;
    pending.clear();
    paths.clear();
  }
  function reset() {
    taskId = runId = snapshot = undefined;
    highWater = request = -1;
    known.clear();
    resetRequest();
  }
  function remember(messageId) {
    offered.set(runId, {
      through: Math.max(request, highWater, offered.get(runId)?.through ?? -1),
      messageId
    });
    if (offered.size > 128) offered.delete(offered.keys().next().value);
  }
  function offer(path) {
    if (offered.has(runId) && request <= offered.get(runId).through) return;
    remember();
    begin({ path, taskId, runId });
  }
  function prepare() {
    if (preparing || paths.size) return;
    preparing = true;
    if (snapshot?.runtime?.active) {
      change?.();
      offer();
    }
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
      resetRequest();
      return;
    }
    // A listing or another group's activation can also report design as enabled.
    // Match the explicit selection to its successful (possibly compacted) result.
    if (event?.toolName === "enable_tools") {
      if (event.type === "tool_execution_start") {
        activation =
          Array.isArray(event.args?.groups) && event.args.groups.includes("design")
            ? event.toolCallId
            : undefined;
      } else if (event.type === "tool_execution_end" && activation && activation === event.toolCallId) {
        activation = undefined;
        const groups = event.result?.details?.groups ?? event.toolSummary?.enabledGroups;
        if (!event.isError && groups?.design?.enabled === true) prepare();
      }
      return;
    }
    // A follow-up can reuse the previous turn's tools without activating them again.
    if (event?.toolName === "design_execute" && event.type === "tool_execution_start") {
      prepare();
      return;
    }
    const receipt = prototypeReceipt(event);
    if (!receipt) return;
    const first = !paths.size;
    paths.add(receipt.artifactPath);
    if (preparing || !known.has(receipt.artifactId)) pending.set(receipt.artifactId, receipt);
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
      resetRequest();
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
      if (!detail.runtime?.active) resetRequest();
      for (const item of artifacts) known.add(item.artifactId);
    }
    let path;
    for (const [id, receipt] of pending) {
      const artifact = savedPrototypeArtifact(receipt, taskId, artifacts);
      if (!artifact) continue;
      // A revision reuses both path and ID. Before handing off the prepared
      // canvas, wait for the index matching the most recent save.
      if (preparing && receipt.sha256 && artifact.sha256 && receipt.sha256 !== artifact.sha256) continue;
      known.add(id);
      pending.delete(id);
      path = artifact.relativePath;
    }
    if (path) firstPath ??= path;
    if (path || !detail.runtime?.active) preparing = false;
    change?.();
    if (path || preparing) offer(path);
  }
  function drawing() {
    return Boolean(snapshot?.runtime?.active && runId && (preparing || paths.size));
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
  return { reset, receive, sync, active, dismiss, drawing, firstPath: () => firstPath };
}
