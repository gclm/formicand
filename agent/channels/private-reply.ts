import { attachmentFormat } from "../../src/kit/attachments/formats.js";
import type { Attachment } from "./reply-files.js";
import type { Part } from "./presentation.js";
import type { Provider } from "./transport.js";

/** Keep code samples and web links intact. Only local delivery markup is presentation. */
export function chatText(body: string, files: Attachment[] = []) {
  let view: string | undefined;
  let code: string | undefined;
  const missing = new Set<string>();
  const text = body
    .split(/\r?\n/)
    .flatMap((line) => {
      const fence = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(line);
      if (view) {
        if (fence?.[1] === view && !fence[2]) view = undefined;
        return [];
      }
      if (code) {
        if (fence?.[1] === code && !fence[2]) code = undefined;
        return [line];
      }
      if (fence) {
        if (["ui", "queen-jsx"].includes(fence[2])) {
          view = fence[1];
          return ["交互内容请在桌面 Queen 查看。"];
        }
        code = fence[1];
        return [line];
      }
      const standalone = line
        .trim()
        .replace(/^`([^`]+)`$/, "$1")
        .replaceAll("\\", "/");
      if (
        !/^https?:/i.test(standalone) &&
        files.some(
          ({ file }) =>
            standalone === file.name ||
            (standalone.endsWith("/" + file.name) && /^(?:[A-Za-z]:|[./~]|file:)/.test(standalone))
        )
      )
        return [];
      return [
        line.replace(
          /!?\[([^\]\n]*)\]\((<[^>]+>|[^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g,
          (match: string, _label: string, target: string) => {
            const path = target.replace(/^<|>$/g, "");
            if (/^(?:https?:|mailto:|\/\/)/i.test(path) || !attachmentFormat(path)) return match;
            if (!files.length) missing.add(path);
            return "";
          }
        )
      ];
    })
    .join("\n")
    .trim();
  return missing.size ? [text, "本条消息未附带文件，请在桌面 Queen 查看。"].filter(Boolean).join("\n") : text;
}

export function privateParts(provider: Provider, body: string, files: Attachment[], canUpload = true) {
  const parts: Part[] = [];
  let text = chatText(body, files);
  if (files.length && (!provider.sendFile || !canUpload)) {
    text = [text, "文件请在桌面 Queen 查看。"].filter(Boolean).join("\n");
    files = [];
  }
  // Keep rich text separate from plain photo captions. Never parse a partial fence.
  const formatted =
    provider.markdown &&
    text.length <= provider.limit &&
    /(?:^|\n)(?:#{1,6} |\s*[-*+] |\s*\d+\. |\s*> |\s*\|.*\|)|\*\*[^*]+\*\*|`|~~|\[[^\]]+\]\(https?:/i.test(
      text
    );
  if (formatted) parts.push({ text, view: { kind: "markdown" } });
  else if (files.length && text.length <= (provider.captionLimit ?? 0)) {
    parts.push({ text, attachment: files[0] });
    files = files.slice(1);
  } else {
    while (text.length > provider.limit) {
      let end = text.lastIndexOf("\n", provider.limit);
      if (end < provider.limit / 2) end = provider.limit;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      parts.push({ text: text.slice(0, end) });
      text = text.slice(end).replace(/^\n/, "");
    }
    if (text) parts.push({ text });
  }
  return parts.concat(files.map((attachment) => ({ text: "", attachment })));
}
