import { Type, type Static } from "typebox";
import { Check, Errors } from "typebox/value";
import type { Page } from "playwright-core";
import { viewPairs } from "../kit/prototype/layout.js";
import { visualBounds } from "../kit/prototype/visual-bounds.js";
import { object } from "./design-document.js";
import { designRoutes } from "./design-routes.js";
import { PrototypeBrowser } from "./prototype-browser.js";
import { mount, type Preview } from "./prototype-snapshot.js";
import type { buildScene } from "../kit/prototype/scene.js";

const id = Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$" });
const optional = Type.Optional;
const strict = { additionalProperties: false };
const target = optional(Type.Union([id, Type.Array(id, { minItems: 1, maxItems: 32 })]));
const steps = Type.Array(
  Type.Object(
    {
      click: optional(id),
      input: optional(id),
      value: optional(Type.String({ maxLength: 2000 })),
      press: optional(
        Type.Enum([
          "Enter",
          "Tab",
          "Escape",
          "Space",
          "Shift+Tab",
          "Backspace",
          "ArrowUp",
          "ArrowDown",
          "ArrowLeft",
          "ArrowRight"
        ])
      ),
      scroll: optional(Type.Number({ minimum: -16384, maximum: 16384 })),
      expect: optional(
        Type.Object(
          {
            visible: target,
            hidden: target,
            checked: target,
            unchecked: target,
            enabled: target,
            disabled: target,
            focused: target,
            board: optional(id),
            value: optional(Type.Record(id, Type.String({ maxLength: 2000 })))
          },
          strict
        )
      ),
      shot: optional(Type.Union([Type.Boolean(), id]))
    },
    strict
  ),
  { minItems: 1, maxItems: 40 }
);
const playOptions = {
  required: optional(Type.Boolean()),
  replaces: optional(Type.String({ pattern: "^p[a-f0-9]{12}$" })),
  viewportWidth: optional(Type.Integer({ minimum: 80, maximum: 8192 })),
  viewportHeight: optional(Type.Integer({ minimum: 80, maximum: 4096 }))
};
export const playbackSchema = Type.Object({ start: id, steps, ...playOptions }, strict);
export type Playback = Static<typeof playbackSchema>;

export function parsePlayback(start: unknown, value: unknown, options?: unknown): Playback {
  const opts = options ?? {};
  if (!Check(Type.Object(playOptions, strict), opts))
    throw new Error(
      "Play options accept required (boolean), replaces (failed path ID) viewportWidth (80–8192) and viewportHeight (80–4096 pixels)."
    );
  if (!Check(id, start)) throw new Error("Start Play at a board ID.");
  // A boolean describes the action target. The stored and reported
  // expectation always names the actual layer that was checked.
  if (Array.isArray(value))
    value = value.map((step: unknown) => {
      if (!object(step) || !object(step.expect)) return step;
      const target = step.click ?? step.input;
      if (typeof target !== "string") return step;
      const expect = { ...step.expect };
      for (const [field, opposite] of [
        ["visible", "hidden"],
        ["checked", "unchecked"],
        ["enabled", "disabled"]
      ]) {
        for (const [key, other] of [
          [field, opposite],
          [opposite, field]
        ]) {
          const flag = expect[key];
          if (typeof flag !== "boolean") continue;
          if (!flag && expect[other] !== undefined)
            throw new Error("Use a single " + field + " or " + opposite + " check for the action target.");
          delete expect[key];
          expect[flag ? key : other] = target;
        }
      }
      return { ...step, expect };
    });
  if (!Check(steps, value)) {
    const error = Errors(steps, value)[0];
    throw new Error(
      "Play " + error.instancePath + " " + error.message + ". See design_help({topic:'Play'})."
    );
  }
  if (value.filter((s) => s.shot).length > 6) throw new Error("Take up to six Play screenshots.");
  for (const step of value) {
    const commands = [step.click, step.input, step.press, step.scroll].filter((v) => v !== undefined);
    if (
      commands.length > 1 ||
      (!commands.length && !step.expect && !step.shot) ||
      !!step.input !== (step.value !== undefined)
    )
      throw new Error(
        "Give each step one action, e.g. {click:id} or {input:id,value:'Hello'}, with optional expect and shot."
      );
  }
  return { start, steps: value, ...opts };
}

type Scene = ReturnType<typeof buildScene>;

async function focusBoard(page: Page, scene: Scene, id: string, viewportHeight?: number) {
  if (!scene.specs.has(id)) throw new Error("Unknown Play board " + id);
  if (scene.specs.get(id)?.hidden) throw new Error("Enable " + id + " before playback.");
  const { x, y, width, height } = visualBounds(scene.graph, id);
  const visibleHeight = Math.min(viewportHeight ?? height, height);
  const scale = Math.min(1, 1600 / Math.max(width, visibleHeight));
  await page.setViewportSize({ width: Math.ceil(width * scale), height: Math.ceil(visibleHeight * scale) });
  await page.locator(".prototype-world").evaluate(
    (world, params) => {
      world.dataset.activeBoard = params.id;
      for (const root of Array.from(world.querySelectorAll<HTMLElement>(':scope > [data-shape="board"]')))
        root.hidden = root.dataset.layer !== params.id;
      world.style.transform =
        "scale(" + params.scale + ") translate(" + -params.x + "px, " + -params.y + "px)";
      if (params.scroll) {
        // The transformed world spans every board. Constrain scrolling to
        // this board, even if another one starts far down the canvas.
        const port = document.getElementById("artifact-drawer")!;
        if (world.parentElement === port) {
          Object.assign(port.style, {
            height: "100vh",
            overflowX: "hidden",
            overflowY: "auto",
            scrollbarWidth: "none"
          });
          const sheet = document.createElement("div");
          Object.assign(sheet.style, { position: "relative", overflow: "clip" });
          port.append(sheet);
          sheet.append(world);
        }
        world.parentElement!.style.height = Math.ceil(params.height * params.scale) + "px";
        port.scrollTop = 0;
      }
    },
    { id, x, y, scale, height, scroll: viewportHeight !== undefined }
  );
  return scale;
}

async function scrollBoard(page: Page, amount: number, scale: number) {
  const port = page.locator("#artifact-drawer");
  const { x, y, before, limit } = await port.evaluate((el) => ({
    x: el.clientWidth / 2,
    y: el.clientHeight / 2,
    before: el.scrollTop,
    limit: el.scrollHeight - el.clientHeight
  }));
  const pixels = Math.round(amount * scale);
  const target = Math.max(0, Math.min(limit, before + pixels));
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, pixels);
  if (target !== before)
    await page.waitForFunction(
      ({ before }) => document.getElementById("artifact-drawer")!.scrollTop !== before,
      { before },
      { timeout: 1600 }
    );
  const top = await port.evaluate((el) => el.scrollTop);
  return {
    scrollTop: Math.round(top / scale),
    delta: Math.round((top - before) / scale),
    atLimit: top === 0 || top === limit
  };
}

async function targetPoint(page: Page, id: string) {
  return page.evaluate((id) => {
    const el = document.querySelector<HTMLElement>('[data-layer="' + id + '"]');
    if (!el) return { code: "unknown_target" };
    if (el.closest("[hidden]") || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      return { code: "target_hidden" };
    if (el.getAttribute("aria-disabled") === "true" || el.querySelector("input:disabled"))
      return { code: "target_disabled" };
    const box = el.getBoundingClientRect();
    let hit: string | undefined, coveringAncestor: string | undefined;
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.15, 0.2],
      [0.85, 0.2],
      [0.15, 0.8],
      [0.85, 0.8],
      [0.5, 0.12],
      [0.5, 0.88],
      [0.08, 0.5],
      [0.92, 0.5]
    ]) {
      const x = box.x + box.width * fx,
        y = box.y + box.height * fy;
      const top = document.elementFromPoint(x, y);
      if (top && el.contains(top) && (!top.closest("[role]") || top.closest("[role]") === el))
        return { x, y, partial: fx !== 0.5 || fy !== 0.5, hit, coveringAncestor };
      if (!hit) {
        const cover = top?.closest<HTMLElement>("[data-layer]");
        hit = cover?.dataset.layer;
        coveringAncestor = cover?.closest<HTMLElement>('[data-shape="board"] > [data-layer]')?.dataset.layer;
      }
    }
    return { code: hit ? "target_occluded" : "target_clipped", hit, coveringAncestor };
  }, id);
}
async function checkState(page: Page, expect: NonNullable<Playback["steps"][number]["expect"]>) {
  return page.evaluate((expect) => {
    const active = document.querySelector<HTMLElement>(".prototype-world")?.dataset.activeBoard;
    const failures: string[] = [];
    const checked: string[] = [];
    const shown: string[] = [];
    const values: Record<string, string> = {};
    const element = (id: string) => document.querySelector<HTMLElement>('[data-layer="' + id + '"]');
    if (expect.board && active !== expect.board)
      failures.push("Expected board " + expect.board + ", got " + active);
    for (const key of [
      "visible",
      "hidden",
      "checked",
      "unchecked",
      "enabled",
      "disabled",
      "focused"
    ] as const) {
      const ids = expect[key];
      for (const id of Array.isArray(ids) ? ids : ids ? [ids] : []) {
        const el = element(id);
        if (!el) {
          failures.push("Unknown " + id);
          continue;
        }
        const box = el.getBoundingClientRect();
        let left = Math.max(0, box.left),
          right = Math.min(innerWidth, box.right);
        let top = Math.max(0, box.top),
          bottom = Math.min(innerHeight, box.bottom);
        for (let p = el.parentElement; p && p.dataset.layer; p = p.parentElement) {
          if (getComputedStyle(p).overflow === "visible") continue;
          const outer = p.getBoundingClientRect();
          left = Math.max(left, outer.left);
          right = Math.min(right, outer.right);
          top = Math.max(top, outer.top);
          bottom = Math.min(bottom, outer.bottom);
        }
        const visible =
          !el.closest("[hidden]") &&
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          right > left &&
          bottom > top;
        const disabled = el.getAttribute("aria-disabled") === "true" || !!el.querySelector(":disabled");
        const state = el.getAttribute("aria-checked") ?? el.getAttribute("aria-pressed");
        const ok =
          key === "visible"
            ? visible
            : key === "hidden"
              ? !visible
              : key === "focused"
                ? el.contains(document.activeElement)
                : key === "disabled"
                  ? disabled
                  : key === "enabled"
                    ? !disabled
                    : state === String(key === "checked");
        if (!ok) failures.push("Expected " + key + " " + id);
        if (state === "true") checked.push(id);
        if (visible) shown.push(id);
      }
    }
    for (const [id, value] of Object.entries(expect.value ?? {})) {
      const input = element(id)?.querySelector("input");
      if (!input || input.value !== value) failures.push("Value mismatch " + id);
      if (input) values[id] = input.value.slice(0, 120);
    }
    return { board: active, checked, shown, values, failures };
  }, expect);
}

async function mountFlow(page: Page, scene: Scene, output: Preview) {
  const boxes = scene.boards;
  const x = Math.min(...boxes.map((b) => b.x)),
    y = Math.min(...boxes.map((b) => b.y));
  await mount(
    page,
    scene,
    scene.doc.boards,
    {
      x,
      y,
      width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
      height: Math.max(...boxes.map((b) => b.y + b.height)) - y
    },
    output.stockPreviews
  );
}

async function runPath(
  page: Page,
  scene: Scene,
  play: Playback,
  output: Preview,
  trace: Record<string, unknown>[]
) {
  let ok = true;
  let active = play.start;
  const viewportHeight =
    play.viewportHeight ?? (play.steps.some((s) => s.scroll !== undefined) ? 900 : undefined);
  let scale = await focusBoard(page, scene, active, viewportHeight);
  const shots: Buffer[] = [];
  for (const [index, step] of play.steps.entries()) {
    output.signal?.throwIfAborted();
    const target = step.click ?? step.input;
    const event: Record<string, unknown> = { step: index + 1, target, ok: true };
    trace.push(event);
    if (target) {
      const point = await targetPoint(page, target);
      if (point.code !== undefined) {
        Object.assign(event, point, { ok: false });
        ok = false;
      } else {
        if (point.partial)
          Object.assign(event, { partial: true, hit: point.hit, coveringAncestor: point.coveringAncestor });
        await page.mouse.click(point.x, point.y);
        if (step.input) {
          const focused = await page.evaluate(
            (id) =>
              document.activeElement instanceof HTMLInputElement &&
              document.activeElement.closest<HTMLElement>("[data-layer]")?.dataset.layer === id,
            target
          );
          if (!focused) {
            Object.assign(event, { ok: false, code: "input_not_focused" });
            ok = false;
          } else {
            await page.keyboard.press("ControlOrMeta+A");
            await page.keyboard.insertText(step.value ?? "");
          }
        }
      }
    } else if (step.press) await page.keyboard.press(step.press);
    else if (step.scroll !== undefined) Object.assign(event, await scrollBoard(page, step.scroll, scale));
    const next = await page.locator(".prototype-world").getAttribute("data-active-board");
    if (next && next !== active) {
      active = next;
      scale = await focusBoard(page, scene, active, viewportHeight);
    }
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    );
    if (ok) {
      const state = await checkState(page, step.expect ?? {});
      Object.assign(event, state);
      if (state.failures.length) {
        Object.assign(event, { ok: false, code: "expectation_failed" });
        ok = false;
      }
    }
    if ((step.shot || !ok) && output.onImage) {
      await page.waitForFunction(() => !document.querySelector(".prototype-world [data-sampling]"));
      const previous = shots.length;
      if (typeof step.shot === "string" && step.shot !== active && ok) {
        const loc = page.locator('[data-layer="' + step.shot + '"]');
        const box = await loc.boundingBox({ timeout: 1500 });
        const port = page.viewportSize()!;
        if (!box) event.shot = "hidden";
        else {
          // locator.screenshot scrolls its target into view, changing the
          // pointer test that follows it. Crop the current viewport instead.
          const x = Math.max(0, box.x),
            y = Math.max(0, box.y);
          const width = Math.min(port.width, box.x + box.width) - x,
            height = Math.min(port.height, box.y + box.height) - y;
          if (width < 1 || height < 1) event.shot = "outside_viewport";
          else shots.push(await page.screenshot({ animations: "disabled", clip: { x, y, width, height } }));
        }
      } else shots.push(await page.screenshot({ animations: "disabled" }));
      // A failed step captures the viewport, even when its requested crop
      // was a different layer. Hidden and offscreen crops emit no image.
      if (shots.length > previous) {
        event.board = active;
        event.imageNode = ok && typeof step.shot === "string" ? step.shot : active;
      }
    }
    if (!ok) break;
  }
  return shots;
}

// A failed assertion captures the actual screen, even without step.shot.
// Collect click destinations too, since specifying expect.board is optional.
export function playbackBoards(scene: Scene, plays: Playback[], auto?: string) {
  const ids = new Set<string>();
  const include = (id: string) => {
    let node = scene.graph.getNode(id);
    while (node) {
      const destination = scene.layers.get(node.id)?.focusBoard;
      if (destination) ids.add(destination);
      if (scene.specs.has(node.id)) {
        ids.add(node.id);
        break;
      }
      node = node.parentId ? scene.graph.getNode(node.parentId) : undefined;
    }
  };
  for (const plan of [...plays, ...(auto ? designRoutes(scene.doc, auto).plans : [])]) {
    ids.add(plan.start);
    for (const step of plan.steps) {
      if (step.click) include(step.click);
      if (step.input) include(step.input);
      if (step.expect?.board) ids.add(step.expect.board);
      if (typeof step.shot === "string") include(step.shot);
      if (step.press === "Enter" || step.press === "Space") {
        for (const id of [...ids])
          for (const layer of scene.specs.get(id)?.layers ?? [])
            if (layer.focusBoard) ids.add(layer.focusBoard);
      }
    }
  }
  return [...ids];
}

export async function playDesign(workspaceRoot: string, scene: Scene, play: Playback, output: Preview) {
  const browser = output.browser ?? new PrototypeBrowser(workspaceRoot, 0);
  const trace: Record<string, unknown>[] = [];
  const images = await browser.capture({ width: 1000, height: 800 }, output.signal, async (page) => {
    await mountFlow(page, scene, output);
    return runPath(page, scene, play, output, trace);
  });
  if (output.onImage) images.forEach(output.onImage);
  return {
    mode: "played",
    start: play.start,
    status: trace.every((step) => step.ok) ? "passed" : "needs_changes",
    steps: trace,
    screenshots: images.length
  };
}

export async function playRoutes(workspaceRoot: string, scene: Scene, start: string, output: Preview) {
  const { plans, ...coverage } = designRoutes(scene.doc, start);
  const passed: string[][] = [];
  const failed: Record<string, unknown>[] = [];
  const partial = new Set<string>();
  let steps = 0;
  if (plans.length) {
    const browser = output.browser ?? new PrototypeBrowser(workspaceRoot, 0);
    const images = await browser.capture({ width: 1000, height: 800 }, output.signal, async (page) => {
      await mountFlow(page, scene, output);
      const shots: Buffer[] = [];
      for (const plan of plans) {
        output.signal?.throwIfAborted();
        await page.evaluate(() => window.dispatchEvent(new Event("prototype-reset")));
        const trace: Record<string, unknown>[] = [];
        const view = shots.length ? { ...output, onImage: undefined } : output;
        shots.push(...(await runPath(page, scene, plan, view, trace)));
        steps += trace.length;
        const clicks = plan.steps.map((s) => s.click!);
        const error = trace.find((step) => !step.ok);
        for (const step of trace)
          if (step.partial && typeof step.target === "string") partial.add(step.target);
        if (error)
          failed.push({
            clicks,
            at: error.target,
            ...(error.imageNode ? { imageNode: error.imageNode, board: error.board, step: error.step } : {}),
            code: error.code,
            hit: error.hit,
            coveringAncestor: error.coveringAncestor,
            failures: error.failures
          });
        else passed.push(clicks);
      }
      return shots;
    });
    if (output.onImage) images.forEach(output.onImage);
  }
  return {
    mode: "played",
    start,
    status: failed.length ? "needs_changes" : passed.length ? "passed" : "not_run",
    steps,
    passed,
    failed,
    partial: [...partial],
    ...coverage
  };
}

// Check small, independent, newly affected branches against the same pointer
// target as Play. Keep gated paths for the caller's multi-step scenario.
export async function checkDirectActions(
  scene: Scene,
  boards: string[],
  touched: ReadonlySet<string>,
  output: Preview
) {
  const actions = scene.doc.boards
    .filter((b) => boards.includes(b.id))
    .flatMap((board) =>
      board.layers.filter((l) => l.focusBoard || l.toggle).map((layer) => ({ board: board.id, layer }))
    );
  if (!actions.length) return;
  // Prefer the edited controls and their destinations, so repeatedly
  // revising a long page does not always exercise the first eight links.
  const priority = ({ layer }: (typeof actions)[number]) =>
    touched.has(layer.id)
      ? 2
      : (layer.focusBoard && touched.has(layer.focusBoard)) || (layer.toggle && touched.has(layer.toggle))
        ? 1
        : 0;
  const pairs = viewPairs(scene.layers.values());
  actions.sort((a, b) => priority(b) - priority(a));
  const passed: string[] = [],
    untried: string[] = [],
    failed: { id: string; code: string; hit?: string }[] = [];
  if (!output.browser) return { status: "not_run", total: actions.length };
  await output.browser.capture({ width: 1000, height: 800 }, output.signal, async (page) => {
    await mountFlow(page, scene, output);
    for (const { board, layer } of actions.slice(0, 8)) {
      await page.evaluate(() => window.dispatchEvent(new Event("prototype-reset")));
      await focusBoard(page, scene, board);
      const point = await targetPoint(page, layer.id);
      if (point.code === "target_hidden" || point.code === "target_disabled") {
        untried.push(layer.id);
        continue;
      }
      if (point.code !== undefined) {
        failed.push({ id: layer.id, code: point.code, hit: point.hit });
        continue;
      }
      await page.mouse.click(point.x, point.y);
      const expect = layer.focusBoard
        ? { board: layer.focusBoard }
        : pairs.has(layer.id) || scene.layers.get(layer.toggle!)?.hidden
          ? { visible: layer.toggle }
          : { hidden: layer.toggle };
      const state = await checkState(page, expect);
      if (state.failures.length) failed.push({ id: layer.id, code: "expectation_failed" });
      else passed.push(layer.id);
    }
    return [];
  });
  return {
    mode: "played",
    passed,
    failed,
    notRun: untried,
    remaining: Math.max(0, actions.length - 8),
    ...(actions.length > 8 ? { unchecked: actions.slice(8, 24).map(({ layer }) => layer.id) } : {})
  };
}
