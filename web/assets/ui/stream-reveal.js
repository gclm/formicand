/** Whether `text` currently ends inside an unclosed fenced code block. */
function openFence(text) {
  let open = "";
  for (const line of String(text ?? "").split("\n")) {
    const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    if (!open) open = match[1];
    else if (match[1][0] === open[0] && match[1].length >= open.length && !match[2].trim()) open = "";
  }
  return open;
}

export function hasOpenFence(text) {
  return Boolean(openFence(text));
}

/**
 * Close what a half-arrived reply leaves open and hold back what cannot render
 * yet, so streaming never shows raw markdown: an open code fence or inline
 * code, an unpaired `**`, a list or heading marker with nothing after it, and
 * a table before its separator row or with a half-written last row.
 */
export function completeMarkdown(text) {
  let lines = String(text).split("\n");
  const fence = openFence(text);
  if (fence) return `${text}\n${fence}`;
  let last = lines.at(-1);
  if (/^\s*(#{1,6}|[-*+]|\d+[.)]?|>|`{1,2}|\*{1,2})\s*$/.test(last) && lines.length > 1) {
    lines.pop();
    last = lines.at(-1);
  }
  if (/^\s*\|/.test(last)) {
    let start = lines.length - 1;
    while (start > 0 && /^\s*\|/.test(lines[start - 1])) start -= 1;
    const rows = lines.slice(start);
    if (rows.length < 2 || !/^\s*\|[\s|:-]+\|?\s*$/.test(rows[1])) lines = lines.slice(0, start);
    else if (!/\|\s*$/.test(last)) lines.pop();
  }
  let out = lines.join("\n");
  const tail = lines.at(-1) || "";
  if ((tail.match(/`/g) || []).length % 2) out += "`";
  if ((tail.match(/\*\*/g) || []).length % 2) out += "**";
  return out;
}

/**
 * Use the first wait to load the face for bold text and file references.
 * A first token containing a reference should not rewrap when the font
 * arrives. Do not request it just for opening a project or reading history.
 */
export function createStreamReveal() {
  let requested = false;
  return {
    apply(scroll, roots) {
      if (requested || !scroll.ownerDocument?.fonts) return;
      const rows = roots[0] === scroll ? scroll.children : roots;
      if (!Array.prototype.some.call(rows, (row) => row.dataset?.answerKind === "pending")) return;
      requested = true;
      void scroll.ownerDocument.fonts.load('600 13px "Formicand Text"').catch((error) => {
        console.warn("Unable to load reply font", error);
      });
    }
  };
}
