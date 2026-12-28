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

function inspection(data, shot, checking) {
  const sections = [];
  const unavailable =
    data.visualCheck === "unavailable" ||
    /^(Image input unavailable|Screenshot (unavailable|cancelled))/.test(firstString(data.visualCheck));
  if (unavailable) sections.push(note(ui("截图不可用"), "warning"));
  // Old receipts omitted empty lists. No layout evidence means no verdict.
  // Both layout and icon diagnostics may be capped by the producer.
  const issues = strings(data.layoutIssues);
  if (issues.length) sections.push(...issues.map((text) => note(text, "warning")));
  else if (
    checking &&
    (data.layoutChecked === true || (Array.isArray(data.layoutIssues) && !data.layoutIssues.length))
  )
    sections.push(note(ui("未检测到越界或文字截断"), "good"));
  const entries = [];
  if (shot) {
    const board = firstString(shot.boardName);
    const target = firstString(shot.nodeName, board ? "" : shot.nodeId);
    if (board) entries.push([ui("画板"), board]);
    if (target && target !== board) entries.push([ui("截图范围"), target]);
    if (shot.mode === "forced") entries.push([ui("状态"), ui("指定状态")]);
  }
  const play = list(data.play);
  if (play.length) {
    const passed = play.filter((item) => item.status === "passed").length;
    const failed = play.filter((item) => item.status === "failed").length;
    if (passed || failed) entries.push([ui("交互回放"), checks(passed, failed, 0)]);
  }
  const direct = data.directChecks;
  if (direct?.status === "unavailable")
    entries.push([ui("直接交互"), firstString(direct.message) || ui("不可用")]);
  else if (Array.isArray(direct?.passed) && Array.isArray(direct.failed)) {
    const label = checks(
      direct.passed.length,
      direct.failed.length,
      Array.isArray(direct.notRun) ? direct.notRun.length : 0
    );
    if (label) entries.push([ui("直接交互"), label]);
  }
  if (entries.length) sections.push({ kind: "fields", entries });
  const warnings = [
    firstString(data.blocked),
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
  const action = name === "design_prototype" ? args.action : "";
  const label = header.title || header.subject;
  const fallback = header.title ? header.subject : "";
  if (action === "icons") return { title: label, sections: [] };
  if (name === "design_help" || action === "guide")
    return { title: label, subject: firstString(data.topic, fallback), sections: [article(data.usage)] };
  if (name === "design_style" || action === "style")
    return {
      title: label,
      subject: firstString(data.name, hint?.designTitle, fallback),
      sections: [article(data.composition)]
    };

  const status = firstString(data.status, hint?.designStatus);
  const shots = list(data.screenshots);
  const shot = shots.length === 1 ? shots[0] : undefined;
  const checking = Boolean(
    action === "screenshot" || shots.length || hint?.screenshot || data.visualCheck === "unavailable"
  );
  const viewing = name === "design_context" || ["inspect", "list"].includes(action) || status === "read";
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
  const version = data.version ?? hint?.designVersion;
  const summary =
    status === "draft"
      ? ui("草稿")
      : Number.isSafeInteger(version) && version > 0
        ? english
          ? `Version ${version}`
          : `第 ${version} 版`
        : "";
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
