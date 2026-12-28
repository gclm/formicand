import { article, countText, english, fields, firstString, join, list, rows } from "./tool-content.js";
import { record } from "./tool-diagnostics.js";
import { ui } from "./ui/language.js";

const actions = {
  open: ui("打开网页"),
  close: ui("关闭网页"),
  click: ui("点击"),
  click_at: ui("点击"),
  double_click: ui("双击"),
  activate: ui("激活窗口"),
  type: ui("输入文字"),
  fill: ui("填写"),
  key: ui("发送按键"),
  press: ui("按下按键"),
  scroll: ui("滚动"),
  select: ui("选择"),
  drag: ui("拖动"),
  wait: ui("等待出现"),
  observe: ui("查看网页"),
  screenshot: ui("网页截图"),
  upload: ui("上传文件"),
  list: ui("查看浏览器标签页")
};
const actionTitle = (type) => (Object.hasOwn(actions, type) ? actions[type] : "");
function keysLabel(action) {
  const keys = Array.isArray(action.keys) ? action.keys : [action.key];
  return keys
    .filter((v) => typeof v === "string")
    .map((v) => (v === "Meta" ? "⌘" : v.length === 1 ? v.toUpperCase() : v))
    .join(" ");
}

function scriptContent({ result, args, failed, hint }) {
  const data = result.data;
  const steps = list(data.calls);
  const count = hint?.steps ?? steps.length;
  const index = hint?.failedAt ?? steps.findIndex((step) => step.status === "failed") + 1;
  const error = firstString(data.error?.message, data.error);
  if (!count && !args.code && !error) return;
  const subject =
    failed && index
      ? english
        ? `${countText(count, "", "step")}, step ${index} failed`
        : `${count} 步，第 ${index} 步没有完成`
      : count
        ? countText(count, "步", "step")
        : "";
  const log = Array.isArray(data.logs)
    ? data.logs.filter((entry) => typeof entry === "string").join("\n")
    : "";
  return {
    subject,
    ...(failed && index ? { failureReason: "" } : {}),
    sections: [
      rows(
        steps.map((step, i) => {
          const bad = step.status === "failed";
          return {
            icon: bad ? "close" : step.status === "completed" ? "check" : "info",
            title: actionTitle(step.operation) || firstString(step.operation, step.toolName, ui("操作")),
            side: bad ? (data.errorCode === "wait_timeout" ? ui("超时") : ui("失败")) : "",
            tone: bad ? "bad" : "",
            description: bad ? firstString(step.error, i + 1 === index && error) : ""
          };
        }),
        { compact: true }
      ),
      error && !index && article(error),
      log && { kind: "terminal", text: log, command: ui("操作日志") },
      typeof args.code === "string" &&
        args.code && { kind: "code", text: args.code, path: "script.js", start: 1 },
      fields(data.value ?? data.result) || article(firstString(data.value, data.result))
    ]
  };
}

function computer({ name, args, result, hint }) {
  const data = result.data;
  const observed = data.observation ?? data;
  const target = observed.target ?? data.session?.target ?? data.currentTarget ?? hint?.target;
  const label = join(firstString(target?.application, args.application), firstString(target?.title));
  if (name === "computer_discover" && (Array.isArray(data.windows) || hint?.windows != null)) {
    const windows = list(data.windows);
    const blocked = list(data.blockedApplications);
    return {
      subject: countText(hint?.windows ?? windows.length, "个", "window"),
      sections: [
        rows(
          [
            ...windows.map((win) => ({
              icon: "laptop",
              title: firstString(win.application, win.title),
              note: win.application ? win.title : ""
            })),
            ...blocked.map((app) => ({
              icon: "ban",
              title: app.application,
              side: ui("不能操作"),
              description: app.reason
            }))
          ],
          { compact: true }
        )
      ]
    };
  }
  const action = args.action;
  const key = action?.type === "key" && keysLabel(action);
  const title =
    name === "computer_act" && record(action)
      ? action.type === "click"
        ? ui("点击窗口")
        : actionTitle(action.type)
      : "";
  const subject = key ? join(key, target?.application) : label || firstString(args.app, args.application);
  const text = firstString(observed.accessibility?.text, observed.text, data.reason, data.observationError);
  if (name === "computer_status") {
    const available = data.availability?.canControl ?? data.controlAvailable;
    const idle = !label && (data.state === "idle" || data.currentTarget === null || data.session === null);
    const state = available === true ? ui("可以操作") : available === false ? ui("不能操作") : "";
    if (subject || state || idle)
      return {
        subject: subject || (idle ? ui("未选择窗口") : state),
        summary: subject || idle ? state : "",
        sections: [article(firstString(text, data.availability?.reason))]
      };
  }
  if (name === "computer_release" && data.session?.state === "released")
    return { subject, summary: ui("已停止"), sections: [] };
  if (!subject && !title && !text) return;
  return { title, subject, sections: [article(text)] };
}

function controlFailure(data, result) {
  const message = firstString(data.error?.message, data.error, data.message, result.text);
  const timeout = data.errorCode === "wait_timeout" || /timed? ?out|超时/i.test(message);
  const observe = data.requiresObservation || data.next === "observe" || data.dispatchStatus === "unknown";
  const reason = timeout ? ui("等待超时") : observe ? ui("需要重新观察") : undefined;
  return {
    failureReason: reason,
    sections: [
      article(message === reason ? firstString(data.content, data.reason) : message),
      observe && { kind: "note", text: ui("请重新观察，确认操作结果") }
    ]
  };
}

function browser({ name, args, result, hint, failed }) {
  const data = result.data;
  const action = args.action;
  const operation = firstString(args.operation, action?.type);
  const title = actionTitle(operation);
  const snapshot = data.snapshot ?? data.observation;
  const url = firstString(data.url, data.page?.url, snapshot?.url, args.url);
  const target = action?.target ?? args.target;
  const subject = firstString(
    target?.name,
    target?.text,
    action?.label,
    data.title,
    data.page?.title,
    snapshot?.title,
    hint?.pageTitle,
    url
  );
  if (failed) return { title, subject, ...controlFailure(data, result) };

  const closing = name === "browser_close" || operation === "close";
  const listing = operation === "list" || (name === "browser_observe" && args.list === true);
  if (closing || listing) {
    const pages = list(data.pages);
    const count = hint?.pages ?? (Array.isArray(data.pages) ? pages.length : undefined);
    const sections = [
      rows(
        pages.map((page) => ({
          icon: "globe",
          url: page.url,
          title: firstString(page.title, page.url, ui("网页"))
        })),
        { compact: true }
      )
    ];
    if (listing)
      return {
        title: ui("查看浏览器标签页"),
        subject: count != null ? countText(count, "个", "tab") : "",
        sections
      };
    const closed = data.closed ?? hint?.closed;
    const all = closed === "all";
    return {
      title: ui("关闭网页"),
      subject: all ? ui("所有标签页") : firstString(data.closedTitle, subject, closed, args.pageId),
      summary: all
        ? ui("已全部关闭")
        : count != null
          ? english
            ? `${countText(count, "", "tab")} remaining`
            : `还剩 ${count} 个标签页`
          : closed
            ? ui("已关闭")
            : "",
      sections
    };
  }
  const text = firstString(
    snapshot?.text,
    snapshot?.ariaSnapshot,
    snapshot?.aria,
    data.ariaSnapshot,
    data.aria,
    data.content,
    !data.snapshot && result.text
  );
  const observe = data.requiresObservation || data.observationStatus === "failed";
  if (!subject && !title && !text && !observe) return;
  return {
    title,
    subject,
    summary: observe
      ? ui("需要重新观察")
      : data.download?.filename || (data.unchanged === true ? ui("与上次相同") : ""),
    tone: observe ? "waiting" : "",
    sections: [
      url && subject !== url && { kind: "link", url },
      article(text),
      fields(data.snapshot, ["title", "url", "text", "aria", "ariaSnapshot"]),
      observe && article(firstString(data.observationError, data.nextStep)),
      (snapshot?.accessibilityTruncated || data.accessibilityTruncated) && {
        kind: "note",
        text: ui("内容已截断")
      }
    ]
  };
}

export function controlContent(ctx) {
  if (ctx.name === "cua_script") return scriptContent(ctx);
  if (!ctx.completed) return;
  if (ctx.name.startsWith("browser_")) return browser(ctx);
  if (ctx.failed) {
    if (ctx.name.startsWith("computer_"))
      return { ...computer(ctx), ...controlFailure(ctx.result.data, ctx.result) };
    return;
  }
  if (ctx.name === "cua_reset" && ctx.result.data.vmReset)
    return { subject: ui("已重置"), sections: [], flat: true };
  if (ctx.name.startsWith("computer_")) return computer(ctx);
}
