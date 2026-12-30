import { historyScrollAnchor, restoreAnchorTop } from "./conversation-pages.js";

// scrollTop can be fractional while scrollHeight and clientHeight are rounded.
export function atConversationEnd(scroll) {
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 1;
}

/**
 * Only the moving divider needs this shortcut. Read the old heights in
 * one pass, keeping a screen of live content on either side of the reader.
 * `auto` still lets the browser draw a reply scrolled into view mid-motion.
 * Release before the final anchor restore so the scrollbar has its exact
 * length. Ordinary scrolling does not need any extra observers.
 */
function holdDistantAnswers(scroll) {
  if (!scroll?.clientHeight || scroll.scrollHeight <= 3 * scroll.clientHeight) return;
  const view = scroll.getBoundingClientRect();
  const items = [];
  for (const node of scroll.children) {
    if (
      node.dataset.answerKind !== "final" ||
      node.classList.contains("is-virtual-shell") ||
      node.style.contentVisibility
    )
      continue;
    const box = node.getBoundingClientRect();
    if (box.height && (box.bottom < view.top - view.height || box.top > view.bottom + view.height))
      items.push([node, box.height]);
  }
  if (!items.length) return;
  for (const [node, height] of items) {
    node.style.containIntrinsicBlockSize = height + "px";
    node.style.contentVisibility = "auto";
  }
  return () => {
    for (const [node] of items) {
      node.style.removeProperty("content-visibility");
      node.style.removeProperty("contain-intrinsic-block-size");
    }
  };
}

/** Capture before changing the reading width. Keep following the end or restore the same line. */
export function captureConversationAnchor(scroll, minTop = 0, { followHeader = false } = {}) {
  if (!scroll?.clientHeight) return;
  if (atConversationEnd(scroll))
    return () => {
      scroll.scrollTop = scroll.scrollHeight;
    };
  const restoreTurn = historyScrollAnchor(scroll);
  // One streamed answer can span many screens. Anchor a line within it.
  const rect = scroll.getBoundingClientRect();
  const caret = document.caretPositionFromPoint?.(
    rect.left + rect.width / 2,
    Math.max(rect.top, minTop) + 10
  );
  if (!caret || !scroll.contains(caret.offsetNode) || caret.offsetNode.nodeType !== Node.TEXT_NODE)
    return restoreTurn;
  const range = document.createRange();
  range.setStart(caret.offsetNode, caret.offset);
  range.collapse(true);
  const before = range.getBoundingClientRect();
  if (!before.height) return restoreTurn;
  return () => {
    if (!scroll.contains(caret.offsetNode)) return restoreTurn();
    // Keep a jump to the top visible as the design panel adds its title row.
    const shift = followHeader ? scroll.getBoundingClientRect().top - rect.top : 0;
    restoreAnchorTop(scroll, range, before.top + shift);
  };
}

// The window observer must not follow the bottom over an active reading anchor.
const resizing = new WeakMap();

// A jump between frames used the previous column width, but its scroll event
// can arrive after the next frame has already rewrapped the text. Measure the
// target line once at the old width, including the pane's responsive gutters.
function captureJumpAnchor(scroll, width) {
  const { style } = scroll.parentElement;
  const previous = style.inlineSize;
  style.inlineSize = width + "px";
  try {
    return captureConversationAnchor(scroll, 0, { followHeader: true });
  } finally {
    style.inlineSize = previous;
  }
}

/** Keep the same line as the design split changes both width and header height. */
export function trackConversationResize(scroll, restore) {
  if (!restore) return;
  restore();
  // Resizing clamps scrollTop and may itself issue scroll events. Let a
  // deliberate gesture take over without mistaking that clamp for user input.
  const controller = new AbortController();
  const options = { passive: true, signal: controller.signal };
  let moving = false,
    top = scroll.scrollTop,
    width = scroll.getBoundingClientRect().width;
  resizing.set(scroll, (resizing.get(scroll) ?? 0) + 1);
  const release = holdDistantAnswers(scroll);
  const move = () => (moving = true);
  for (const event of ["wheel", "touchmove", "pointerdown", "keydown"])
    scroll.addEventListener(event, move, options);
  const trackPosition = (event) => {
    // A narrower column can clamp the offset and then add new lines in
    // the same frame, before ResizeObserver runs. Follow explicit input
    // and jumps to another screen, not that intermediate scroll position.
    let jumpWidth;
    if (!moving) {
      const delta = scroll.scrollTop - top;
      if (!delta) return;
      const changed = scroll.getBoundingClientRect().width !== width;
      // A wider column can clamp the old position *backwards* to the new
      // bottom. A jump down a screen can land there too, but it is a new
      // reading position and must replace the previous anchor.
      const atEnd = atConversationEnd(scroll);
      if (atEnd && delta < 0) return;
      if (changed) {
        if (Math.abs(delta) < scroll.clientHeight) return;
        // A forward jump can reach ResizeObserver before the scroll event,
        // even when the new column still has room below the target.
        if (event || delta > 0) jumpWidth = width;
      }
    }
    moving = false;
    restore =
      (jumpWidth ? captureJumpAnchor(scroll, jumpWidth) : captureConversationAnchor(scroll)) ?? restore;
    top = scroll.scrollTop;
  };
  scroll.addEventListener("scroll", trackPosition, options);
  const observer = new ResizeObserver(([entry]) => {
    if (!moving) {
      // A jump made during requestAnimationFrame precedes this callback
      // but its scroll event arrives on the next frame.
      trackPosition();
      restore();
    }
    top = scroll.scrollTop;
    width = entry.borderBoxSize[0].inlineSize;
  });
  observer.observe(scroll);
  return {
    disconnect() {
      if (controller.signal.aborted) return;
      const count = resizing.get(scroll);
      if (count === 1) resizing.delete(scroll);
      else resizing.set(scroll, count - 1);
      release?.();
      controller.abort();
      observer.disconnect();
    },
    get restore() {
      return restore;
    }
  };
}

// Dividers only write widths while the pointer moves. Restore in the same
// resize pass as animated splits, so a wheel gesture can take over mid-drag.
export function trackConversationDrag(scroll) {
  const reading = trackConversationResize(scroll, captureConversationAnchor(scroll));
  if (!reading) return;
  return () => {
    reading.disconnect();
    reading.restore();
  };
}

/** Follow the latest answer through composer resizing and line reflow. */
export function createConversationLayout(scroll) {
  let height = scroll.clientHeight;
  let width = scroll.clientWidth;
  let top = scroll.scrollTop;
  let following = atConversationEnd(scroll);
  let resizedAt = 0;
  const noteResize = (event) => {
    if (event.isTrusted) resizedAt = event.timeStamp;
  };
  const trackPosition = (event) => {
    // A viewport resize may dispatch scroll before ResizeObserver. Preserve the
    // user's pre-resize intent until the new viewport has been handled.
    if (scroll.clientHeight !== height || scroll.clientWidth !== width) {
      // The window event can run first even when an upward scroll was
      // queued before it. A clamp caused by the resize has a later stamp.
      if (event.timeStamp < resizedAt && scroll.scrollTop < top && !atConversationEnd(scroll))
        following = false;
      return;
    }
    top = scroll.scrollTop;
    following = atConversationEnd(scroll);
  };
  window.addEventListener("resize", noteResize);
  scroll.addEventListener("scroll", trackPosition, { passive: true });
  const observer = new ResizeObserver(() => {
    const nextHeight = scroll.clientHeight;
    const nextWidth = scroll.clientWidth;
    const reflow = nextWidth !== width;
    if (nextHeight === height && !reflow) return;
    height = nextHeight;
    width = nextWidth;
    // A temporary wider column can clamp the offset before the final
    // tracks reflow, even without an intervening scroll event.
    if (following && !resizing.has(scroll) && !atConversationEnd(scroll)) {
      if (!reflow && scroll.scrollTop < top) following = false;
      else scroll.scrollTop = scroll.scrollHeight;
    }
    top = scroll.scrollTop;
  });
  // The reading column can hold a fixed content width while the viewport
  // changes its side padding. Track the box that actually scrolls.
  observer.observe(scroll, { box: "border-box" });
  return {
    captureScrollAnchor({ reading = false, end = false } = {}) {
      if (reading && !scroll.clientHeight) return;
      const restore =
        end || (reading && atConversationEnd(scroll))
          ? () => {
              scroll.scrollTop = scroll.scrollHeight;
            }
          : historyScrollAnchor(scroll);
      return () => {
        restore();
        // A synchronous switch can also resize the composer. Its observer
        // must follow the restored conversation, not the one we just left.
        top = scroll.scrollTop;
        following = atConversationEnd(scroll);
      };
    },
    disconnect() {
      observer.disconnect();
      window.removeEventListener("resize", noteResize);
      scroll.removeEventListener("scroll", trackPosition);
    }
  };
}
