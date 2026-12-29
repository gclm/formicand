import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { BrowserUse } from "../kit/browser/browser-use.js";
import { browserUrl } from "../kit/browser/browser-contracts.js";
import { designInput, designViewport } from "../kit/browser/design-capture.js";
import { HttpError } from "./http.js";

const open = z.strictObject({
  action: z.literal("open"),
  path: z.string().min(1).max(2048),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  nodeId: z.string().min(1).max(64)
});
const session = z.string().uuid();
export const browserViewInput = z.union([
  open,
  z.strictObject({ action: z.literal("close"), session }),
  z.strictObject({
    action: z.literal("input"),
    session,
    sequence: z.number().int().positive(),
    input: designInput
  })
]);
type Request = z.infer<typeof browserViewInput>;
interface Viewer {
  owner: string;
  controller: BrowserUse;
  width: number;
  height: number;
  pageId: string;
  sequence: number;
  timer?: NodeJS.Timeout;
  busy: boolean;
}

// The interactive canvas has its own cookie jar. Only an explicit user gesture
// on a saved layer opens a page. The route never accepts a destination URL.
export class DesignBrowsers {
  private viewers = new Map<string, Viewer>();
  private closed = false;
  private async release(id: string) {
    const viewer = this.viewers.get(id);
    if (!viewer) return;
    this.viewers.delete(id);
    clearTimeout(viewer.timer);
    await viewer.controller.dispose();
  }
  async dispose() {
    this.closed = true;
    await Promise.all([...this.viewers.keys()].map((id) => this.release(id)));
  }
  async request(
    workspaceRoot: string,
    taskId: string,
    principal: string,
    body: Request,
    signal: AbortSignal
  ) {
    const owner = JSON.stringify([principal, workspaceRoot, taskId]);
    const id = body.action === "open" ? randomUUID() : body.session;
    let viewer = this.viewers.get(id);
    let start: { url: string; width: number; height: number; scrollX?: number; scrollY?: number } | undefined;
    if (body.action === "open") {
      const [{ readScene }, { BrowserUse }] = await Promise.all([
        import("../workspace/prototype.js"),
        import("../kit/browser/browser-use.js")
      ]);
      const scene = await readScene({ workspaceRoot, taskId, runId: "" }, body.path, body.digest).catch(
        (error: unknown) => {
          throw new HttpError(
            409,
            error instanceof Error && error.message === "Design version changed."
              ? "设计稿已更新，请重新打开"
              : "无法读取设计稿"
          );
        }
      );
      const layer = scene.specs.get(body.nodeId) ?? scene.layers.get(body.nodeId);
      if (!layer?.browserUrl) throw new HttpError(400, "请选择网页图层");
      let url: URL;
      try {
        url = new URL(browserUrl(layer.browserUrl));
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        throw new HttpError(400, "网页地址无效");
      }
      const width = Math.round(layer.width),
        height = Math.round(layer.height);
      if (
        url.search ||
        url.hash ||
        width < 1 ||
        height < 1 ||
        Math.max(width, height) > 4096 ||
        width * height > 8_000_000
      )
        throw new HttpError(400, "网页图层尺寸或地址无效");
      // Keep the interactive page in the same CSS pixels as the offline snapshot.
      // Apply initial scroll once. Subsequent input owns the page position.
      let viewport;
      try {
        viewport = designViewport({ width, height }, layer.browserFrame?.zoom);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        throw new HttpError(400, "网页图层尺寸或地址无效");
      }
      signal.throwIfAborted();
      if (this.closed || this.viewers.size >= 4) throw new HttpError(429, "请先关闭一个网页预览");
      const controller = new BrowserUse({ taskDirectory: join(workspaceRoot, taskId) });
      viewer = { owner, ...viewport, controller, pageId: "", sequence: 0, busy: false };
      this.viewers.set(id, viewer);
      start = {
        url: url.href,
        ...viewport,
        scrollX: layer.browserFrame?.scrollX,
        scrollY: layer.browserFrame?.scrollY
      };
    }
    if (!viewer || viewer.owner !== owner) throw new HttpError(404, "网页预览已结束");
    if (body.action === "close") {
      await this.release(id);
      return { closed: true };
    }
    if (
      body.action === "input" &&
      "x" in body.input &&
      (body.input.x >= viewer.width || body.input.y >= viewer.height)
    )
      throw new HttpError(400, "操作位置超出网页范围");
    if (viewer.busy || (body.action === "input" && body.sequence !== viewer.sequence + 1))
      throw new HttpError(409, "网页预览已变化，请重新打开");
    clearTimeout(viewer.timer);
    viewer.busy = true;
    try {
      if (start) {
        const result = await viewer.controller.openDesign(
          start.url,
          { width: start.width, height: start.height },
          signal
        );
        if (typeof result.pageId !== "string") throw new Error("Missing page.");
        viewer.pageId = result.pageId;
      }
      const page = await viewer.controller.captureDesign(
        viewer.pageId,
        {
          live: true,
          ...(start
            ? {
                viewport: { width: start.width, height: start.height },
                frame: { restore: false, scrollX: start.scrollX, scrollY: start.scrollY }
              }
            : {}),
          ...(body.action === "input" ? { interaction: body.input } : {})
        },
        signal
      );
      signal.throwIfAborted();
      if (page.png.length > 6 * 1024 * 1024 || !this.viewers.has(id)) throw new Error("No available frame.");
      viewer.timer = setTimeout(() => {
        void this.release(id).catch((error: unknown) =>
          console.warn("design-browser close", error instanceof Error ? error.name : "failed")
        );
      }, 120_000);
      viewer.timer.unref();
      return {
        session: id,
        stale: page.stale,
        navigated: page.navigated,
        sequence: ++viewer.sequence,
        host: new URL(page.url).host,
        width: page.width,
        height: page.height,
        image: page.png.toString("base64")
      };
    } catch (error) {
      await this.release(id);
      signal.throwIfAborted();
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "网页预览中断，请重新打开并检查页面状态", "design_browser_interrupted");
    } finally {
      viewer.busy = false;
    }
  }
}
