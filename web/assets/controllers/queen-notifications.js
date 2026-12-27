/** Only a new outcome or a new question matters. A file transfer, receipt,
 * reconnection or progress update may all repeat the same work state. */
export function queenWorkSound(previous, work) {
  const sameRun = previous && previous.runId === work.runId;
  if (sameRun && previous.state === work.state) {
    if (work.state !== "asking") return;
    if (!work.questions?.some((q) => !previous.questions?.some((seen) => seen.id === q.id))) return;
  }
  if (work.state === "undelivered") return "failed";
  if (!["asking", "done", "failed"].includes(work.state)) return;
  return work.state === "asking" ? "question" : work.state;
}

/** The same work can also deliver a receipt or start a node report in chat.
 * Only an owner's own turn can produce a separate reply sound. */
export function queenTurnSound(turn) {
  if (turn.stopped || turn.message?.from !== "owner") return;
  if (turn.errors.length) return "failed";
  const last = turn.events.findLastIndex((record) => record.type === "message_end");
  if (last < (turn.retryStart ?? 0)) return;
  const content = turn.events[last].message?.content;
  if (
    Array.isArray(content) &&
    content.some((part) => part?.type === "text" && typeof part.text === "string" && part.text.trim())
  )
    return "reply";
}
