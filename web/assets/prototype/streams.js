import { reviewForMessage } from "../../../src/kit/prototype/review.js";
import { runtimeLogIndex, isMachineTurn } from "../conversation.js";
import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { designArguments } from "./arguments.js";
import { prototypeReceipt, publishedPrototypes } from "./messages.js";

// No file, attachment id or localStorage entry exists for a draft. The call's
// start event ties its card to the right round even after a history refresh.
export function createDesignStreams({ progress, finish, open, begin }) {
  const cards = new Map(),
    writing = new Map(),
    calls = new Map(),
    // A resident run may span several user requests. Remember the first
    // offer even if it was declined or the user switches conversations.
    lastOffered = new Map();
  let taskId,
    runId,
    request,
    highWater = -1,
    knownArtifacts,
    snapshot;
  function offer(card) {
    const previous = lastOffered.get(card.runId);
    const position = card.requestPosition ?? request?.position ?? -1;
    if (card.startIndex === undefined || position > card.startIndex) return;
    if (previous !== undefined && position <= previous) return;
    lastOffered.set(card.runId, card.startIndex);
    begin?.(card);
  }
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
    taskId = runId = snapshot = knownArtifacts = request = undefined;
    highWater = -1;
  }
  function rememberRequest(message, position) {
    if (!message || isMachineTurn(message)) return;
    const review = reviewForMessage(message);
    if (review === undefined) return;
    request = { position, review };
    return true;
  }
  function start(record, event, startIndex) {
    const card = {
      key: record.eventId,
      startIndex,
      taskId,
      runId,
      requestPosition: request?.position ?? -1,
      review: request?.review,
      callId: event.id,
      index: event.contentIndex,
      status: "drawing",
      ops: [],
      dirty: false
    };
    card.read = designArguments((kind, value, index) => {
      if (kind === "action") {
        if ((value === "create" && !card.review) || value === "revise") card.action = value;
        else return;
      } else if (kind === "title") {
        if (!card.review && typeof value === "string" && value.trim() && value.length <= 64)
          card.title = value.trim();
      } else if (kind === "artifactPath") {
        card.base = prototypeReference(value);
      } else {
        if (card.ops.length >= 8000) return;
        card.ops.push({ kind, value, index });
        if (
          kind !== "board" ||
          (card.review && !card.review.boards.has(value.id)) ||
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
    if (event?.type === "message_start" || event?.type === "message_end")
      rememberRequest(event.message, position);
    const update = event?.assistantMessageEvent;
    if (update?.type === "toolcall_start" && update.toolName === "design_prototype" && update.id) {
      start(record, update, position);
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
      if (card.action === "create" && card.current) offer(card);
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
    if (event?.toolName === "design_prototype") {
      const card = calls.get(event.toolCallId);
      if (!card) return;
      if (prototypeReceipt(event)) card.result = record;
      else if (event.type === "tool_execution_end" && !card.result) end(card, "failed");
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
  // A fast call may settle before the live stream delivers its first board.
  // A compact history keeps the call start and receipt but drops the deltas.
  // Only consider new, verified V1s arriving while this run is in view.
  function offerPublished(detail, records) {
    if (!detail.artifacts?.length) return;
    const added = detail.artifacts.filter(
      (item) => !knownArtifacts.has(item.artifactId) && prototypeReference(item.relativePath)?.version === 1
    );
    if (!added.length) return;
    // Search newest first, but account for every verified file in the batch.
    const pending = new Map();
    let remaining = added.length;
    for (let i = records.length - 1; i >= 0; i--) {
      const entry = records[i];
      if (entry.agentId && entry.agentId !== "main") continue;
      if (entry.runId !== runId) break;
      const event = entry.payload;
      const receipt = prototypeReceipt(event);
      if (receipt && publishedPrototypes([entry], taskId, added).has(receipt.artifactPath))
        pending.set(event.toolCallId, receipt);
      const update = event?.assistantMessageEvent;
      if (
        update?.type !== "toolcall_start" ||
        update.toolName !== "design_prototype" ||
        !pending.has(update.id)
      )
        continue;
      const { artifactId, artifactPath } = pending.get(update.id);
      pending.delete(update.id);
      if (knownArtifacts.has(artifactId)) continue;
      knownArtifacts.add(artifactId);
      offer({
        key: entry.eventId,
        startIndex: runtimeLogIndex(entry),
        taskId,
        runId,
        path: artifactPath,
        status: "published"
      });
      if (--remaining === 0) break;
    }
  }

  function sync(detail) {
    if (!detail?.task) return;
    const task = detail.task;
    if (taskId !== task.taskId) {
      reset();
      taskId = task.taskId;
    }
    // The navigation placeholder has no artifact index. Treating it as a
    // baseline would reopen historical deliveries as soon as the task loads.
    if (detail.loading) return;
    // A file can precede its receipt. Keep the run's baseline until both arrive.
    // On navigation, the initial detail is history. On a new run in the same
    // conversation, use the previous detail so even an instant V1 is eligible.
    if (!snapshot || runId !== task.activeRunId)
      knownArtifacts = new Set((snapshot ?? detail).artifacts?.map((item) => item.artifactId));
    if (runId !== task.activeRunId) {
      resolve(detail.artifacts);
      cancel(task.status === "failed" ? "failed" : "stopped");
      runId = task.activeRunId;
      const lastUser = detail.messages?.findLast((m) => m.role === "user" && !m.pending && !isMachineTurn(m));
      request = { position: -1, review: reviewForMessage(lastUser) };
      highWater = -1;
    }
    if (detail !== snapshot && runId) {
      const records = detail.runtimeEvents ?? [];
      // A detail read may win the race with SSE. Only the current, open
      // message has live arguments. Never replay an interrupted log on boot.
      let from = records.length;
      while (from) {
        const entry = records[from - 1];
        if (entry.agentId && entry.agentId !== "main") {
          from--;
          continue;
        }
        if (entry.runId !== runId || runtimeLogIndex(entry) <= highWater) break;
        if (!calls.size && ["message_end", "turn_end", "agent_end"].includes(entry.payload?.type)) break;
        from--;
      }
      // Recover the request on re-entry. A fast delivery may also be the
      // first snapshot of a new request on the same resident run.
      const previous = lastOffered.get(runId);
      if (!calls.size && (detail.runtime?.active || previous !== undefined)) {
        const floor = Math.max(highWater, request.position, detail.runtime?.active ? -1 : previous);
        for (let i = from - 1; i >= 0; i--) {
          const entry = records[i];
          if (entry.agentId && entry.agentId !== "main") continue;
          const position = runtimeLogIndex(entry);
          if (entry.runId !== runId || position <= floor) break;
          if (rememberRequest(entry.payload?.message, position)) break;
        }
      }
      if (calls.size || detail.runtime?.active) for (; from < records.length; from++) receive(records[from]);
      offerPublished(detail, records);
    }
    snapshot = detail;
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
    dismiss() {
      // Closing even an empty canvas before the first frame is a choice
      // for this request. A later user message may open a preview again.
      if (runId && (snapshot?.runtime?.active || calls.size))
        lastOffered.set(runId, Math.max(lastOffered.get(runId) ?? -1, highWater, request?.position ?? -1));
    },
    find: (key) => cards.get(key),
    // The reader can select a published card before any tool arguments
    // arrive. Hold it for this request only, including follow-up repairs.
    pinVersion() {
      if (!snapshot?.runtime?.active && !calls.size) return;
      const current = request;
      return () => request === current;
    },
    revision(path) {
      for (const card of calls.values())
        if (card.action === "revise" && card.base?.path === path) return card;
    },
    open(key) {
      const card = cards.get(key);
      if (card?.status === "drawing") open(card);
    },
    current() {
      return Array.from(cards.values()).findLast((card) => card.status === "drawing");
    }
  };
}
