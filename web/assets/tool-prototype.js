import { article, english, firstString, join, list, rows } from "./tool-content.js";
import { ui } from "./ui/language.js";

const note = (text, tone) => ({ kind: "note", text, tone });
const strings = (items) => (Array.isArray(items) ? items.filter((value) => firstString(value)) : []);

function checks(passed, failed, pending) {
  const labels = [];
  if (passed) labels.push(english ? `${passed} passed` : `通过 ${passed}`);
  if (failed) labels.push(english ? `${failed} failed` : `失败 ${failed}`);
  if (pending) labels.push(english ? `${pending} not run` : `未执行 ${pending}`);
  return join(...labels);
}

const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const size = (value) => (Array.isArray(value) ? value.length : 0);

function routeSummary(routes) {
  if (!routes) return "";
  if (routes.status === "unavailable") return ui("不可用");
  // Routes are click sequences. Each uncovered control can occur in several
  // untried routes, so the two counts must not be added together.
  const label = (n, zh, en) => (n ? (english ? `${n} ${en}` : `${zh} ${n}`) : "");
  return join(
    routes.status === "incomplete" ? ui("试用未完成") : "",
    checks(size(routes.passed), size(routes.failed), 0),
    label(count(routes.pendingCount), "待连接", "unlinked"),
    label(count(routes.uncheckedCount), "未试控件", "untested controls"),
    label(count(routes.remaining), "未试路径", "untested routes"),
    label(count(routes.omittedViews), "未试视图", "untested views"),
    label(size(routes.oneWay), "单向跳转", "one-way links"),
    label(size(routes.partial), "部分遮挡", "partly covered"),
    label(size(routes.emptyTargets), "待补页面", "unfinished destinations")
  );
}

function obstruction(item) {
  if (item.code !== "target_occluded") return "";
  const target = firstString(item.target, item.at, item.id);
  const cover = firstString(item.coveringAncestor, item.hit);
  if (!target || !cover) return "";
  return english ? `${target} is covered by ${cover}` : `${target} 被 ${cover} 遮挡`;
}

function inspection(data, shot, checking) {
  const sections = [];
  const unavailable = data.visualCheck === "unavailable";
  if (unavailable) sections.push(note(ui("截图不可用"), "warning"));
  // Both layout and icon diagnostics may be capped by the producer.
  const issues = strings(data.layoutIssues);
  if (issues.length) sections.push(...issues.map((text) => note(text, "warning")));
  else if (checking && count(data.issueCount))
    sections.push(
      note(
        english ? `${data.issueCount} layout issues remain` : `仍有 ${data.issueCount} 项布局问题`,
        "warning"
      )
    );
  else if (
    checking &&
    (data.layoutChecked === true || (Array.isArray(data.layoutIssues) && !data.layoutIssues.length))
  )
    sections.push(note(ui("未检测到越界或文字截断"), "good"));
  const entries = [];
  const clipped = strings(data.layoutNotes).map((text) => text.split(" ")[0]);
  if (clipped.length)
    entries.push([english ? "Clipped decoration" : "已裁剪的装饰", clipped.join(english ? ", " : "、")]);
  const blank = size(data.emptyBoards);
  const pending = count(data.mediaPending);
  const retained = size(data.failedReplacements);
  if (blank)
    sections.push(note(english ? `${blank} empty artboards` : `还有 ${blank} 个空白画板`, "warning"));
  if (pending)
    sections.push(
      note(english ? `${pending} images unavailable` : `有 ${pending} 张图片尚未就绪`, "warning")
    );
  if (retained)
    sections.push(
      note(
        english
          ? `Kept ${retained} original images after failed replacements`
          : `${retained} 张图片替换失败，已保留原图`,
        "warning"
      )
    );
  if (shot) {
    const board = firstString(shot.boardName);
    const target = firstString(shot.nodeName, board ? "" : shot.nodeId);
    if (board) entries.push([ui("画板"), board]);
    if (target && target !== board) entries.push([ui("截图范围"), target]);
    if (shot.mode === "forced") entries.push([ui("状态"), ui("指定状态")]);
  }
  for (const item of list(data.comparisons)) {
    const title = (english ? "Page comparison" : "网页对比") + " · " + firstString(item.nodeId);
    const value =
      item.status === "size_mismatch"
        ? english
          ? "Dimensions differ"
          : "尺寸不一致"
        : Number.isFinite(item.difference)
          ? (item.difference * 100).toFixed(2) +
            "% " +
            (english ? "different" : "像素不同") +
            " · " +
            (item.status === "passed"
              ? english
                ? "Passed"
                : "通过"
              : english
                ? "Over threshold"
                : "超出阈值")
          : ui("不可用");
    entries.push([title, value]);
  }
  const play = list(data.play);
  if (play.length) {
    const passed = play.filter((item) => item.status === "passed").length;
    const failed = play.filter((item) => ["failed", "needs_changes"].includes(item.status)).length;
    const pending = play.filter((item) => ["unavailable", "not_run"].includes(item.status)).length;
    if (passed || failed || pending) entries.push([ui("交互回放"), checks(passed, failed, pending)]);
  }
  const routes = routeSummary(data.routes);
  if (routes) entries.push([ui("自动试用"), routes]);
  const direct = data.directChecks;
  if (direct?.status === "unavailable")
    entries.push([ui("直接交互"), firstString(direct.message) || ui("不可用")]);
  else if (direct?.status === "not_run" && count(direct.total))
    entries.push([ui("直接交互"), checks(0, 0, direct.total)]);
  else if (Array.isArray(direct?.passed) && Array.isArray(direct.failed)) {
    const label = checks(
      direct.passed.length,
      direct.failed.length,
      size(direct.notRun) + count(direct.remaining)
    );
    if (label) entries.push([ui("直接交互"), label]);
  }
  if (entries.length) sections.push({ kind: "fields", entries });
  const warnings = [
    firstString(data.blocked),
    ...new Set(
      [...play.flatMap((item) => list(item.steps)), ...list(data.routes?.failed), ...list(direct?.failed)]
        .map(obstruction)
        .filter(Boolean)
    ),
    ...strings(data.warnings),
    ...list(data.iconSubstitutions).map((item) =>
      join(
        firstString(item.id),
        [firstString(item.requested), firstString(item.used)].filter(Boolean).join(" → ")
      )
    )
  ].filter(Boolean);
  if (warnings.length) sections.push({ kind: "list", items: warnings });
  return sections;
}

/** Enrich the action label with the immutable receipt from this call only. */
export function prototypeContent({ name, args, result, hint, failed, includeDetails = true }, header) {
  const data = result.data;
  const label = header.title || header.subject;
  const fallback = header.title ? header.subject : "";
  if (name === "design_read_skill") {
    const entries = data.path ? [data] : list(data.guides);
    return {
      title: label,
      subject: fallback,
      hasDetails: entries.length > 0,
      sections: includeDetails ? entries.map((g) => article(g.content)) : []
    };
  }
  if (name === "design_comments" || name === "design_document" || name === "design_browser") {
    const items =
      name === "design_comments"
        ? list(data.threads).map((thread) =>
            join(firstString(thread.target), firstString(list(thread.messages).at(-1)?.body))
          )
        : name === "design_document"
          ? list(data.documents).map((file) => firstString(file.title, file.doc))
          : list(data.elements).map((el) => firstString(el.content, el.name, el.tag));
    return {
      title: label,
      subject: fallback,
      hasDetails: items.length > 0,
      sections: includeDetails && items.length ? [{ kind: "list", items }] : []
    };
  }
  if (name === "design_help") {
    const examples = list(data.answers).map((item) =>
      join(firstString(item.topic), firstString(item.usage, item.error))
    );
    return {
      title: label,
      subject: firstString(data.topic, fallback),
      sections: examples.length ? [{ kind: "list", items: examples }] : [article(data.usage)]
    };
  }
  if (name === "design_style")
    return {
      title: label,
      subject: firstString(data.name, hint?.designTitle, fallback),
      sections: [article(data.composition)]
    };

  const status = firstString(data.status, hint?.designStatus);
  const shots = list(data.screenshots).filter((item) => item.mode !== "played");
  const shot = shots.length === 1 ? shots[0] : undefined;
  const checking = Boolean(shots.length || hint?.screenshot || data.visualCheck === "unavailable");
  const viewing = name === "design_context" || status === "read";
  const title = checking ? ui("检查原型截图") : viewing ? ui("查看原型") : label;
  const doc = firstString(data.displayName, data.title, shot?.documentTitle, hint?.designTitle, args.title);
  const board = firstString(shot?.boardName, hint?.designBoard, args.boardId);
  const subject = join(doc, board === doc ? "" : board) || firstString(fallback, args.doc, data.doc);
  if (status === "rolled_back") {
    const errors = list(data.errors)
      .map((error) =>
        join(
          Number.isSafeInteger(error.line) ? (english ? `Line ${error.line}` : `第 ${error.line} 行`) : "",
          firstString(error.message, error.code)
        )
      )
      .filter(Boolean);
    return {
      title,
      subject,
      tone: "bad",
      ...(failed ? { failureReason: ui("已回滚") } : { summary: ui("已回滚") }),
      sections: [note(errors.join("\n") || ui("已回滚"), "warning")]
    };
  }
  const summary = data.saved || status === "saved" ? ui("已保存") : "";
  const sections = inspection(data, shot, checking);
  if (viewing && !checking && Array.isArray(data.boards) && data.boards.length) {
    if (!includeDetails) return { title, subject, summary, sections, hasDetails: true };
    sections.push(
      rows(
        list(data.boards).map((item) => ({
          icon: "image",
          title: firstString(item.name, item.id),
          side:
            Number.isFinite(item.width) && Number.isFinite(item.height)
              ? `${item.width} × ${item.height}`
              : ""
        }))
      )
    );
  }
  return { title, subject, summary, sections };
}
