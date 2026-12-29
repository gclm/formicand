import { isUnsplashImage } from "../kit/prototype/stock.js";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import { PrototypeBrowser } from "./prototype-browser.js";
import type { buildScene } from "../kit/prototype/scene.js";
import { visualBounds } from "../kit/prototype/visual-bounds.js";
import type { Board } from "../kit/prototype/schema.js";

type Scene = ReturnType<typeof buildScene>;
type Box = { x: number; y: number; width: number; height: number };
type View = { nodeId?: string; detail: boolean };
export interface Preview {
  browser?: PrototypeBrowser;
  stockPreviews?: ReadonlyMap<string, string>;
  signal?: AbortSignal;
  onPublished?: (receipt: { artifactPath: string; artifactId: string; sha256: string }) => void;
  onImage?: (png: Buffer) => void;
}

export function envelope(boards: Box[]) {
  const x = Math.min(...boards.map((b) => b.x));
  const y = Math.min(...boards.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boards.map((b) => b.x + b.width)) - x,
    height: Math.max(...boards.map((b) => b.y + b.height)) - y
  };
}

export function crop({ graph, layers, specs }: Scene, id: string) {
  if (!layers.has(id) && !specs.has(id))
    throw new Error(`Unknown screenshot target ${id}. Inspect the board and use a board or layer id.`);
  const box = visualBounds(graph, id);
  let boardId;
  let { x, y } = box;
  let right = x + box.width,
    bottom = y + box.height;
  for (let node = graph.getNode(id); node; node = node.parentId ? graph.getNode(node.parentId) : undefined) {
    if (!node.visible || node.opacity === 0)
      throw new Error(`${id} is hidden in the initial state. Inspect its visible parent instead.`);
    if (node.clipsContent) {
      const parent = visualBounds(graph, node.id);
      x = Math.max(x, parent.x);
      y = Math.max(y, parent.y);
      right = Math.min(right, parent.x + parent.width);
      bottom = Math.min(bottom, parent.y + parent.height);
    }
    if (specs.has(node.id)) {
      boardId = node.id;
      break;
    }
  }
  if (!boardId) throw new Error("Missing board for screenshot target.");
  if (right <= x || bottom <= y) throw new Error(`${id} is fully clipped. Inspect the containing board.`);
  return { boardId, box: { x, y, width: right - x, height: bottom - y } };
}

// Scale the world, not a giant backing bitmap. Even the full 100-board
// overview allocates at most a 400 × 400 screenshot.
function plan(scene: Scene, view: View, bounds: Box) {
  const { boardId, box } = view.nodeId ? crop(scene, view.nodeId) : { boardId: undefined, box: bounds };
  const limit = view.detail ? 1440 : 400;
  const scale = Math.min(1, limit / Math.max(box.width, box.height));
  const pixels = (n: number) => Math.min(limit, Math.ceil(n * scale));
  return { ...view, boardId, box, scale, width: pixels(box.width), height: pixels(box.height) };
}

const origin = "https://prototype.invalid";
const shell = "/assets/markdown/generated/shell/";
export const snapshotModule = origin + shell + "prototype-snapshot.js";
const web = new URL("../../../web/", import.meta.url);
// Nothing in a document can supply a URL, file path, script or style sheet.
const allowed =
  /^\/assets\/(?:fonts\.css|fonts\/Formicand(?:Sans|Text|Mono|UI[ST]C|Han[ST]C|Design(?:ChakraPetch|IBMPlexMono|Inter|SpaceGrotesk))-(?:Regular|SemiBold)\.woff2|markdown\/generated\/shell\/(?:prototype-snapshot\.(?:html|js|css)|prototype-canvas\.css|chunk-[A-Z0-9]+\.js|prototype-icons\/(?:(?:rounded|outlined|sharp)-\d+\.gz|(?:lucide|feather|phosphor)-\d+\.svg)))$/;

type Shot = ReturnType<typeof plan>;

// An overview needs the original stacking order. Detail requests need only
// the boards that own the selected layers, even when those boards overlap.
function selectedBoards(scene: Scene, plans: Shot[]) {
  const ids = new Set(plans.map((p) => p.boardId));
  const all = ids.has(undefined);
  return scene.doc.boards
    .filter((b) => !b.hidden && (all || ids.has(b.id)))
    .map((b) => {
      // Preserve world coordinates when earlier boards are left out.
      const { x, y } = visualBounds(scene.graph, b.id);
      return { ...b, x, y };
    });
}

export async function mount(
  page: Page,
  scene: Scene,
  boards: Board[],
  bounds: Box,
  previews?: Preview["stockPreviews"]
) {
  const missing = new Set<string>();
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    // The isolated page stays offline. Only serve host-decoded pixels for
    // the exact Unsplash URLs in this render, never forward browser traffic.
    const data =
      route.request().resourceType() === "image" && isUnsplashImage(url.href)
        ? previews?.get(url.href)
        : undefined;
    if (data) {
      const [prefix, payload] = data.split(",");
      try {
        await route.fulfill({
          contentType: prefix.slice(5, -7),
          body: Buffer.from(payload, "base64"),
          headers: { "Access-Control-Allow-Origin": "*" }
        });
      } catch (error) {
        if (!page.isClosed() && page.context().browser()?.isConnected()) throw error;
      }
      return;
    }
    if (url.origin === origin && allowed.test(url.pathname)) {
      const path = fileURLToPath(new URL(url.pathname.slice(1), web));
      try {
        await route.fulfill({ path });
        return;
      } catch (error) {
        if (page.isClosed()) return;
        missing.add(url.pathname);
        console.warn("Prototype preview asset failed", url.pathname, error);
      }
    }
    try {
      await route.abort();
    } catch (error) {
      // A stop may close the target while a font or icon is still in flight.
      if (!page.isClosed() && page.context().browser()?.isConnected()) throw error;
    }
  });
  page.on("console", (message) => {
    if (message.text().startsWith("Prototype icon unavailable")) missing.add("icon");
  });
  await page.goto(origin + shell + "prototype-snapshot.html");
  await page.evaluate(
    async ({ doc, bounds, moduleUrl }) => {
      const renderer = await import(moduleUrl);
      await renderer.render(JSON.parse(doc), bounds);
    },
    {
      doc: JSON.stringify({ ...scene.doc, authoring: undefined, boards }),
      bounds,
      moduleUrl: snapshotModule
    }
  );
  await page.waitForFunction(
    () =>
      !document.querySelector("[data-pending-icon]") &&
      Array.from(document.querySelectorAll<SVGUseElement>(".prototype-world use")).every(
        (use) => use.closest("[hidden]") || use.getBBox().width || use.getBBox().height
      ),
    undefined,
    { timeout: 3000 }
  );
  if (missing.size) throw new Error("Missing prototype assets: " + [...missing].join(", "));
}

async function capture(page: Page, scene: Scene, boards: Board[], plans: Shot[], output: Preview) {
  await mount(page, scene, boards, envelope(plans.map((p) => p.box)), output.stockPreviews);
  const images: Buffer[] = [];
  for (const { width, height, box, scale, boardId } of plans) {
    const current = page.viewportSize();
    if (current?.width !== width || current.height !== height) await page.setViewportSize({ width, height });
    await page.locator(".prototype-world").evaluate(
      (world, { box, scale, boardId }) => {
        for (const root of Array.from(world.querySelectorAll<HTMLElement>(':scope > [data-shape="board"]')))
          root.hidden = !!boardId && root.dataset.layer !== boardId;
        world.style.transform = `scale(${scale}) translate(${-box.x}px, ${-box.y}px)`;
      },
      { box, scale, boardId }
    );
    images.push(await page.screenshot({ type: "png", animations: "disabled" }));
  }
  return images;
}

export async function captureAtSize(root: string, scene: Scene, nodeId: string, output: Preview) {
  const { boardId, box } = crop(scene, nodeId);
  const shot = {
    boardId,
    nodeId,
    detail: true,
    box,
    width: Math.ceil(box.width),
    height: Math.ceil(box.height),
    scale: 1
  };
  const renderer = output.browser ?? new PrototypeBrowser(root, 0);
  const images = await renderer.capture(shot, output.signal, (page) =>
    capture(page, scene, selectedBoards(scene, [shot]), [shot], output)
  );
  return images[0];
}

export async function previewPrototype(
  workspaceRoot: string,
  scene: Scene,
  output: Preview,
  request?: { boardId?: string; nodeIds?: string[]; detail?: boolean },
  affected?: ReadonlySet<string>
) {
  const visible = scene.boards.filter((b) => b.visible);
  if (!visible.length) throw new Error("Enable a board before taking a screenshot.");
  const bounds = envelope(visible);
  const views: View[] = [];
  if (request) {
    if (request.boardId && request.nodeIds) throw new Error("Use either boardId or nodeIds.");
    if (request.boardId && !scene.specs.has(request.boardId)) throw new Error("Unknown board.");
    const ids = request.nodeIds ?? [request.boardId];
    for (const nodeId of ids) views.push({ nodeId, detail: request.detail ?? false });
  } else {
    views.push({ detail: false });
    const board = visible.find((b) => affected?.has(b.id)) ?? visible[0];
    if (visible.length > 1 || Math.max(board.width, board.height) > 400)
      views.push({ nodeId: board.id, detail: true });
  }
  const plans = views.map((view) => plan(scene, view, bounds));
  const boards = selectedBoards(scene, plans);
  const issues = request
    ? (await import("./prototype-layout.js")).layoutIssues(boards, 10, undefined, scene.doc.fonts)
    : [];
  const diagnostics = request
    ? { layoutChecked: true, ...(issues.length ? { layoutIssues: issues } : {}) }
    : {};
  if (!output.onImage)
    return {
      ...diagnostics,
      visualCheck: "Image input unavailable. Use inspect and layoutIssues. Do not claim visual verification."
    };
  try {
    const renderer = output.browser ?? new PrototypeBrowser(workspaceRoot, 0);
    const images = await renderer.capture(plans[0], output.signal, (page) =>
      capture(page, scene, boards, plans, output)
    );
    output.signal?.throwIfAborted();
    images.forEach(output.onImage);
    return {
      ...diagnostics,
      screenshots: plans.map(({ nodeId, boardId, detail, width, height }) => ({
        nodeId,
        detail,
        width,
        height,
        documentTitle: scene.doc.title,
        ...(boardId ? { boardName: scene.specs.get(boardId)?.name } : {}),
        ...(nodeId && nodeId !== boardId ? { nodeName: scene.layers.get(nodeId)?.name ?? nodeId } : {})
      })),
      visualCheck:
        "Inspect the attached renders in order. Check hierarchy, alignment, clipping, contrast and data labels. Trace the main action to its visible result. Fix concrete defects and recheck."
    };
  } catch (error) {
    // Once the artifact exists, cancellation of the extra check cannot undo it.
    if (output.signal?.aborted) {
      if (request) output.signal.throwIfAborted();
      return { visualCheck: "Screenshot cancelled." };
    }
    console.warn("Could not render the prototype preview", error);
    return {
      ...diagnostics,
      visualCheck:
        "Screenshot unavailable. Check the bundled renderer and browser. Use inspect and layoutIssues meanwhile. Do not claim a visual check."
    };
  }
}
