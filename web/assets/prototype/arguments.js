// A tool delta can split any escape, number or key. Frame only the containers
// in the design protocol and let JSON.parse validate each closed value. Never
// repair a partial layer into something drawable or reparse the growing prefix.
export function designArguments(accept) {
  let bytes = 0,
    quoted = false,
    escaped = false,
    depth = 0,
    ended = false;
  const encoder = new TextEncoder();
  const stack = [];
  const top = () => stack.at(-1);
  function parse(text) {
    try {
      return JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  function flush(part) {
    const text = part.text.trim();
    part.text = "";
    if (!text || part.kind === "boards") return;
    if (part.kind === "root" || part.kind === "board") {
      const pair = parse("{" + text + "}");
      if (!pair || Object.keys(pair).length !== 1) return;
      const [key] = Object.keys(pair);
      if (part.kind === "root") {
        if (["action", "title", "artifactPath"].includes(key)) accept(key, pair[key]);
      } else {
        part.header[key] = pair[key];
        part.dirty = true;
      }
    } else {
      const value = parse(text);
      if (value !== undefined) accept(part.kind, value, part.index);
    }
  }
  function header(part) {
    if (part.dirty) accept("board", { ...part.header }, part.index);
    part.dirty = false;
  }
  return (delta) => {
    if (ended || typeof delta !== "string") return;
    bytes += encoder.encode(delta).length;
    if (bytes > 2 * 1024 * 1024) {
      ended = true;
      stack.length = 0;
      return;
    }
    for (const c of delta) {
      const part = top();
      if (!part) {
        if (c === "{") stack.push({ kind: "root", text: "" });
        else if (c.trim()) return void (ended = true);
        continue;
      }
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "[" || c === "{") {
        if (!depth && part.kind === "boards" && c === "{") {
          if (part.count >= 100) return void (ended = true);
          stack.push({ kind: "board", index: part.count++, text: "", header: Object.create(null) });
          continue;
        }
        if (!depth && c === "[" && (part.kind === "root" || part.kind === "board")) {
          const key = parse(part.text.trim().replace(/:\s*$/, ""));
          if (part.kind === "board" ? key === "layers" : ["boards", "changes", "remove"].includes(key)) {
            if (key === "layers") header(part);
            part.text = "";
            stack.push({ kind: key, index: part.index, text: "", count: 0 });
            continue;
          }
        }
        depth++;
      } else if (c === "]" || c === "}") {
        if (!depth) {
          flush(part);
          if (part.kind === "board") {
            header(part);
            accept("endBoard", undefined, part.index);
          }
          stack.pop();
          if (!stack.length) return void (ended = true);
          continue;
        }
        depth--;
        if (!depth && (part.kind === "layers" || part.kind === "changes")) {
          part.text += c;
          flush(part);
          continue;
        }
      } else if (c === "," && !depth) {
        flush(part);
        continue;
      }
      part.text += c;
    }
  };
}
