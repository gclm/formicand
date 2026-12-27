import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { indexedArtifactLink } from "../artifacts.js";
import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { language, ui } from "../ui/language.js";

export const studioMark =
  '<img class="prototype-mark" src="/assets/prototype/studio-mark.svg" alt="" draggable="false">';
export const boardCount = (count) =>
  language === "en" ? (count === 1 ? "1 board" : `${count} boards`) : `${count} 个画板`;

function designStatus(card) {
  if (card.status === "stopped") return ui("已停止");
  if (card.status === "failed") return ui("设计失败");
  const text = card.action === "revise" ? ui("正在修改") : ui("正在设计");
  if (!card.current) return text;
  const { index, name } = card.current;
  return text + (language === "en" ? ` · Board ${index + 1} ${name}` : ` · 第 ${index + 1} 块 ${name}`);
}

export function designCard(card, deliveries) {
  const link = deliveries?.get(card.path);
  if (link) link.streamed = true;
  if (card.status === "published" && !link) return "";
  const live = card.status === "drawing" && (card.action !== "revise" || card.base);
  const target = live
    ? `data-prototype-draft="${esc(card.key)}" href="#"${card.opened ? ' aria-current="true"' : ""}`
    : 'aria-disabled="true"';
  const body = link
    ? prototypeCard(link)
    : `<a class="prototype-card" data-design="${card.status}" data-message-task="${esc(card.taskId)}" ${target}>
    ${studioMark}<span class="prototype-card-info"><strong>${esc(card.title || card.base?.title || ui("交互原型"))}</strong><small>${esc(designStatus(card))}</small></span>
    ${live ? `<span class="prototype-open">${ui("打开原型")}${icon("chevron-right")}</span><span class="prototype-current">${ui("预览中")}</span>` : ""}</a>`;
  return `<div class="markdown-body" data-view-key="design:${esc(card.key)}">${body}</div>`;
}

export function prototypeCard(link) {
  const ref = prototypeReference(link?.artifactPath);
  if (!ref) return;
  return `<a class="prototype-card" data-message-task="${esc(link.taskId)}" data-message-artifact="${esc(ref.path)}" href="${esc(link.href)}">
    ${studioMark}<span class="prototype-card-info"><strong>${esc(ref.title)}</strong><small>${ui("交互原型")} · ${boardCount(ref.count)} · V${ref.version}</small></span>
    <span class="prototype-open">${ui("打开原型")}${icon("chevron-right")}</span><span class="prototype-current">${ui("预览中")}</span></a>`;
}

// A vision model can still be checking the pixels when the file is ready.
// The small publication event and final result identify the same artifact.
export function prototypeReceipt(event) {
  if (event?.toolName !== "design_prototype" || event.isError) return;
  const receipt =
    event.type === "tool_execution_end"
      ? event.result?.details
      : event.type === "tool_execution_update" && event.partialResult?.details?.published === true
        ? event.partialResult.details
        : undefined;
  if (receipt?.artifactId && prototypeReference(receipt.artifactPath)) return receipt;
}

// The model may see only an archive notice. The projected tool event keeps
// the small publication receipt. Resolve it against this task's current index,
// never a path in model output, an inspection result or a different round.
export function publishedPrototypes(events, taskId, artifacts) {
  const links = new Map();
  if (!artifacts?.length) return links;
  for (const record of events ?? []) {
    const event = record?.type === "runtime_event" ? record.payload : record;
    const receipt = prototypeReceipt(event);
    if (!receipt) continue;
    const artifact = artifacts.find(
      (item) =>
        item?.taskId === taskId &&
        item.producerAgentId === "main" &&
        item.artifactId === receipt.artifactId &&
        item.relativePath === receipt.artifactPath &&
        item.sha256 === receipt.sha256
    );
    if (artifact) links.set(artifact.relativePath, indexedArtifactLink(artifact));
  }
  return links;
}

// Text still being written is patched without its round. A design published by
// this run already has a card there, so its link in the text adds no second one.
export function deliveredNow(link, detail) {
  const runId = detail?.task?.activeRunId;
  if (!runId || !prototypeReference(link?.artifactPath)) return false;
  const events = detail.runtimeEvents?.filter((record) => record.runId === runId);
  return publishedPrototypes(events, detail.task.taskId, detail.artifacts).has(link.artifactPath);
}

// A verified delivery belongs after the answer, even when mentioned inline.
export function prototypeReply(markdown, text, deliveries) {
  const body = markdown(text, {
    renderArtifactCard(link) {
      return deliveries.has(link.artifactPath) ? "" : prototypeCard(link);
    }
  });
  const missing = [...deliveries.values()].filter((link) => !link.streamed);
  deliveries.clear();
  return body + missing.map(prototypeCard).join("");
}

// Keep the review self-contained in a single user turn. Reopening a saved
// conversation needs neither a transient DOM id nor access to local drafts.
const intro = {
  "zh-CN": "请根据以下原型评论一起修改，交付一个新版本。坐标相对各自画板左上角。",
  en: "Apply these prototype comments together and deliver one revision. Coordinates are relative to each board's top left."
};
export function reviewPrompt(ref, comments) {
  return intro[language] + "\n" + JSON.stringify({ artifactPath: ref.path, version: ref.version, comments });
}

export function validComments(notes) {
  const label = (value) => typeof value === "string" && value.length > 0 && value.length <= 100;
  const id = (value) => typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value);
  return (
    Array.isArray(notes) &&
    notes.length > 0 &&
    notes.length <= 100 &&
    notes.every(
      (n) =>
        id(n?.boardId) &&
        label(n.board) &&
        (!n.layerId || id(n.layerId)) &&
        label(n.target) &&
        typeof n.text === "string" &&
        n.text.trim().length > 0 &&
        n.text.length <= 4000 &&
        [n.bounds?.x, n.bounds?.y, n.bounds?.width, n.bounds?.height].every(Number.isFinite) &&
        n.bounds.width > 0 &&
        n.bounds.height > 0
    )
  );
}

export function readReview(text) {
  if (
    typeof text !== "string" ||
    !(text.startsWith(intro["zh-CN"] + "\n") || text.startsWith(intro.en + "\n"))
  )
    return;
  let data;
  try {
    data = JSON.parse(text.slice(text.indexOf("\n") + 1));
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const ref = prototypeReference(data?.artifactPath);
  if (!ref || ref.version !== data.version || !validComments(data.comments)) return;
  return { ref, comments: data.comments };
}

export function reviewBubble(review, taskId) {
  const { ref, comments } = review;
  const board = comments.every((n) => n.boardId === comments[0].boardId) ? comments[0].board : "";
  const rows = comments.map((note, i) => {
    const name = board ? note.target : note.board + " / " + note.target;
    return `<button type="button" data-message-artifact="${esc(ref.path)}" data-message-task="${esc(taskId)}" data-review-index="${i}" title="${esc(name)}"><span class="prototype-number">${i + 1}</span> <strong>${esc(name)}</strong> <span>${esc(note.text)}</span></button>`;
  });
  return `<div class="prototype-review user-text" data-prototype-notes="${esc(JSON.stringify(comments))}"><div>${studioMark}${esc(ref.title)}${board ? " / " + esc(board) : ""} · V${ref.version}</div>\n${rows.join("\n")}</div>`;
}

export function reviewTarget(link) {
  const index = Number(link.dataset.reviewIndex);
  if (!Number.isInteger(index)) return;
  const root = link.closest("[data-prototype-notes]");
  if (!root) return;
  const comments = JSON.parse(root.dataset.prototypeNotes);
  if (validComments(comments) && comments[index]) return { comments, index, origin: root };
}
