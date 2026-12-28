import { Lexer, type Token, type MarkedToken } from "marked";

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Render only the syntax the recipient understands. Never pass through authored HTML or buttons. */
export function telegramHtml(source: string) {
  const tokens = Lexer.lex(source);
  const rich = tokens.some((t) => t.type === "table");
  return { rich, html: renderMarkdown(source, rich ? "rich" : "telegram", tokens) };
}

export function plainMarkdown(source: string, limit: number) {
  const plain = renderMarkdown(source, "plain");
  return plain && plain.length <= limit ? plain : source;
}

function renderMarkdown(
  source: string,
  format: "telegram" | "rich" | "slack" | "plain",
  parsed = Lexer.lex(source)
) {
  const slack = format === "slack";
  const plain = format === "plain";
  const rich = format === "rich";
  const text = plain ? (s: string) => s : escape;
  const wrap = (tag: string, marks: string, value: string) =>
    plain ? value : slack ? marks + value + marks : "<" + tag + ">" + value + "</" + tag + ">";
  const bold = (s: string) => wrap("b", "*", s);
  function render(tokens: Token[]): string {
    return tokens
      .map((item): string => {
        // This lexer has no extension tokens.
        const token = item as MarkedToken;
        const inner = () => ("tokens" in token && token.tokens ? render(token.tokens) : text(token.raw));
        switch (token.type) {
          case "paragraph":
            return rich ? "<p>" + inner() + "</p>" : inner() + "\n\n";
          case "space":
            return "";
          case "heading":
            return rich ? wrap("h" + String(token.depth), "", inner()) : bold(inner()) + "\n\n";
          case "hr":
            return "\n——\n";
          case "br":
            return "\n";
          case "code":
            return wrap("pre", "```", text(token.text)) + "\n\n";
          case "codespan":
            return wrap("code", "`", text(token.text));
          case "strong":
            return bold(inner());
          case "em":
            return wrap("i", "_", inner());
          case "del":
            return wrap("s", "~", inner());
          case "link":
          case "image": {
            const href = token.href;
            const label = inner();
            if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) return label;
            if (plain) return label === href ? label : label + " (" + href + ")";
            const url = escape(new URL(href).href);
            if (slack) return "<" + url.replaceAll("|", "%7C") + "|" + label.replaceAll("|", "｜") + ">";
            return '<a href="' + url + '">' + label + "</a>";
          }
          case "list": {
            const list = token.items
              .map((item, i) => {
                const value = render(item.tokens).trim();
                return rich
                  ? wrap("li", "", value)
                  : (token.ordered ? String(Number(token.start) + i) + ". " : "• ") + value;
              })
              .join("\n");
            return (rich ? wrap(token.ordered ? "ol" : "ul", "", list) : list) + "\n\n";
          }
          case "table": {
            const rows = [token.header, ...token.rows].map((row) => row.map((cell) => render(cell.tokens)));
            if (rich)
              return (
                "<table>" +
                rows
                  .map(
                    (row, i) => "<tr>" + row.map((cell) => wrap(i ? "td" : "th", "", cell)).join("") + "</tr>"
                  )
                  .join("") +
                "</table>"
              );
            return rows.map((row) => row.join("  |  ")).join("\n") + "\n\n";
          }
          case "text":
            return token.tokens ? inner() : text(token.text);
          case "escape":
            return text(token.text);
          case "def":
            return "";
          default:
            return text(token.raw);
        }
      })
      .join("");
  }
  return render(parsed).trim();
}

/** A Slack table owns its cells. Preserve source order when mixed with prose. */
export function slackBlocks(source: string) {
  const blocks: unknown[] = [];
  for (const item of Lexer.lex(source)) {
    const token = item as MarkedToken;
    if (token.type === "space") continue;
    if (token.type === "table" && token.header.length <= 20 && token.rows.length < 100) {
      blocks.push({
        type: "table",
        rows: [token.header, ...token.rows].map((row) =>
          row.map((cell) => ({ type: "raw_text", text: cell.text }))
        )
      });
    } else {
      const text = renderMarkdown(token.raw, "slack");
      if (text.length > 3000) return undefined;
      if (text) blocks.push({ type: "section", text: { type: "mrkdwn", verbatim: true, text } });
    }
    if (blocks.length > 50) return undefined;
  }
  return blocks.length ? blocks : undefined;
}
