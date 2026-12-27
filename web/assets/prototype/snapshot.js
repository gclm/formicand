import { buildScene } from "../../../src/kit/prototype/scene.ts";
import { mountScene } from "./scene-view.js";
import "./snapshot.css";

// A separate, offline page. Only a validated, published document crosses
// into it. Use the viewer's real layer, control and icon implementations.
export function render(doc, bounds) {
  const world = document.querySelector(".prototype-world");
  const scene = buildScene(doc);
  // The viewer normally owns this signal. Each offline page owns one scene.
  const lifetime = new AbortController();
  window.addEventListener("pagehide", () => lifetime.abort(), { once: true });
  mountScene(world, scene, () => {}, lifetime.signal).paint(bounds, 1);
  // Force layout before checking document.fonts.ready (including CJK subsets).
  world.getBoundingClientRect();
  return document.fonts.ready.then(() => {
    if ([...document.fonts].some((face) => face.status === "error"))
      throw new Error("Prototype font unavailable.");
  });
}
