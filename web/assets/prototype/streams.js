import { runtimeLogIndex } from "../conversation.js";
import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { designArguments } from "./arguments.js";
import { publishedPrototypes } from "./messages.js";

// No file, attachment id or localStorage entry exists for a draft. The call's
// start event ties its card to the right round even after a history refresh.
export function createDesignStreams({ progress, finish, open, begin }) {
  const cards = new Map(),
    writing = new Map(),
    calls = new Map(),
    // Kept across conversations: a design opens by itself only once.
    begun = new Set();
  let taskId,
    runId,
    highWater = -1,
    snapshot;
  function end(card, status, path) {
    card.status = status;
    card.path = path;
    calls.delete(card.callId);
    if (writing.get(card.index) === card) writing.delete(card.index);
    card.read = undefined;
    if (card.action) finish(card);
    card.ops = [];
    card.result = undefined;
  }
  function cancel(status = "stopped") {
    const hadCard = Boolean(cards.size && calls.size);
    for (const card of calls.values()) end(card, status);
    return hadCard;
  }
  function reset() {
    // Leaving a conversation closes the view only. Its active run can be
    // reconstructed from the next detail snapshot, just as after a reload.
    writing.clear();
    calls.clear();
    cards.clear();
    taskId = runId = snapshot = undefined;
    highWater = -1;
  }
  function start(record, event) {
    const card = {
      key: record.eventId,
      taskId,
      runId,
      callId: event.id,
      index: event.contentIndex,
      status: "drawing",
      ops: [],
      dirty: false
    };
    card.read = designArguments((kind, value, index) => {
      if (kind === "action") {
        if (value === "create" || value === "revise") card.action = value;
        else return;
      } else if (kind === "title") {
        if (typeof value === "string" && value.trim() && value.length <= 64) card.title = value.trim();
      } else if (kind === "artifactPath") {
        card.base = prototypeReference(value);
      } else {
        if (card.ops.length >= 8000) return;
        card.ops.push({ kind, value, index });
        if (
          kind !== "board" ||
          typeof value.name !== "string" ||
          !value.name.trim() ||
          value.name.length > 100
        )
          return;
        card.current = { index, name: value.name };
      }
      card.dirty = true;
    });
    writing.set(card.index, card);
    calls.set(card.callId, card);
  }
  // Return true for an argument fragment consumed by the canvas. Reproject
  // the chat only on a change to the card, never on each token or each layer.
  function receive(record) {
    if (record.taskId !== taskId || record.runId !== runId || (record.agentId && record.agentId !== "main"))
      return;
    const position = runtimeLogIndex(record);
    if (position === undefined) {
      if (record.type === "main.run_failed") cancel("failed");
      if (["main.run_cancelled", "main.run_stopped"].includes(record.type)) cancel();
      return;
    }
    if (position <= highWater) return;
    highWater = position;
    const event = record.payload;
    const update = event?.assistantMessageEvent;
    if (update?.type === "toolcall_start" && update.toolName === "design_prototype" && update.id) {
      start(record, update);
      return;
    }
    if (!calls.size) return;
    if (update?.type === "toolcall_delta") {
      const card = writing.get(update.contentIndex);
      if (!card) return;
      const before = card.ops.length;
      card.read(update.delta);
      if (!card.action) return true;
      const changed = card.dirty;
      card.dirty = false;
      if (changed) cards.set(card.key, card);
      if (changed || card.ops.length !== before) progress(card);
      if (card.action === "create" && card.current && !begun.has(card.key)) {
        begun.add(card.key);
        begin(card);
      }
      return changed ? "card" : true;
    }
    if (update?.type === "toolcall_end") {
      const card = writing.get(update.contentIndex);
      if (!card) return;
      const args = update.toolCall?.arguments;
      if (card.action === "revise" && args?.action === "revise" && !update.toolCall.detailOmitted) {
        card.base ??= prototypeReference(args.artifactPath);
        for (const kind of ["changes", "remove"]) {
          const count = card.ops.filter((op) => op.kind === kind).length;
          if (Array.isArray(args[kind]))
            for (const value of args[kind].slice(count)) card.ops.push({ kind, value });
        }
        progress(card);
      }
      writing.delete(card.index);
      card.read = undefined;
      if (!card.action) calls.delete(card.callId);
    }
    if (event?.type === "tool_execution_end" && event.toolName === "design_prototype") {
      const card = calls.get(event.toolCallId);
      if (!card) return;
      if (event.isError || !prototypeReference(event.result?.details?.artifactPath)) end(card, "failed");
      else card.result = record;
    }
    if (event?.type === "message_end" && event.message?.role === "assistant") {
      const reason = event.message.stopReason;
      if (reason === "aborted") cancel();
      else if (reason === "error" || reason === "length") cancel("failed");
    }
    if (event?.type === "auto_retry_start") cancel("failed");
    if (event?.type === "turn_end" || event?.type === "agent_end")
      for (const card of calls.values()) if (!card.result) end(card, "failed");
  }
  function sync(detail) {
    if (!detail?.task) return;
    const task = detail.task;
    if (taskId !== task.taskId) {
      reset();
      taskId = task.taskId;
    }
    if (runId !== task.activeRunId) {
      resolve(detail.artifacts);
      cancel(task.status === "failed" ? "failed" : "stopped");
      runId = task.activeRunId;
      highWater = -1;
    }
    if (detail !== snapshot && runId) {
      const records = detail.runtimeEvents ?? [];
      // A detail read may win the race with SSE. Only the current, open
      // message has live arguments. Never replay an interrupted log on boot.
      let from = records.length;
      while (from) {
        const entry = records[from - 1];
        if (entry.runId !== runId || runtimeLogIndex(entry) <= highWater) break;
        if (!calls.size && ["message_end", "turn_end", "agent_end"].includes(entry.payload?.type)) break;
        from--;
      }
      if (calls.size || detail.runtime?.active) for (; from < records.length; from++) receive(records[from]);
      snapshot = detail;
    }
    resolve(detail.artifacts);
    if (["failed", "cancelled", "paused", "completed"].includes(task.status))
      cancel(task.status === "failed" ? "failed" : "stopped");
  }
  function resolve(artifacts) {
    for (const card of calls.values()) {
      if (!card.result) continue;
      const [path] = publishedPrototypes([card.result], taskId, artifacts).keys();
      if (path) end(card, "published", path);
    }
  }
  return {
    sync,
    reset,
    receive,
    cancel,
    find: (key) => cards.get(key),
    revision(path) {
      for (const card of calls.values())
        if (card.action === "revise" && card.base?.path === path) return card;
    },
    open(key) {
      const card = cards.get(key);
      if (card?.status === "drawing") open(card);
    },
    inRound(records) {
      if (!cards.size) return [];
      const found = [];
      for (const r of records) {
        const card = cards.get(r.eventId);
        if (card && card.taskId === taskId) found.push(card);
      }
      // A run left in the background can still deliver a verified artifact.
      return found.filter(
        (card) =>
          card.status === "drawing" ||
          card.status === "published" ||
          !records.some(
            (r) =>
              r.payload?.type === "tool_execution_end" &&
              r.payload.toolCallId === card.callId &&
              !r.payload.isError &&
              r.payload.result?.details?.artifactId
          )
      );
    }
  };
}
