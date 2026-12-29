import { captureConversationAnchor, trackConversationDrag } from "./conversation-layout.js";
import { ui } from "../ui/language.js";

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const minSide = 262;

// Read the interpolated tracks before cancelling a motion, including a reversal.
export function splitColumns(desk) {
  if (!desk.parentElement.hasAttribute("data-work-panels")) {
    const box = desk.getBoundingClientRect();
    const file = desk.querySelector("#artifact-drawer");
    const side = file.hidden
      ? deliveryColumn(desk)
      : box.right - desk.querySelector(".chat-body").getBoundingClientRect().right;
    return { design: 0, side };
  }
  const [, design, side] = getComputedStyle(desk).gridTemplateColumns.split(" ").map(parseFloat);
  return { design, side };
}

// layout() has already written the destination in pixels. Reading the live
// tracks here would reflow the whole conversation at the end width first.
export function targetColumns(desk) {
  return {
    design: parseFloat(desk.style.getPropertyValue("--design-column")),
    side: parseFloat(desk.style.getPropertyValue("--side-column"))
  };
}

// Outside the shared grid the delivery view owns the last track of the shell
// plus its gutter. Below the desktop breakpoint it floats above the chat.
export function deliveryColumn(desk) {
  if (document.body.classList.contains("output-collapsed") || !matchMedia("(min-width: 1280px)").matches)
    return 0;
  const shell = getComputedStyle(desk.parentElement);
  const track = shell.gridTemplateColumns.split(" ").at(-1);
  return parseFloat(track) + parseFloat(shell.columnGap);
}

export function columnFrame({ design, side }) {
  const size = (value) => (typeof value === "number" ? value + "px" : value);
  return { gridTemplateColumns: `minmax(0, 1fr) ${size(design)} ${size(side)}` };
}

/** Size the two shared edges from the actual space left by the directory. */
export function createPanelWidths({ desk, delivery, scroll, resize }) {
  const shell = desk.parentElement;
  let designWidth,
    sideWidth,
    floatingWidth,
    limits,
    available,
    panels,
    wide = false,
    drag,
    frame;
  const drawer = () => !panels?.active && matchMedia("(max-width: 1279px)").matches;
  const overlaysChat = () => panels?.floating || drawer();

  function grip(name, label) {
    const node = document.createElement("div");
    node.className = "work-divider";
    node.dataset.divider = name;
    node.tabIndex = 0;
    node.hidden = true;
    node.setAttribute("role", "separator");
    node.setAttribute("aria-orientation", "vertical");
    node.setAttribute("aria-label", label);
    node.title = ui("拖动调整预览宽度，双击恢复默认");
    node.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      if (!panels?.active && !measureDelivery()) return;
      drag = {
        node,
        left: event.clientX,
        x: event.clientX,
        start: limits[name],
        initial: limits.design + limits.side,
        endReading: overlaysChat() ? undefined : trackConversationDrag(scroll)
      };
      node.setPointerCapture(event.pointerId);
      document.body.classList.add("workspace-resizing");
      event.preventDefault();
    });
    node.addEventListener("pointermove", (event) => {
      if (drag?.node !== node) return;
      drag.x = event.clientX;
      frame ??= requestAnimationFrame(apply);
    });
    node.addEventListener("lostpointercapture", finish);
    node.addEventListener("keydown", (event) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      if (!panels?.active && !measureDelivery()) return;
      const value = {
        Home: limits[name + "Min"],
        End: limits[name + "Max"],
        ArrowRight: limits[name] - 16,
        ArrowLeft: limits[name] + 16
      }[event.key];
      const restore = overlaysChat() ? undefined : captureConversationAnchor(scroll);
      change(name, value, limits.design + limits.side);
      restore?.();
    });
    node.addEventListener("dblclick", () => {
      const restore = overlaysChat() ? undefined : captureConversationAnchor(scroll);
      if (name === "design") designWidth = undefined;
      else if (panels?.floating) floatingWidth = undefined;
      else {
        sideWidth = undefined;
        publishDelivery();
      }
      if (panels?.active) layout(panels);
      else measureDelivery();
      restore?.();
    });
    desk.append(node);
    return node;
  }
  const canvas = grip("design", ui("调整设计稿宽度"));
  const right = grip("side", ui("调整右栏宽度"));
  // The standalone delivery card sits in the outer grid. Its negative margin
  // takes back the difference between the shell gutter and the card gap.
  const shellStyle = getComputedStyle(shell);
  const minChat = parseFloat(shellStyle.getPropertyValue("--work-min")) || 276;
  const overhang = parseFloat(shellStyle.columnGap) - parseFloat(shellStyle.getPropertyValue("--panel-gap"));
  function publishDelivery(width) {
    if (width === undefined) {
      shell.style.removeProperty("--delivery-column");
      delivery.style.removeProperty("--delivery-width");
    } else {
      shell.style.setProperty("--delivery-column", width - overhang + "px");
      delivery.style.setProperty("--delivery-width", width + "px");
    }
  }
  function measureDelivery() {
    if (right.hidden || window.innerWidth < 640 || !delivery.offsetWidth) return false;
    const side = delivery.offsetWidth;
    const inset = parseFloat(getComputedStyle(desk).getPropertyValue("--rail-inset")) || 0;
    const sideMax = drawer() ? window.innerWidth - 20 : side + desk.offsetWidth - inset - minChat;
    limits = { design: 0, side, sideMin: minSide, sideMax };
    wide = true;
    // The shell already enforces this limit. Writing the measured width
    // back here would resize the observed grid and erase the preferred size.
    report(right, "side", side);
    return true;
  }
  function dockDelivery() {
    delivery.append(right);
    right.hidden = false;
  }
  dockDelivery();
  function change(name, value, initial) {
    const next = clamp(value, limits[name + "Min"], limits[name + "Max"]);
    if (panels?.floating) {
      floatingWidth = next;
      sizeFloating();
      return;
    }
    if (name === "design") designWidth = next;
    else {
      if (limits.design) designWidth = initial - next;
      sideWidth = next;
      if (!drag || !panels?.active) publishDelivery(next);
    }
    // Dragging changes only the tracks and separator ranges. The stack,
    // headings, focus and covered documents all stay in place.
    if (panels?.active) layout(panels);
    else {
      limits.side = next;
      report(right, "side", next);
    }
  }
  function apply() {
    frame = undefined;
    if (!drag || !wide) return;
    change(drag.node.dataset.divider, drag.start + drag.left - drag.x, drag.initial);
  }
  function finish() {
    if (!drag) return;
    cancelAnimationFrame(frame);
    if (frame !== undefined) apply();
    if (drag.node === right && panels?.active && !panels.floating) publishDelivery(sideWidth);
    document.body.classList.remove("workspace-resizing");
    drag.endReading?.();
    drag = undefined;
  }
  function value(node, attribute, size) {
    const text = String(Math.round(size));
    if (node.getAttribute(attribute) !== text) node.setAttribute(attribute, text);
  }
  function report(node, name, size) {
    if (node.hidden !== !size) node.hidden = !size;
    if (!size) return;
    value(node, "aria-valuemin", limits[name + "Min"]);
    value(node, "aria-valuemax", limits[name + "Max"]);
    value(node, "aria-valuenow", size);
  }
  function refresh() {
    available = undefined;
    if (!panels?.active) {
      if (!drag && !document.body.hasAttribute("data-layout-animating")) measureDelivery();
      return;
    }
    if (!desk.clientWidth) return;
    // A sidebar drag changes the desk width every frame. Rebuild the card
    // stack only when the available width crosses its breakpoint.
    if (layout(panels) !== desk.hasAttribute("data-stacked")) resize();
  }
  const observer = new ResizeObserver((entries) => {
    // Moving the shared divider resizes the delivery card, not the desk.
    if (!panels?.active || entries.some((entry) => entry.target === desk)) refresh();
  });
  observer.observe(desk);
  observer.observe(delivery);
  // The last resize of a pane or sidebar animation can precede its cleanup.
  // Both controllers announce completion with a resize event.
  window.addEventListener("resize", () => {
    if (!panels?.active && !drag) measureDelivery();
  });

  function measure(width = desk.clientWidth) {
    const style = getComputedStyle(desk);
    return {
      width,
      inset: parseFloat(style.getPropertyValue("--rail-inset")) || 0,
      gap: parseFloat(style.getPropertyValue("--panel-gap")) || 6
    };
  }
  function fit({ width, inset, gap }, design, side) {
    const free = width - inset - gap * (Number(design) + Number(side));
    const sideMin = side ? minSide : 0;
    const designMin = design ? 310 : 0;
    const stacked = free < Math.max(782, minChat + sideMin + designMin);
    const room = free - designMin - minChat;
    const preferred =
      !design && !document.body.classList.contains("output-collapsed")
        ? 360 + (matchMedia("(min-width: 1280px)").matches ? overhang : 0)
        : Math.round(clamp(free * 0.246, 276, 360));
    const refs = side ? clamp(sideWidth ?? preferred, sideMin, room) : 0;
    const designMax = free - refs - minChat;
    const center = design ? clamp(designWidth ?? Math.round((free - refs) * 0.58), designMin, designMax) : 0;
    const sideMax = design ? refs + center - designMin : room;
    return {
      stacked,
      columns: { design: center ? center + gap : 0, side: refs ? refs + gap : 0 },
      limits: { design: center, side: refs, sideMin, sideMax, designMin, designMax }
    };
  }
  // The two floating cards share an edge, independently of the split tracks
  // underneath. Returning to the split restores the previous canvas width.
  function sizeFloating() {
    const sideMax = available.width - available.inset - 20;
    const side = clamp(floatingWidth ?? 330, minSide, sideMax);
    limits = { design: 0, side, sideMin: minSide, sideMax };
    desk.style.setProperty("--floating-side", side + "px");
    report(right, "side", sideMax > minSide && side);
  }
  function layout(next) {
    panels = next;
    const { active, design, side, expanded } = next;
    if (!active) {
      available = undefined;
      wide = false;
      canvas.hidden = true;
      dockDelivery();
      desk.style.removeProperty("--design-column");
      desk.style.removeProperty("--side-column");
      return false;
    }
    if (right.parentElement !== desk) desk.append(right);
    // Title swaps and enlarged views use the same available space.
    const result = fit((available ??= measure()), design, side);
    wide = next.floating || (!expanded && !result.stacked);
    limits = result.limits;
    report(canvas, "design", !expanded && wide && limits.design);
    if (next.floating) sizeFloating();
    else report(right, "side", wide && limits.side);
    desk.style.setProperty("--design-column", result.columns.design + "px");
    desk.style.setProperty("--side-column", result.columns.side + "px");
    return result.stacked;
  }
  return {
    layout,
    prepareDesign() {
      // From a plain chat the grid takes over the card (including its
      // borders) and the delivery column. Read both before moving the card.
      if (!desk.parentElement.hasAttribute("data-reader"))
        available = measure(desk.offsetWidth + deliveryColumn(desk));
    },
    forFold(design, side) {
      const { stacked, columns } = fit(measure(), design, side);
      if (!stacked) return { ...columns, refresh };
    }
  };
}
