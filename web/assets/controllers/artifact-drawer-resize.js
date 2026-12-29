import { captureConversationAnchor, trackConversationDrag } from "./conversation-layout.js";
import { ui } from "../ui/language.js";

const STORAGE_KEY = "formicand.preview-width";
const MIN_WIDTH = 420;

/**
 * The preview drawer's left edge drags to make it wider or narrower. The
 * width is presentation state, kept for the next file; the stylesheet still
 * caps it to the window, and a narrow window shows the drawer full width.
 */
export function createDrawerResize(drawer, conversation) {
  const panel = drawer.parentElement;
  const handle = document.createElement("div");
  handle.className = "artifact-drawer-resizer";
  handle.setAttribute("role", "separator");
  handle.setAttribute("aria-orientation", "vertical");
  handle.setAttribute("aria-valuemin", String(MIN_WIDTH));
  handle.tabIndex = 0;
  let dragging, endReading, start, pending, frame, max, observing;

  const label = () => {
    handle.setAttribute("aria-label", ui("调整预览宽度"));
    handle.title = ui("拖动调整预览宽度，双击恢复默认");
  };
  const measureLimit = () => {
    const style = getComputedStyle(panel);
    const rail = Number.parseFloat(style.getPropertyValue("--rail-inset")) || 0;
    const gap = Number.parseFloat(style.getPropertyValue("--panel-gap")) || 0;
    const chatMin = Number.parseFloat(style.getPropertyValue("--reader-chat-min")) || 400;
    const next = Math.max(MIN_WIDTH, panel.clientWidth - rail - gap - chatMin);
    if (next !== max) handle.setAttribute("aria-valuemax", String(Math.round(next)));
    max = next;
  };
  const observer = new ResizeObserver((entries) => {
    if (drawer.hidden) {
      if (dragging) finish();
      observer.disconnect();
      observing = false;
      return;
    }
    for (const entry of entries) {
      if (entry.target === panel) measureLimit();
      else {
        const width = String(Math.round(entry.borderBoxSize[0].inlineSize));
        if (handle.getAttribute("aria-valuenow") !== width) handle.setAttribute("aria-valuenow", width);
      }
    }
  });
  const setWidth = (width) => {
    const next = Math.round(Math.max(MIN_WIDTH, Math.min(max, width))) + "px";
    if (drawer.style.getPropertyValue("--preview-width") === next) return;
    // Only the drawer consumes the live width. The grid needs it on the next
    // open or close, never on each pointer move.
    drawer.style.setProperty("--preview-width", next);
  };
  const store = (action) => {
    try {
      action(localStorage);
      // eslint-disable-next-line no-restricted-syntax -- storage may be disabled or full; the width then lasts until the page reloads
    } catch {
      /* Optional preference. */
    }
  };
  const save = () => {
    const width = drawer.style.getPropertyValue("--preview-width");
    if (!width) return;
    panel.style.setProperty("--preview-width", width);
    drawer.style.removeProperty("--preview-width");
    store((storage) => storage.setItem(STORAGE_KEY, width));
  };

  store((storage) => {
    const saved = Number.parseInt(storage.getItem(STORAGE_KEY) ?? "", 10);
    if (saved >= MIN_WIDTH) panel.style.setProperty("--preview-width", `${saved}px`);
  });

  function applyDrag() {
    frame = undefined;
    if (pending !== undefined) setWidth(start - pending);
    pending = undefined;
  }
  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || dragging) return;
    dragging = true;
    measureLimit();
    // Keep the grabbed point of the edge under the pointer.
    start = drawer.getBoundingClientRect().width + event.clientX;
    endReading = trackConversationDrag(conversation());
    document.body.classList.add("workspace-resizing");
    handle.classList.add("is-dragging");
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    pending = event.clientX;
    frame ??= requestAnimationFrame(applyDrag);
  });
  const finish = () => {
    if (!dragging) return;
    handle.classList.remove("is-dragging");
    dragging = false;
    cancelAnimationFrame(frame);
    applyDrag();
    document.body.classList.remove("workspace-resizing");
    save();
    endReading?.();
    endReading = undefined;
  };
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
    handle.addEventListener(name, finish);
  handle.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    measureLimit();
    const width = drawer.getBoundingClientRect().width;
    const anchor = captureConversationAnchor(conversation());
    setWidth({ Home: MIN_WIDTH, End: max, ArrowLeft: width + 16, ArrowRight: width - 16 }[event.key]);
    save();
    anchor?.();
  });
  handle.addEventListener("dblclick", () => {
    const anchor = captureConversationAnchor(conversation());
    panel.style.removeProperty("--preview-width");
    anchor?.();
    store((storage) => storage.removeItem(STORAGE_KEY));
  });

  /** Put the edge back on the drawer after its markup was redrawn. */
  return function attach() {
    label();
    if (handle.parentNode !== drawer) {
      if (dragging) finish();
      drawer.append(handle);
    }
    if (observing) return;
    observing = true;
    observer.observe(panel);
    observer.observe(drawer, { box: "border-box" });
  };
}
