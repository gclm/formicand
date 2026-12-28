// Pure text rules shared by the transcript projections and the renderer.
// Pi appends these notices outside the selected lines, after two newlines.
const readNotice =
  /\r?\n\r?\n\[(?:([1-9]\d*) more lines in file|Showing lines ([1-9]\d*)-([1-9]\d*)(?: of ([1-9]\d*))?(?: \(\d+(?:\.\d+)?(?:B|KB|MB) limit\))?)\. Use offset=([1-9]\d*) to continue\.\]$/;
const listNotice =
  /\r?\n\r?\n\[(?:[1-9]\d* (?:entries|results) limit reached(?:\. Use limit=[1-9]\d* for more(?:, or refine pattern)?)?(?:\. \d+(?:\.\d+)?(?:B|KB|MB) limit reached)?|\d+(?:\.\d+)?(?:B|KB|MB) limit reached)\]$/;
const findNotice = /(?:^|\r?\n)\[Results truncated\. Narrow the pattern or path\.\]$/;

/** @param {string} text */
export function lineCount(text) {
  return text ? (text.match(/\r\n?|\n/g)?.length ?? 0) + (/[\n\r]$/.test(text) ? 0 : 1) : 0;
}

/**
 * Check the continuation against the selected lines. A tool end event can
 * arrive without its arguments, so the next offset also identifies the start.
 * @param {string} text
 * @param {number} [offset]
 * @param {number} [originalLines] Queen can retain fewer lines than Pi read.
 */
export function readExcerpt(text, offset, originalLines) {
  const match = readNotice.exec(text);
  if (match) {
    const body = text.slice(0, match.index);
    // Pi joins selected lines with LF, including an empty last selected line.
    const lines = originalLines ?? (body.match(/\n/g)?.length ?? 0) + 1;
    const next = Number(match[5]);
    const start = next - lines;
    const more = match[1] ? Number(match[1]) : match[4] ? Number(match[4]) - next + 1 : true;
    if (
      Number.isSafeInteger(next) &&
      start > 0 &&
      (offset === undefined || start === offset) &&
      (!match[2] || (start === Number(match[2]) && next === Number(match[3]) + 1)) &&
      (more === true || (Number.isSafeInteger(more) && more > 0))
    )
      return { body, lines, start, more };
  }
  return { body: text, lines: lineCount(text) };
}

/**
 * @param {string} name
 * @param {string} text
 */
export function fileListing(name, text) {
  const notice =
    (name === "find" || name === "ls") &&
    (listNotice.exec(text) || (name === "find" && findNotice.exec(text)));
  const body = (notice ? text.slice(0, notice.index) : text).trim();
  const entries =
    !body ||
    /^(?:No files found(?: matching pattern)?|Directory is empty|\(empty directory\))\.?$/i.test(body)
      ? []
      : body.split(/\r?\n/).filter((entry) => entry.trim());
  return { entries, notice: notice ? notice[0] : "" };
}

/** @param {string} text */
export function noteHeading(text) {
  const content = text.trimStart();
  const end = content.search(/[\r\n]/);
  const first = end === -1 ? content : content.slice(0, end);
  const title = first
    .replace(/^(?:>+[ \t]*|#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)*/, "")
    .trim();
  return { title, body: end === -1 ? "" : content.slice(end).replace(/^[\r\n]+/, "") };
}

/**
 * Split unified diffs without normalising the source used for copy. Models and
 * older tools sometimes omit git headers, hunk ranges or both. Respect declared
 * ranges so a removed "-- title" followed by an added "++ title" stays content.
 * The event summary only needs counts, not an object for each line.
 * @param {string} text
 * @param {boolean} [withRows]
 */
export function readPatch(text, withRows = false) {
  const files = [];
  let start = 0;
  let path = "";
  let rows = [];
  let added = 0;
  let removed = 0;
  let oldLine = 1;
  let newLine = 1;
  let before = 0;
  let after = 0;
  let header = false;
  let body = false;
  /** @param {number} end */
  function finish(end) {
    files.push({ path, text: text.slice(start, end), added, removed, rows });
    start = end;
    path = "";
    rows = [];
    added = removed = before = after = 0;
    oldLine = newLine = 1;
    header = body = false;
  }
  const lines = text.matchAll(/([^\n]*)\n|([^\n]+)$/g);
  for (const match of lines) {
    const raw = (match[1] ?? match[2]).replace(/\r$/, "");
    if (raw.startsWith("diff --git ")) {
      if (match.index) finish(match.index);
      path = /^diff --git a\/(.+) b\/(.+)$/.exec(raw)?.[2] ?? "";
      continue;
    }
    if (!body && /^(index |new file mode |deleted file mode |similarity index |rename (from|to) )/.test(raw))
      continue;
    const from = raw.startsWith("--- ");
    if (before <= 0 && after <= 0 && (from || raw.startsWith("+++ "))) {
      if (from && (header || body)) finish(match.index);
      header = true;
      const target = raw
        .slice(4)
        .split("\t", 1)[0]
        .trim()
        .replace(/^[ab]\//, "");
      if (target && target !== "/dev/null" && (!from || !path)) path = target;
      continue;
    }
    body = true;
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      before = Number(hunk[2] ?? 1);
      after = Number(hunk[4] ?? 1);
      if (withRows) rows.push({ kind: "hunk", text: raw });
    } else if (raw.startsWith("\\")) {
      if (withRows) rows.push({ kind: "note", text: raw });
    } else if (raw.startsWith("+")) {
      added++;
      after--;
      if (withRows) rows.push({ kind: "add", text: raw.slice(1), newNumber: newLine++ });
    } else if (raw.startsWith("-")) {
      removed++;
      before--;
      if (withRows) rows.push({ kind: "remove", text: raw.slice(1), oldNumber: oldLine++ });
    } else {
      before--;
      after--;
      if (withRows)
        rows.push({
          kind: "context",
          text: raw.startsWith(" ") ? raw.slice(1) : raw,
          oldNumber: oldLine++,
          newNumber: newLine++
        });
    }
  }
  finish(text.length);
  return {
    files,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0)
  };
}
