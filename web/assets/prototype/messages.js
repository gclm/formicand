import { prototypeReference } from "../../../src/kit/prototype/reference.js";
import { reviewIntro, validComments, readReview } from "../../../src/kit/prototype/review.js";
import { indexedArtifactLink } from "../artifacts.js";
import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { language, ui } from "../ui/language.js";

export { readReview, validComments };

export const studioMark =
  '<img class="prototype-mark" src="/assets/prototype/studio-mark.svg" alt="" draggable="false">';
export function paintDesignSize(button, full) {
  button.innerHTML = icon(full ? "shrink" : "expand");
  button.title = full ? ui("缩小画布") : ui("放大画布");
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", String(full));
}

export const boardCount = (count) =>
  language === "en" ? (count === 1 ? "1 board" : `${count} boards`) : `${count} 个画板`;

// The conversation shows verified deliveries in receipt order once the round settles.
export function designCards(deliveries) {
  if (!deliveries?.size) return "";
  return Array.from(
    deliveries,
    ([path, link]) =>
      `<div class="markdown-body" data-view-key="design:${esc(path)}">${prototypeCard(link)}</div>`
  ).join("");
}

export function sessionDesigns(artifacts, taskId) {
  const latest = new Map();
  for (const item of artifacts ?? []) {
    if (item.taskId !== taskId || item.producerAgentId !== "main") continue;
    const ref = prototypeReference(item.relativePath);
    if (!ref || latest.get(ref.id)?.version >= ref.version) continue;
    latest.set(ref.id, { ...ref, time: Date.parse(item.createdAt) || 0 });
  }
  return [...latest.values()].sort((a, b) => b.time - a.time);
}

export function prototypeCard(link, hidden = false) {
  const ref = prototypeReference(link?.artifactPath);
  if (!ref) return;
  if (hidden) return "";
  return `<a class="prototype-card" data-message-task="${esc(link.taskId)}" data-message-artifact="${esc(ref.path)}" href="${esc(link.href)}">
    ${studioMark}<span class="prototype-card-info"><strong>${esc(ref.title)}</strong><small>${ui("交互原型")} · ${boardCount(ref.count)} · V${ref.version}</small></span>
    <span class="prototype-open">${ui("打开原型")}${icon("chevron-right")}</span><span class="prototype-current">${ui("预览中")}</span></a>`;
}

// The model may still be checking the screenshot when the file is ready.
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
    if (artifact && !links.has(artifact.relativePath))
      links.set(artifact.relativePath, indexedArtifactLink(artifact));
  }
  return links;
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
