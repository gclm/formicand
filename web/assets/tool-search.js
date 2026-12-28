import {
  article,
  countText,
  english,
  firstString,
  linesText,
  list,
  rows,
  shortDate
} from "./tool-content.js";
import { ui } from "./ui/language.js";
import { record } from "./tool-diagnostics.js";

function fileMatches({ args, result, hint, includeDetails }) {
  const subject = firstString(args.pattern, args.query, result.data.query);
  const matches = result.data.matches ?? (Array.isArray(result.value) ? result.value : undefined);
  if (/^No matches found\.?$/i.test(result.text.trim()) || (Array.isArray(matches) && !matches.length))
    return { subject, summary: ui("没有结果"), sections: [], flat: true };
  const groups = new Map();
  let found = 0;
  const add = (path, line, text) => {
    if (!path || !Number.isSafeInteger(line) || line < 0 || typeof text !== "string") return;
    if (!groups.has(path)) groups.set(path, []);
    if (includeDetails) groups.get(path).push([line, text]);
    found++;
  };
  if (Array.isArray(matches)) {
    for (const match of list(matches))
      add(firstString(match.path, match.file), match.line ?? match.lineNumber, match.text ?? match.snippet);
  } else if (result.text) {
    // Pi grep uses colons for hits, hyphens for surrounding context.
    for (const row of result.text.split(/\r?\n/)) {
      const match = /^(.+?):(\d+): ?(.*)$/.exec(row);
      if (match) add(match[1], Number(match[2]), match[3]);
    }
  }
  const files = groups.size || hint?.files;
  const total = found || hint?.hits;
  if (!total || !files) return;
  const truncated =
    result.data.truncated || result.data.matchLimitReached || result.data.truncation?.truncated;
  return {
    subject,
    summary: english
      ? `${countText(total, "", "match")} in ${countText(files, "", "file")}`
      : `${files} 个文件 ${total} 处`,
    hasDetails: true,
    sections: [
      found && { kind: "hits", groups, query: subject, total: found },
      truncated && article(ui("列表已截断"))
    ]
  };
}

function sources({ args, result, hint, includeDetails }) {
  const data = result.data;
  const records = data.sources ?? data.results ?? (Array.isArray(result.value) ? result.value : undefined);
  if (!Array.isArray(records) && hint?.sources == null) return;
  const items = list(records);
  if (records?.length && !items.length) return;
  const count = hint?.sources ?? items.length;
  return {
    subject: firstString(args.query, data.query),
    summary: count ? countText(count, "个来源", "source") : ui("没有结果"),
    flat: !count,
    hasDetails: count > 0,
    sections: [
      includeDetails &&
        rows(
          items.map((item) => ({
            icon: "globe",
            url: firstString(item.url, item.link),
            imageUrl: firstString(item.image?.url, item.image?.originalUrl, item.image?.thumbnailUrl),
            title: firstString(item.title, item.url, item.link, ui("网页")),
            description: firstString(item.image?.alt, item.snippet, item.description, item.text),
            side: shortDate(item.date || item.publishedDate)
          })),
          { limit: 4, unit: "个来源", noun: "source", sources: true }
        )
    ]
  };
}

function webPage({ args, result, source }) {
  const data = result.data;
  const url = firstString(data.url, source?.url, args.url);
  const title = firstString(data.title, source?.title);
  const text = firstString(result.text, data.content, data.text, data.markdown, data.body);
  if (!text && !title) return;
  return {
    subject: title || url,
    sections: [url && { kind: "link", url }, article(text), data.truncated && article(ui("内容已截断"))]
  };
}

function history({ args, result, hint }) {
  const matches = result.data.matches ?? result.value;
  const items = list(matches);
  const count = result.data.count ?? hint?.items ?? items.length;
  if (!Number.isSafeInteger(count)) return;
  if (!Array.isArray(matches) && result.data.count == null && !hint?.items) return;
  if (!items.length && result.text) return;
  return {
    subject: firstString(args.query, args.tool),
    summary: count ? countText(count, "条", "result") : ui("没有结果"),
    sections: [
      rows(
        items.map((item) => {
          const user = item.role === "user";
          return {
            icon: user ? "chat" : "bot",
            title: user
              ? ui("你")
              : item.role === "assistant"
                ? "Maestro"
                : firstString(item.toolName, item.role, ui("记录")),
            side: shortDate(item.timestamp, true),
            description: firstString(item.snippet, item.text, item.content)
          };
        })
      )
    ]
  };
}

function resourceType(value) {
  const mime = firstString(value).split(";")[0].trim();
  if (mime === "text/plain") return ui("纯文本");
  if (mime === "text/markdown") return "Markdown";
  if (mime === "application/json") return "JSON";
  return mime;
}

// A resource URI identifies data on a connected server. Even when it starts
// with https it is not a navigation target.
function resourceContent({ name, args, result, hint }) {
  const data = record(result.raw?.structuredContent) ? result.raw.structuredContent : result.data;
  const server = firstString(data.server, result.data.server, args.server);
  if (name === "read_mcp_resource") {
    const contents = list(data.contents);
    const uri = firstString(data.uri, args.uri, contents[0]?.uri);
    const one = contents.length === 1 ? contents[0] : undefined;
    const subject = firstString(data.name, one?.name, server, uri);
    const sections = [];
    for (const item of contents) {
      const address = firstString(item.uri, uri);
      const label = [address !== subject && address, !one && resourceType(item.mimeType)]
        .filter(Boolean)
        .join(" · ");
      if (label) sections.push({ kind: "note", text: label });
      if (item.text) sections.push(article(item.text));
      else if (typeof item.blob === "string") sections.push({ kind: "note", text: ui("二进制资源") });
    }
    if (!contents.length && result.text) sections.push(article(result.text));
    return {
      subject,
      summary: one
        ? resourceType(one.mimeType)
        : contents.length
          ? countText(contents.length)
          : resourceType(hint?.resourceType),
      sections
    };
  }
  const templates = name === "list_mcp_resource_templates";
  const entries = templates ? data.resourceTemplates : data.resources;
  if (
    !Array.isArray(entries) &&
    !Array.isArray(data.errors) &&
    hint?.resources == null &&
    hint?.resourceErrors == null
  )
    return result.text ? { subject: server, sections: [article(result.text)] } : undefined;
  const items = list(entries);
  const errors = list(data.errors);
  const count = hint?.resources ?? items.length;
  const failed = hint?.resourceErrors ?? errors.length;
  const total = failed
    ? english
      ? `${count} available · ${countText(failed, "", "server")} failed`
      : `${count} 项可用 · ${failed} 个服务未响应`
    : count
      ? countText(count)
      : ui("没有结果");
  const table =
    templates && items.length
      ? {
          kind: "table",
          plain: true,
          headers: [ui("名称"), ui("资源地址"), ui("参数")],
          items: items.map((entry) => {
            const url = firstString(entry.uriTemplate);
            const params = [...url.matchAll(/\{[+#./;?&]?([^{}]+)\}/g)].flatMap((part) =>
              part[1].split(",").map((v) => v.replace(/(\*|:\d+)$/, ""))
            );
            return [firstString(entry.name, entry.title, entry.server), url, [...new Set(params)].join(", ")];
          })
        }
      : undefined;
  return {
    subject: server,
    summary: total,
    tone: failed ? "waiting" : "",
    sections: [
      table ||
        rows(
          items.map((item) => ({
            icon: "file-code",
            title: firstString(item.name, item.title, item.uri),
            note: [!server && item.server, (item.name || item.title) && item.uri].filter(Boolean).join(" · "),
            side: resourceType(item.mimeType)
          })),
          { compact: true }
        ),
      rows(
        errors.map((err) => ({
          icon: "triangle-alert",
          title: firstString(err.server, ui("外部服务")),
          description: firstString(err.error, err.message),
          side: ui("未返回资源"),
          tone: "bad"
        }))
      ),
      data.nextCursor && { kind: "note", text: ui("列表已截断") }
    ]
  };
}

export function searchContent(ctx) {
  const { name, args, result, failed } = ctx;
  if (failed) return;
  if (name === "grep" || name === "search_files" || (name === "browse_workspace" && args.mode === "search")) {
    const content = fileMatches(ctx);
    if (content && name === "browse_workspace") content.title = ui("搜索文件内容");
    return content;
  }
  if (name === "browse_workspace" && args.mode === "read" && typeof result.data.content === "string") {
    const text = result.data.content.replace(/\r\n?/g, "\n").replace(/\n$/, "");
    return {
      title: ui("读取文件"),
      summary: text ? linesText(text.split("\n").length) : ui("没有输出"),
      sections: [
        text && { kind: "code", text, path: ctx.subject, start: 1 },
        result.data.truncated && article(ui("内容已截断"))
      ]
    };
  }
  if (name === "search_history") return history(ctx);
  if (name === "search" || name === "web_search") return sources(ctx);
  if (["visit", "fetch", "web_fetch", "fetch_url", "read_browser_page"].includes(name)) return webPage(ctx);
  if (["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"].includes(name))
    return resourceContent(ctx);
  if (name === "tool_search") {
    const tools = result.data.tools ?? result.data.loaded ?? result.value;
    if (
      !Array.isArray(tools) &&
      ctx.hint?.matches == null &&
      !/^No matching tools found\.?$/i.test(result.text.trim())
    )
      return;
    const entries = Array.isArray(tools) ? tools : [];
    const count = ctx.hint?.matches ?? entries.length;
    const descriptions = new Map(Array.from(result.text.matchAll(/^- (\S+): (.+)$/gm), (m) => [m[1], m[2]]));
    return {
      subject: firstString(args.query),
      summary: count ? countText(count, "个匹配", "match") : ui("没有匹配的工具"),
      sections: [
        rows(
          entries
            .map((tool) => {
              const id = firstString(tool?.name, tool?.label, tool);
              return {
                icon: "wrench",
                title: id.replace(/^mcp__(.+?)__(.+)$/, "$1 · $2"),
                description: firstString(tool?.description, descriptions.get(id))
              };
            })
            .filter((row) => row.title)
        )
      ]
    };
  }
  if (name === "read_history" || name === "codegraph_explore" || name.endsWith("__codegraph_explore")) {
    if (result.text)
      return { subject: firstString(args.query, args.symbol), sections: [article(result.text)] };
  }
}
