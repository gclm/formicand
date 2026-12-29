import { anchorBox, viewPairs } from "../../../src/kit/prototype/layout.ts";
const choices = ["radio", "checkbox", "switch"];
export const isChoice = (layer) => choices.includes(layer.type);

function setState(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

// The editable viewer, headless renderer and offline HTML share one state
// transition implementation. No application services are exposed to a design.
export function interactions({
  world,
  layers,
  specs,
  mounted,
  focus,
  visible,
  setVisible,
  onInteract,
  signal,
  panWithSpace = false
}) {
  const checked = new Set();
  // Controls only refer to siblings on their own board. Their values and
  // graph visibility outlive the DOM, including while a board is off screen.
  function refresh(controls) {
    if (!controls.length) return;
    let pairs;
    const enabled = new Set();
    for (const { layer } of controls) {
      if (!checked.has(layer.id)) continue;
      enabled.add(layer.id);
      if (layer.group) enabled.add(layer.group);
    }
    for (const { layer, el } of controls) {
      if (isChoice(layer)) setState(el, "aria-checked", String(checked.has(layer.id)));
      if (layer.enabledBy) {
        const blocked = !enabled.has(layer.enabledBy);
        setState(el, "aria-disabled", String(blocked));
        if (el.firstChild instanceof HTMLInputElement && el.firstChild.disabled !== blocked)
          el.firstChild.disabled = blocked;
      }
      if (layer.toggle) {
        const active = String(visible(layer.toggle));
        setState(el, "aria-expanded", active);
        if (el.dataset.buttonIcon) {
          for (const glyph of el.querySelectorAll(":scope > svg[data-expanded]"))
            glyph.toggleAttribute("hidden", glyph.dataset.expanded !== active);
        }
        if (layer.alternate) pairs ??= viewPairs(controls.map((item) => item.layer));
        if (pairs?.has(layer.id)) setState(el, "aria-pressed", active);
        else el.removeAttribute("aria-pressed");
      }
    }
  }

  function reflow(root, elements) {
    const spec = specs.get(root.dataset.layer);
    if (!spec?.reflow) return;
    const changed = spec.layers.some(
      (l) =>
        elements.get(l.id)?.hidden !== Boolean(l.hidden) &&
        l.position !== "absolute" &&
        (l.parent ? layers.get(l.parent) : spec)?.layout
    );
    root.toggleAttribute("data-reflow", changed);
    if (!root.isConnected) return;
    for (const l of spec.layers) {
      if (!l.anchorTo) continue;
      const el = elements.get(l.id),
        target = elements.get(l.anchorTo);
      if (!el || !target) continue;
      if (!changed) {
        el.style.left = l.x + "px";
        el.style.top = l.y + "px";
        continue;
      }
      const board = root.getBoundingClientRect();
      const scale = board.width / spec.width;
      if (!scale) continue;
      const parent = el.parentElement.getBoundingClientRect();
      const b = target.getBoundingClientRect();
      const anchor = {
        x: (b.left - board.left) / scale,
        y: (b.top - board.top) / scale,
        width: b.width / scale,
        height: b.height / scale
      };
      const box = anchorBox(l, anchor, spec);
      el.style.left = box.x - (parent.left - board.left) / scale + "px";
      el.style.top = box.y - (parent.top - board.top) / scale + "px";
    }
  }

  for (const layer of layers.values()) if (layer.checked && isChoice(layer)) checked.add(layer.id);

  function activate(event) {
    if (world.inert) return;
    if (event.target instanceof HTMLInputElement) {
      if (event.type === "click" && !event.target.disabled) onInteract();
      return;
    }
    const el = event.target.closest("[data-layer][role]");
    if (!el || el.getAttribute("aria-disabled") === "true") return;
    const layer = layers.get(el.dataset.layer);
    if (!layer) return;
    event.preventDefault();
    onInteract();
    const { controls, elements, root } = mounted.get(el.closest('[data-shape="board"]').dataset.layer);
    if (isChoice(layer)) {
      if (layer.type === "radio") {
        for (const item of controls) {
          if (item.layer.type === "radio" && item.layer.group === layer.group) checked.delete(item.layer.id);
        }
        checked.add(layer.id);
      } else if (!checked.delete(layer.id)) checked.add(layer.id);
    }
    if (layer.toggle && elements.has(layer.toggle)) {
      const target = elements.get(layer.toggle);
      target.hidden = el.hasAttribute("aria-pressed") ? false : !target.hidden;
      setVisible(layer.toggle, !target.hidden);
      if (layer.alternate && elements.has(layer.alternate)) {
        elements.get(layer.alternate).hidden = !target.hidden;
        setVisible(layer.alternate, target.hidden);
      }
      reflow(root, elements);
    }
    refresh(controls);
    if (layer.focusBoard) focus(layer.focusBoard);
  }
  world.addEventListener("input", onInteract, { signal });
  world.addEventListener("click", activate, { signal });
  // The editor's viewport arbitrates Space between panning and activation.
  // In the player and Play, match a button: press on release, never on repeat.
  let spaceTarget;
  world.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter" && !event.repeat) activate(event);
      if (!panWithSpace && event.key === " " && event.target.matches("[data-layer][role]")) {
        event.preventDefault();
        if (!event.repeat) spaceTarget = event.target;
      }
    },
    { signal }
  );
  if (!panWithSpace) {
    world.addEventListener(
      "focusout",
      () => {
        spaceTarget = undefined;
      },
      { signal }
    );
    world.addEventListener(
      "keyup",
      (event) => {
        if (event.key !== " ") return;
        if (spaceTarget === event.target) activate(event);
        spaceTarget = undefined;
      },
      { signal }
    );
  }

  return { checked, refresh, reflow };
}
