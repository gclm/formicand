// Parse errors from providers can include an entire malformed tool envelope.
// Apply the same bound to Pi's retry message and pre-validation stream events.
export function argumentFailure(message: string) {
  const marker = "\n\nReceived arguments:\n";
  const at = message.indexOf(marker);
  if (at < 0) return message.slice(0, 320);
  const cause = message.slice(0, at);
  const raw = message.slice(at + marker.length);
  const position = /position (\d+)/i.exec(cause);
  const start = Math.max(0, (position ? Number(position[1]) : raw.length) - 120);
  return (
    cause.slice(0, 180) +
    " (" +
    Buffer.byteLength(raw) +
    " bytes). Near " +
    raw.slice(start, start + 240) +
    ". Resend only the last short batch."
  );
}

export function compactDesignCall(call: Record<string, unknown>) {
  if (
    typeof call.argumentsError !== "string" ||
    ![
      "design_execute",
      "design_context",
      "design_style",
      "design_help",
      "design_document",
      "design_read_skill",
      "design_browser",
      "design_comments"
    ].includes(String(call.name))
  )
    return call;
  return { ...call, arguments: {}, argumentsError: argumentFailure(call.argumentsError) };
}
