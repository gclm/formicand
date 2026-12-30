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

export function designField() {
  return `<div class="design-field" role="status" aria-label="${ui("正在加载原型…")}"><span aria-hidden="true"></span></div>`;
}

// Mount the actual toolbar with the file metadata. Its menus become available
// when the scene is ready, while close and expand work from the first frame.
export function designHeader(title, count, multiple = false) {
  return `<header class="prototype-head">
    <button type="button" data-studio="designs" disabled${multiple ? ' aria-busy="true"' : ""} aria-haspopup="true" aria-expanded="false" title="${ui("切换设计稿")}">
      ${studioMark}<strong title="${esc(title)}">${esc(title)}</strong>${icon("chevron-down")}
    </button>
    <i></i>
    <button type="button" data-studio="boards" disabled aria-label="${boardCount(count)}" aria-haspopup="true" aria-expanded="false">${icon("grid")}<span>${boardCount(count)}</span>${icon("chevron-down")}</button>
    <span class="prototype-spacer"></span>
    <button type="button" data-studio="pending" aria-expanded="false" aria-haspopup="true" hidden><span>${ui("待发送")}</span><b class="prototype-number"></b>${icon("chevron-down")}</button>
    <button type="button" data-studio="expand"></button>
    <button type="button" data-studio="close" title="${ui("关闭设计稿")}" aria-label="${ui("关闭设计稿")}">${icon("close")}</button>
    </header>`;
}

// The conversation shows one link per document in receipt order.
export function designCards(deliveries) {
  if (!deliveries?.size) return "";
  return Array.from(
    deliveries,
    ([path, link]) =>
      `<div class="markdown-body" data-view-key="design:${esc(path)}">${prototypeCard(link)}</div>`
  ).join("");
}

export function sessionDesigns(artifacts, taskId) {
  return (artifacts ?? [])
    .flatMap((item) => {
      if (item.taskId !== taskId || item.producerAgentId !== "main" || !Number.isInteger(item.boardCount))
        return [];
      const ref = prototypeReference(item.relativePath);
      return ref
        ? [
            {
              ...ref,
              title: item.displayName,
              count: item.boardCount,
              size: item.size,
              time: item.mtimeMs || Date.parse(item.createdAt) || 0,
              digest: item.sha256
            }
          ]
        : [];
    })
    .sort((a, b) => b.time - a.time);
}

export function prototypeCard(link, hidden = false) {
  const ref = prototypeReference(link?.artifactPath);
  if (!ref || !Number.isInteger(link.boardCount)) return;
  if (hidden) return "";
  return `<a class="prototype-card" data-message-task="${esc(link.taskId)}" data-message-artifact="${esc(ref.path)}" href="${esc(link.href)}">
    ${studioMark}<span class="prototype-card-info"><strong>${esc(link.displayName)}</strong><small>${ui("交互原型")} · ${boardCount(link.boardCount)}</small></span>
    <span class="prototype-open">${ui("打开原型")}${icon("chevron-right")}</span></a>`;
}

export function prototypeReceipt(event) {
  if (event?.toolName !== "design_execute") return;
  const info =
    event.type === "tool_execution_update"
      ? event.partialResult?.details
      : event.type === "tool_execution_end"
        ? event.result?.details
        : undefined;
  if (
    info?.saved === true &&
    info.artifactId &&
    prototypeReference(info.artifactPath)?.id === info.doc &&
    info.doc
  )
    return info;
}

// History links follow the document across revisions. A newly opened canvas
// also checks the version it is waiting for before showing this artifact.
export function savedPrototypeArtifact(receipt, taskId, artifacts) {
  return artifacts.find(
    (item) =>
      item?.taskId === taskId &&
      item.producerAgentId === "main" &&
      item.artifactId === receipt.artifactId &&
      item.relativePath === receipt.artifactPath &&
      Number.isInteger(item.boardCount)
  );
}

// The model may see only an archive notice. The projected tool event keeps
// the small save receipt. Resolve it against this task's current index,
// never a path in model output, an inspection result or a different round.
export function savedPrototypes(events, taskId, artifacts) {
  const links = new Map();
  if (!artifacts?.length) return links;
  for (const record of events ?? []) {
    if ((record?.taskId && record.taskId !== taskId) || (record?.agentId && record.agentId !== "main"))
      continue;
    const event = record?.type === "runtime_event" ? record.payload : record;
    const receipt = prototypeReceipt(event);
    if (!receipt) continue;
    const artifact = savedPrototypeArtifact(receipt, taskId, artifacts);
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
    reviewIntro[language] +
    "\n" +
    JSON.stringify({ artifactPath: ref.path, docId: ref.id, title: ref.title, comments })
  );
}

export function reviewBubble(review, taskId) {
  const { ref, comments } = review;
  const board = comments.every((n) => n.boardId === comments[0].boardId) ? comments[0].board : "";
  const rows = comments.map((note, i) => {
    const name = board ? note.target : note.board + " / " + note.target;
    return `<button type="button" data-message-artifact="${esc(ref.path)}" data-message-task="${esc(taskId)}" data-review-index="${i}" title="${esc(name)}"><span class="prototype-number">${i + 1}</span> <strong>${esc(name)}</strong> <span>${esc(note.text)}</span></button>`;
  });
  return `<div class="prototype-review user-text" data-prototype-notes="${esc(JSON.stringify(comments))}"><div>${studioMark}${esc(ref.title)}${board ? " / " + esc(board) : ""}</div>\n${rows.join("\n")}</div>`;
}

export function reviewTarget(link) {
  const index = Number(link.dataset.reviewIndex);
  if (!Number.isInteger(index)) return;
  const root = link.closest("[data-prototype-notes]");
  if (!root) return;
  const comments = JSON.parse(root.dataset.prototypeNotes);
  if (validComments(comments) && comments[index]) return { comments, index, origin: root };
}
