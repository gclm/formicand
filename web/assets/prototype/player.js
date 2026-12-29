import { interactions, isChoice } from "./interactions.js";

// Hydrate the exported HTML itself. Text and styles remain directly editable
// in the file and the player never needs the original project or a server.
const world = document.querySelector("[data-prototype-player]");
const layers = new Map(),
  specs = new Map(),
  mounted = new Map();
const views = [...world.querySelectorAll(":scope > [data-view]")];
const links = [...document.querySelectorAll("[data-screen]")];
for (const view of views) {
  const root = view.querySelector("[data-layer]");
  const elements = new Map(
    [root, ...root.querySelectorAll("[data-layer]")].map((el) => [el.dataset.layer, el])
  );
  const board = JSON.parse(root.dataset.model);
  board.layers = [];
  const controls = [];
  for (const [id, el] of elements) {
    if (el === root) continue;
    const layer = JSON.parse(el.dataset.model);
    layers.set(id, layer);
    board.layers.push(layer);
    if (isChoice(layer) || layer.enabledBy || layer.toggle) controls.push({ layer, el });
  }
  specs.set(board.id, board);
  mounted.set(board.id, { root, elements, controls });
}
let active = 0;
function fit() {
  for (const [i, view] of views.entries()) {
    view.hidden = i !== active;
    if (view.hidden) continue;
    const scale = Math.min(1, document.documentElement.clientWidth / Number(view.dataset.width));
    view.style.width = Number(view.dataset.width) * scale + "px";
    view.style.height = Number(view.dataset.height) * scale + "px";
    view.firstElementChild.style.transform = "scale(" + scale + ")";
  }
  for (const [i, link] of links.entries()) link.setAttribute("aria-current", String(i === active));
}
function focus(id) {
  const index = views.findIndex((view) => view.dataset.view === id);
  if (index < 0) return;
  active = index;
  fit();
  window.scrollTo(0, 0);
}
// Exports store shader pixels, not source code. Once a control changes,
// expose its updated content instead of covering it with an old still.
function revealChanges(el) {
  for (let node = el; node && node !== world; node = node.parentElement)
    node.removeAttribute("data-sampled-effect");
}
const changed = new MutationObserver((events) => {
  for (const { target, attributeName } of events)
    if (target.hasAttribute("data-layer"))
      revealChanges(attributeName === "hidden" ? target.parentElement : target);
});
changed.observe(world, {
  subtree: true,
  attributeFilter: ["hidden", "aria-checked", "aria-expanded", "aria-disabled"]
});
world.addEventListener("input", (event) => revealChanges(event.target));
const visibility = new Map();
interactions({
  world,
  layers,
  specs,
  mounted,
  focus,
  visible: (id) => visibility.get(id) ?? !layers.get(id)?.hidden,
  setVisible: (id, visible) => {
    // Baseline visibility in the model drives reflow; store transient values separately.
    visibility.set(id, visible);
  },
  onInteract: () => {}
});
for (const link of links) link.addEventListener("click", () => focus(link.dataset.screen));
window.addEventListener("resize", fit);
fit();
