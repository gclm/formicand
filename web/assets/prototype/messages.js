import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { reviewIntro, validComments, readReview } from "../../../src/kit/prototype/review.js";
import { indexedArtifactLink } from "../artifacts.js";
import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { language, ui } from "../ui/language.js";

export { readReview, validComments };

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

// A fast repair can publish without a streamed card. Use the verified
// receipt order both while drawing and after the final message arrives.
// Reuse the stream key so the existing card keeps its DOM and focus.
export function designCards(cards = [], deliveries) {
  if (!cards.length && !deliveries?.size) return "";
  const keys = new Map(cards.map((card) => [card.path, card.key]));
  const wrap = (key, body) => `<div class="markdown-body" data-view-key="design:${esc(key)}">${body}</div>`;
  const items = [];
  for (const [path, link] of deliveries ?? [])
    items.push({ position: link.position, html: wrap(keys.get(path) ?? path, prototypeCard(link)) });
  for (const card of cards)
    if (card.status !== "published")
      items.push({ position: card.position, html: wrap(card.key, draftCard(card)) });
  return items
    .sort((a, b) => a.position - b.position)
    .map((item) => item.html)
    .join("");
}

function draftCard(card) {
  const live = card.status === "drawing" && (card.action !== "revise" || card.base);
  const target = live
    ? `data-prototype-draft="${esc(card.key)}" href="#"${card.opened ? ' aria-current="true"' : ""}`
    : 'aria-disabled="true"';
  return `<a class="prototype-card" data-design="${card.status}" data-message-task="${esc(card.taskId)}" ${target}>
    ${studioMark}<span class="prototype-card-info"><strong>${esc(card.title || card.base?.title || ui("交互原型"))}</strong><small>${esc(designStatus(card))}</small></span>
    ${live ? `<span class="prototype-open">${ui("打开原型")}${icon("chevron-right")}</span><span class="prototype-current">${ui("预览中")}</span>` : ""}</a>`;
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
  for (const [position, record] of (events ?? []).entries()) {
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
    if (artifact && !links.has(artifact.relativePath))
      links.set(artifact.relativePath, { ...indexedArtifactLink(artifact), position });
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
  return markdown(text, {
    renderArtifactCard(link) {
      return deliveries.has(link.artifactPath) ? "" : prototypeCard(link);
    }
  });
}

export function reviewPrompt(ref, comments) {
  return (
    reviewIntro[language] + "\n" + JSON.stringify({ artifactPath: ref.path, version: ref.version, comments })
  );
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
