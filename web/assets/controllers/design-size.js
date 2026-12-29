import { playMotion } from "../ui/motion.js";
import { columnFrame, deliveryColumn, targetColumns } from "./panel-widths.js";

// As with the file reader, move the dividing edge and keep the canvas at
// its chosen width. Interrupted transitions start at the current edge.
export function animateConversation(chat, pane, start, opening, play) {
  const desk = pane.parentElement;
  if (!Number.isFinite(start.design) || desk.matches("[data-stacked], [data-panel-focus]")) return;
  const { design: column } = targetColumns(desk);
  if (!column) return;
  const pair = desk.hasAttribute("data-pair");
  let side = "var(--side-column)";
  if (!opening && !pair) {
    side = desk.querySelector("#artifact-drawer").hidden
      ? deliveryColumn(desk)
      : "calc(var(--reader-width) + var(--panel-gap))";
  }
  desk.toggleAttribute("data-design-reveal", true);
  const frames = [start, { design: opening ? column : 0, side }].map(columnFrame);
  play(desk, frames);
  // With both side panels open the conversation already has a title row.
  if (!pair) {
    const header = chat.querySelector(".work-chat-head");
    const frames = [Math.min(1, start.design / column), Number(opening)].map((progress) => ({
      marginTop: `calc(${progress - 1} * var(--work-head-height))`,
      opacity: progress
    }));
    play(header, frames);
  }
  return true;
}

// Sample each endpoint once. Use the actual toolbar layout: a narrow canvas
// can hide captions and a collapsed directory has an inset of its own.
export function captureDesignSize(pane, measure) {
  const camera = measure();
  const controls = new Map();
  const cards = new Map();
  const desk = pane.parentElement;
  if (!desk.hasAttribute("data-stacked")) {
    for (const node of desk.querySelectorAll(
      ":scope > :is(.work-card-tab, #agent-pane, #artifact-drawer):not([hidden], [data-covered-panel])"
    )) {
      const rect = node.getBoundingClientRect();
      if (rect.width) cards.set(node, rect);
    }
  }
  for (const node of pane.querySelectorAll(
    ".prototype-head > :not(.prototype-spacer), .prototype-dock, .prototype-map, .design-empty > *"
  )) {
    const rect = node.getBoundingClientRect();
    if (rect.width) controls.set(node, rect);
  }
  return {
    pane,
    box: pane.getBoundingClientRect(),
    controls,
    cards,
    camera,
    canvas: pane.querySelector(".prototype-canvas")?.getBoundingClientRect()
  };
}

export function animateDesignSize(split, full, expanding) {
  const motions = [];
  function move(node, ...frames) {
    if (!expanding) {
      frames.reverse();
      for (const frame of frames) if (frame.offset !== undefined) frame.offset = 1 - frame.offset;
    }
    motions.push(playMotion(node, "designResize", { frames, fill: "both" }));
  }
  const top = split.box.top - full.box.top;
  const right = full.box.right - split.box.right;
  const left = split.box.left - full.box.left;
  const bottom = full.box.bottom - split.box.bottom;
  const clip = (offset, x) => ({
    offset,
    clipPath: `inset(${top * (1 - offset)}px ${right * (1 - offset)}px ${bottom * (1 - offset)}px ${x}px round var(--radius-panel))`
  });
  const directory = full.camera?.directory;
  if (directory) {
    // At the list edge, open the whole overhang behind its still-opaque
    // backing. Then uncover dots and boards together, without a vertical wipe.
    const seam = left / (left + directory.width);
    move(full.pane, clip(0, left), clip(seam, 0), clip(seam, -directory.width), clip(1, -directory.width));
    move(directory.cover, { opacity: 1 }, { opacity: 1, offset: seam }, { opacity: 0 });
  } else move(full.pane, clip(0, left), clip(1, 0));
  const conversation = full.pane.parentElement.querySelector(
    ".chat-body:not([data-covered-panel]) > #conversation-pane"
  );
  if (conversation)
    move(conversation, { translate: "none", opacity: 1 }, { translate: "-32px 0", opacity: 0 });
  // Carry the same live cards above the growing canvas, including the exposed
  // title behind the front card. They share the canvas clock on reversal.
  for (const [node, to] of full.cards) {
    const from = split.cards.get(node);
    if (!from) continue;
    const x = from.left - to.left;
    const y = from.top - to.top;
    move(
      node,
      {
        transformOrigin: "top left",
        transform: `translate(${x}px,${y}px) scale(${from.width / to.width},${from.height / to.height})`
      },
      { transformOrigin: "top left", transform: "none" }
    );
  }
  moveDesignContents(split, full, move);
  return {
    finished: motions[0].finished,
    reverse: () => motions.forEach((motion) => motion.reverse()),
    cancel: () => motions.forEach((motion) => motion.cancel())
  };
}

// Both resizing the design and folding its directory move the same live
// view. The caller owns the clock, including when it changes direction.
export function moveDesignContents(split, full, move) {
  // The header covers the top of the drawing as a stack of tabs slides away.
  const top = split.box.top - full.box.top;
  const header = full.pane.querySelector(".prototype-head");
  if (top && header) move(header, { translate: `0 ${top}px` }, { translate: "none" });
  for (const [node, to] of full.controls) {
    const from = split.controls.get(node);
    if (!from) {
      move(node, { opacity: 0 }, { opacity: 1 });
      continue;
    }
    const inHeader = node.parentElement === header;
    const dx = from.left - to.left + (inHeader ? 0 : (from.width - to.width) / 2);
    const dy = inHeader ? 0 : from.top - to.top + (from.height - to.height) / 2;
    if (dx || dy) move(node, { translate: `${dx}px ${dy}px` }, { translate: "none" });
    if (inHeader && from.width < to.width)
      move(node, { clipPath: `inset(0 ${to.width - from.width}px 0 0)` }, { clipPath: "inset(0)" });
  }
  // Only the artboards zoom. Text and controls in the application stay 1:1.
  if (split.camera && full.camera) {
    const frame = ({ camera, canvas }) => {
      const x = camera.x + canvas.left - full.canvas.left;
      const y = camera.y + canvas.top - full.canvas.top;
      return { transform: `translate(${x}px, ${y}px) scale(${camera.k})` };
    };
    move(full.camera.world, frame(split), frame(full));
  }
}
