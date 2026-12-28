import { ui } from "../ui/language.js";

const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
/** Size the two shared edges from the actual space left by the directory. */
export function createPanelWidths({ desk, anchor, resize }) {
  let designWidth,
    sideWidth,
    limits,
    available,
    active = false,
    wide = false,
    drag,
    frame;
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
      drag = {
        node,
        left: event.clientX,
        x: event.clientX,
        start: limits[name],
        initial: limits.design + limits.side,
        restore: anchor()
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
      const value = {
        Home: limits[name + "Min"],
        End: limits[name + "Max"],
        ArrowRight: limits[name] - 16,
        ArrowLeft: limits[name] + 16
      }[event.key];
      change(name, value, limits.design + limits.side, anchor());
    });
    node.addEventListener("dblclick", () => {
      const restore = anchor();
      if (name === "design") designWidth = undefined;
      else sideWidth = undefined;
      resize();
      restore?.();
    });
    desk.append(node);
    return node;
  }
  const canvas = grip("design", ui("调整设计稿宽度"));
  const right = grip("side", ui("调整右栏宽度"));
  function change(name, value, initial, restore) {
    const next = clamp(value, limits[name + "Min"], limits[name + "Max"]);
    if (name === "design") designWidth = next;
    else {
      if (limits.design) designWidth = initial - next;
      sideWidth = next;
    }
    resize();
    restore?.();
  }
  function apply() {
    frame = undefined;
    if (!drag || !wide) return;
    change(drag.node.dataset.divider, drag.start + drag.left - drag.x, drag.initial, drag.restore);
  }
  function finish() {
    if (!drag) return;
    cancelAnimationFrame(frame);
    if (frame !== undefined) apply();
    document.body.classList.remove("workspace-resizing");
    drag = undefined;
  }
  function report(node, name, size) {
    node.hidden = !size;
    if (!size) return;
    node.setAttribute("aria-valuemin", Math.round(limits[name + "Min"]));
    node.setAttribute("aria-valuemax", Math.round(limits[name + "Max"]));
    node.setAttribute("aria-valuenow", Math.round(size));
  }
  const observer = new ResizeObserver(() => {
    available = undefined;
    if (active && desk.clientWidth) resize();
  });
  observer.observe(desk);

  function measure() {
    const style = getComputedStyle(desk);
    return {
      width: desk.clientWidth,
      inset: parseFloat(style.getPropertyValue("--rail-inset")) || 0,
      gap: parseFloat(style.getPropertyValue("--panel-gap")) || 6
    };
  }
  function layout({ active: shown, design, side, expanded }) {
    active = shown;
    if (!shown) {
      available = undefined;
      wide = false;
      canvas.hidden = right.hidden = true;
      desk.style.removeProperty("--design-column");
      desk.style.removeProperty("--side-column");
      return false;
    }
    // A title swap or an expanded canvas never changes the available width.
    // Only measure after a real resize or when entering the shared layout.
    const { width, inset, gap } = (available ??= measure());
    const free = width - inset - gap * (Number(design) + Number(side));
    const minChat = 276;
    const sideMin = side ? 262 : 0;
    const designMin = design ? 310 : 0;
    const stacked = free < Math.max(782, minChat + sideMin + designMin);
    wide = !expanded && !stacked;
    const room = free - designMin - minChat;
    const refs = side ? clamp(sideWidth ?? Math.round(clamp(free * 0.246, 276, 360)), sideMin, room) : 0;
    const designMax = free - refs - minChat;
    const center = design ? clamp(designWidth ?? Math.round((free - refs) * 0.58), designMin, designMax) : 0;
    const sideMax = design ? refs + center - designMin : room;
    limits = { design: center, side: refs, sideMin, sideMax, designMin, designMax };
    report(canvas, "design", wide && center);
    report(right, "side", wide && refs);
    desk.style.setProperty("--design-column", (center ? center + gap : 0) + "px");
    desk.style.setProperty("--side-column", (refs ? refs + gap : 0) + "px");
    return stacked;
  }
  return { layout };
}
