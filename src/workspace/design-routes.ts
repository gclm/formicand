import { viewPairs } from "../kit/prototype/layout.js";
import type { Layer, PrototypeDocument } from "../kit/prototype/schema.js";
import type { Playback } from "./design-play.js";

type Step = Playback["steps"][number];

// Infer a small set of independent routes. Use the authored hierarchy to
// decide what to try. Only the real renderer decides whether a target is
// reachable. Explicit Play steps cover deeper flows, forms and user intent.
export function designRoutes(doc: PrototypeDocument, start: string) {
  const boards = new Map(doc.boards.map((b) => [b.id, b]));
  const home = boards.get(start);
  if (!home) throw new Error("Unknown Play board " + start);
  const layers = new Map(doc.boards.flatMap((b) => b.layers.map((l) => [l.id, l] as const)));
  const linked = home.layers.filter((l) => l.focusBoard || l.toggle);
  const pairs = viewPairs(linked);
  const untried = new Set(linked.map((l) => l.id));
  const plans: Playback[] = [];
  const oneWay = new Set<string>();
  const empty = new Map<string, boolean>();
  const returns = new Map<string, Layer | undefined>();
  const toggles = new Map<string, Layer[]>();
  for (const l of linked) {
    if (!l.toggle) continue;
    const controls = toggles.get(l.toggle) ?? [];
    controls.push(l);
    toggles.set(l.toggle, controls);
  }
  function visible(layer: Layer, state: Map<string, boolean>) {
    let node: Layer | undefined = layer;
    while (node) {
      if (!(state.get(node.id) ?? !node.hidden)) return false;
      node = node.parent ? layers.get(node.parent) : undefined;
    }
    return true;
  }
  function flipped(layer: Layer, state: Map<string, boolean>) {
    const target = layer.toggle!;
    const show = pairs.has(layer.id) || !(state.get(target) ?? !layers.get(target)?.hidden);
    const next = new Map(state);
    next.set(target, show);
    if (layer.alternate) next.set(layer.alternate, !show);
    const shown = show ? target : layer.alternate;
    const hidden = show ? layer.alternate : target;
    const step: Step = {
      click: layer.id,
      expect: { ...(shown ? { visible: shown } : {}), ...(hidden ? { hidden } : {}) }
    };
    return { next, step };
  }
  // Only repeat shared controls for a real change of view. A popover,
  // switch or drawer only adds the actions newly reachable inside it.
  const states: { prefix: Step[]; state: Map<string, boolean>; view: boolean }[] = [
    { prefix: [], state: empty, view: true }
  ];
  const modes = new Set<string>();
  const gates = new Map<string, Layer[]>();
  for (const item of home.layers) {
    if (
      !["radio", "checkbox", "switch"].includes(item.type) ||
      item.enabledBy ||
      item.focusBoard ||
      item.toggle
    )
      continue;
    for (const key of [item.id, item.group])
      if (key) {
        const list = gates.get(key) ?? [];
        list.push(item);
        gates.set(key, list);
      }
  }
  let remaining = 0;
  let omittedViews = 0;
  for (const { prefix, state, view } of states) {
    for (const layer of linked) {
      if (
        prefix.some((s) => s.click === layer.id) ||
        (!view && !untried.has(layer.id)) ||
        !visible(layer, state)
      )
        continue;
      const gate = layer.enabledBy ? gates.get(layer.enabledBy)?.find((l) => visible(l, state)) : undefined;
      if (layer.enabledBy && !gate) continue;
      if (plans.length >= 16) {
        remaining++;
        continue;
      }
      const steps = prefix.slice();
      if (gate) steps.push({ click: gate.id, expect: { checked: gate.id, enabled: layer.id } });
      const focus = layer.focusBoard;
      if (focus) {
        steps.push({ click: layer.id, expect: { board: focus } });
        if (!returns.has(focus))
          returns.set(
            focus,
            boards.get(focus)?.layers.find((l) => l.focusBoard === start && !l.enabledBy && visible(l, empty))
          );
        const back = returns.get(focus);
        if (back) steps.push({ click: back.id, expect: { board: start } });
        else oneWay.add(layer.id);
      } else {
        const { step, next } = flipped(layer, state);
        steps.push(step);
        const controls = toggles.get(layer.toggle!) ?? [];
        const other = controls.find(
          (l) => l.id !== layer.id && !l.enabledBy && !l.focusBoard && !visible(l, state) && visible(l, next)
        );
        const pair = pairs.get(layer.id);
        const newlySelected = !(state.get(layer.toggle!) ?? !layers.get(layer.toggle!)?.hidden);
        const reverse =
          pair && newlySelected && visible(pair, next)
            ? pair
            : (other ?? (visible(layer, next) ? layer : undefined));
        if (reverse) {
          steps.push(flipped(reverse, next).step);
          untried.delete(reverse.id);
        } else oneWay.add(layer.id);
        const isView = !prefix.length && !!layer.alternate && (!pair || newlySelected);
        const opened = linked.some((l) => untried.has(l.id) && !visible(l, state) && visible(l, next));
        if (isView || opened) {
          const key = JSON.stringify([...next].sort(([a], [b]) => a.localeCompare(b)));
          if (!modes.has(key)) {
            modes.add(key);
            if (states.length < 12 && prefix.length < 5)
              states.push({ prefix: steps.slice(0, reverse ? -1 : undefined), state: next, view: isView });
            else omittedViews++;
          }
        }
      }
      plans.push({ start, steps });
      untried.delete(layer.id);
    }
  }
  return {
    plans,
    oneWay: [...oneWay],
    unchecked: [...untried].slice(0, 24),
    uncheckedCount: untried.size,
    remaining,
    omittedViews
  };
}
