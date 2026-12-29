import { randomBytes } from "node:crypto";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Static } from "typebox";
import { Check } from "typebox/value";
import { z } from "zod";
import { designRaster } from "../kit/attachments/image.js";
import { readSource } from "../kit/attachments/source.js";
import { clientCommentParameters, designCommentParameters } from "../kit/prototype/design-comments.js";
import { readReview, type ReviewScope } from "../kit/prototype/review.js";
import { visualBounds } from "../kit/prototype/visual-bounds.js";
import { RequestInputError } from "../kit/request-input-error.js";
import { writeJsonSnapshot } from "../storage/snapshot-file.js";
import { containedDirectory, containedFile } from "./contained-path.js";
import { hash, selectDocumentId, withDesignStore } from "./design-store.js";
import { readScene, type Task } from "./prototype.js";

type Scene = Awaited<ReturnType<typeof readScene>>;
type Input = Omit<Static<typeof clientCommentParameters>, "doc"> & { doc?: string };
type Actor = "user" | "assistant";
type Options = { review?: ReviewScope; callId?: string };

const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);
const threadId = z.string().regex(/^c[a-f0-9]{32}$/);
const point = z.strictObject({ x: z.number(), y: z.number() });
const bounds = point.extend({ width: z.number().positive(), height: z.number().positive() });
const picture = z.strictObject({
  mimeType: z.enum(["image/png", "image/webp"]),
  data: z
    .string()
    .max(3 * 1024 * 1024)
    .regex(/^[a-zA-Z0-9+/]+=*$/)
});
const entry = z.strictObject({
  author: z.enum(["assistant", "user"]),
  body: z.string().trim().min(1).max(4995),
  createdAt: z.string(),
  image: picture.optional()
});
const thread = z.strictObject({
  threadId,
  status: z.enum(["open", "resolved"]),
  boardId: id.optional(),
  pageId: id.optional(),
  nodeId: id.optional(),
  target: z.string().max(120),
  region: bounds.optional(),
  pin: point.optional(),
  messages: z.array(entry).min(1),
  updatedAt: z.string()
});
const snapshot = z.strictObject({
  version: z.literal(1),
  threads: z.array(thread),
  recent: z.array(z.strictObject({ key: z.string(), input: z.string(), threadId })).max(256)
});
type Thread = z.infer<typeof thread>;
type State = z.infer<typeof snapshot>;
type Picture = z.infer<typeof picture>;
type Box = z.infer<typeof bounds>;
type Position = z.infer<typeof point>;
const maxBytes = 32 * 1024 * 1024;
const freshId = () => "c" + randomBytes(16).toString("hex");

async function readState(directory: string, name: string): Promise<State> {
  try {
    const { absolutePath, stat } = await containedFile(directory, name);
    if (stat.size > maxBytes) throw new Error("Design comments file exceeds 32 MiB.");
    const bytes = await readSource(absolutePath, "Design comments");
    return snapshot.parse(JSON.parse(bytes.toString("utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { version: 1, threads: [], recent: [] };
    throw error;
  }
}

// A design and its review share one task lock but have separate file lifetimes.
// Resolving a thread never changes the artifact digest or invalidates a pending edit.
async function withComments<T>(
  task: Task,
  doc: string | undefined,
  review: ReviewScope | undefined,
  work: (state: State, scene: Scene, digest: string, save: () => Promise<void>) => T | Promise<T>
) {
  return withDesignStore(task, async (store) => {
    if (review && doc && doc !== review.id) throw new RequestInputError("请选择此次批注对应的设计稿");
    const chosen = selectDocumentId(task, store, doc, review);
    const ref = store.index.find((i) => i.id === chosen);
    if (!ref) throw new RequestInputError("请在当前会话中选择已保存的设计稿");
    const scene = await readScene(task, ref.path, ref.sha256);
    const runtime = await containedDirectory(
      await realpath(task.workspaceRoot),
      [task.taskId, ".runtime", "design-comments"],
      true
    );
    const name = ref.id + ".json";
    const state = await readState(runtime, name);
    return work(state, scene, ref.sha256, async () => {
      const data = JSON.stringify(snapshot.parse(state));
      if (Buffer.byteLength(data) > maxBytes) throw new RequestInputError("本稿评论已超过 32 MiB");
      await writeJsonSnapshot(join(runtime, name), data, { mode: 0o600, dirMode: 0o700 });
    });
  });
}

function contains(rect: Box, p: Position) {
  return p.x >= rect.x && p.y >= rect.y && p.x <= rect.x + rect.width && p.y <= rect.y + rect.height;
}
function boardFor(scene: Scene, nodeId: string) {
  return scene.boards.find((b) => b.id === nodeId || scene.graph.isWithin(nodeId, b.id));
}
function pageOf(scene: Scene, boardId: string) {
  return scene.specs.get(boardId)?.pageId ?? "page";
}
function layerAnchor(scene: Scene, nodeId: string, pin?: Position) {
  const board = boardFor(scene, nodeId);
  const node = scene.graph.getNode(nodeId);
  if (!board || !node) throw new RequestInputError("找不到要评论的图层");
  return { boardId: board.id, nodeId, pageId: pageOf(scene, board.id), target: node.name, pin };
}

function anchor(scene: Scene, input: Input) {
  const { nodeId, x, y, bounds: region } = input;
  if (region) {
    const board = scene.boards.find((b) => b.id === nodeId);
    if (
      !board ||
      x !== undefined ||
      y !== undefined ||
      region.x < 0 ||
      region.y < 0 ||
      region.x + region.width > board.width + 0.001 ||
      region.y + region.height > board.height + 0.001
    )
      throw new RequestInputError("评论区域超出画板范围");
    return { pageId: pageOf(scene, board.id), boardId: board.id, region, target: board.name };
  }
  if ((x === undefined) !== (y === undefined)) throw new RequestInputError("请同时提供 x 和 y");
  const pin = x !== undefined && y !== undefined ? { x, y } : undefined;
  if (nodeId && scene.graph.getNode(nodeId)) return layerAnchor(scene, nodeId, pin);
  if (!pin) throw new RequestInputError("请指定图层 nodeId 或画布坐标 x 和 y");
  const pageId = nodeId ?? scene.doc.boards[0]?.pageId ?? "page";
  if (!scene.boards.some((b) => pageOf(scene, b.id) === pageId))
    throw new RequestInputError("找不到评论页面");
  // With a page target, x/y are relative to that page. The browser stacks
  // all pages in one world. Node targets already use local coordinates.
  const first = scene.doc.boards.find((b) => pageOf(scene, b.id) === pageId);
  if (first?.designInfo?.pageY !== undefined) pin.y += (first.y ?? 0) - first.designInfo.pageY;
  const board = scene.boards
    .slice()
    .reverse()
    .find((b) => pageOf(scene, b.id) === pageId && contains(b, pin));
  if (!board) return { pageId, pin, target: scene.doc.title };
  const leaf = scene.graph.hitTestDeep(pin.x, pin.y, scene.page.id);
  const node = leaf && scene.graph.isWithin(leaf.id, board.id) ? leaf : board;
  const box = visualBounds(scene.graph, node.id);
  return layerAnchor(scene, node.id, { x: pin.x - box.x, y: pin.y - box.y });
}

// Keep pins attached during layout, and retain the discussion if its target is removed.
function locate(scene: Scene, t: Thread) {
  const { nodeId, boardId, pin, region } = t;
  if (nodeId) {
    const board = boardFor(scene, nodeId);
    if (!board) return { boardId, deleted: true };
    const box = visualBounds(scene.graph, nodeId);
    return {
      boardId: board.id,
      pageId: pageOf(scene, board.id),
      x: box.x + (pin?.x ?? box.width / 2),
      y: box.y + (pin?.y ?? box.height / 2)
    };
  }
  if (region) {
    const b = scene.boards.find((board) => board.id === boardId);
    if (!b || region.x + region.width > b.width + 0.001 || region.y + region.height > b.height + 0.001)
      return { boardId, deleted: true };
    return { boardId, x: b.x + region.x + region.width / 2, y: b.y + region.y + region.height / 2 };
  }
  return { boardId, ...pin };
}

function visibleTo(scene: Scene, t: Thread, review?: ReviewScope) {
  const { boardId } = locate(scene, t);
  return !review || (!!boardId && review.boards.has(boardId));
}
function matches(scene: Scene, t: Thread, filter: Input) {
  if (filter.threadId) return t.threadId === filter.threadId;
  if ((filter.status ?? "open") !== "all" && t.status !== (filter.status ?? "open")) return false;
  const node = filter.nodeId;
  if (!node) return true;
  const at = locate(scene, t);
  if (node === t.nodeId || node === at.boardId || node === (at.pageId ?? t.pageId)) return true;
  if (!scene.graph.getNode(node)) return false;
  if (t.nodeId && scene.graph.getNode(t.nodeId) && scene.graph.isWithin(t.nodeId, node)) return true;
  return (
    at.x !== undefined &&
    at.y !== undefined &&
    pageOf(scene, boardFor(scene, node)?.id ?? "") === (at.pageId ?? t.pageId) &&
    contains(visualBounds(scene.graph, node), { x: at.x, y: at.y })
  );
}

function result(scene: Scene, threads: Thread[], offset = 0, imageLimit = 8) {
  const images: Array<{ type: "image"; mimeType: string; data: string }> = [];
  const page = threads.slice(offset, offset + 32).map((t) => ({
    ...t,
    ...locate(scene, t),
    messages: t.messages.map(({ image, ...item }) => {
      if (!image) return item;
      if (images.length >= imageLimit) return { ...item, hasImage: true };
      images.push({ type: "image", ...image });
      return { ...item, hasImage: true, image: images.length };
    })
  }));
  const next = offset + page.length;
  return { doc: scene.doc.id, threads: page, ...(next < threads.length ? { nextOffset: next } : {}), images };
}

async function attachment(raw: string): Promise<Picture> {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-zA-Z0-9+/]+={0,2})$/.exec(raw);
  if (!match) throw new RequestInputError("请选择 PNG、JPEG 或 WebP 图片");
  const converted = await designRaster(Buffer.from(match[2], "base64"), match[1]);
  const image = picture.safeParse({ mimeType: converted.mimeType, data: converted.data.toString("base64") });
  if (!image.success) throw new RequestInputError("图片太大，请缩小后重试");
  return image.data;
}

async function comments(task: Task, input: Input, author: Actor, { review, callId }: Options) {
  const { threadId, action, body } = input;
  const writing = action === "create" || action === "reply";
  if (
    (writing && !body?.trim()) ||
    (!writing && (body !== undefined || input.image !== undefined)) ||
    (action === "create" && threadId) ||
    (!threadId && action !== "create" && action !== "list") ||
    (action !== "create" && (input.x !== undefined || input.y !== undefined || input.bounds)) ||
    (action !== "list" &&
      (input.status || input.offset !== undefined || (action !== "create" && input.nodeId)))
  )
    throw new RequestInputError("请检查评论操作、目标和正文");
  const image = input.image === undefined ? undefined : await attachment(input.image);
  return withComments(task, input.doc, review, async (state, scene, digest, save) => {
    if (action === "list") {
      const selected = state.threads.filter((t) => visibleTo(scene, t, review) && matches(scene, t, input));
      return result(scene, selected, input.offset, author === "assistant" ? 8 : threadId ? Infinity : 0);
    }
    const key = callId ? hash(JSON.stringify([author, task.runId, callId])) : undefined;
    const receipt = key && state.recent.find((r) => r.key === key);
    const fingerprint = hash(JSON.stringify(input));
    if (receipt && receipt.input !== fingerprint) throw new RequestInputError("评论操作编号已使用");
    let t = state.threads.find((t) => t.threadId === (receipt ? receipt.threadId : threadId));
    const now = new Date().toISOString();
    if (action === "create" && !receipt) {
      if (input.digest && input.digest !== digest)
        throw new RequestInputError("设计稿已更新，请重新选择评论位置");
      t = { ...anchor(scene, input), threadId: freshId(), status: "open", messages: [], updatedAt: now };
      state.threads.push(t);
    }
    if (!t || !visibleTo(scene, t, review)) throw new RequestInputError("找不到该评论");
    if (!receipt) {
      if (writing) t.messages.push({ body: body!.trim(), author, createdAt: now, image });
      else t.status = action === "resolve" ? "resolved" : "open";
      t.updatedAt = now;
      if (key) {
        state.recent.push({ key, input: fingerprint, threadId: t.threadId });
        state.recent = state.recent.slice(-256);
      }
      await save();
    }
    return result(scene, [t], 0, author === "assistant" ? 8 : Infinity);
  });
}
export function designComments(task: Task, input: unknown, options: Options = {}) {
  if (!Check(designCommentParameters, input)) throw new RequestInputError("无效的设计评论参数");
  return comments(task, input, "assistant", options);
}
export function clientDesignComments(task: Task, input: unknown) {
  if (!Check(clientCommentParameters, input)) throw new RequestInputError("无效的设计评论参数");
  return comments(task, input, "user", { callId: input.requestId });
}

// Accepted review messages retain their IDs across retries and remain readable
// in the original conversation even when the design has since changed.
export async function recordDesignReview(task: Task, raw: string) {
  const review = readReview(raw);
  if (!review) return;
  return withComments(task, review.ref.id, undefined, async (state, scene, _digest, save) => {
    const known = new Set(state.threads.map((t) => t.threadId));
    const now = new Date().toISOString();
    for (const [index, comment] of review.comments.entries()) {
      const key = threadId.safeParse(comment.threadId);
      const identifier = key.success ? key.data : "c" + hash(raw + "#" + index).slice(0, 32);
      if (known.has(identifier)) continue;
      const { boardId, layerId, target, text } = comment;
      const { x, y, width, height } = comment.bounds;
      state.threads.push({
        threadId: identifier,
        boardId,
        pageId: pageOf(scene, boardId),
        nodeId: layerId,
        target,
        region: layerId ? undefined : { x, y, width, height },
        status: "open",
        updatedAt: now,
        messages: [{ author: "user", body: text, createdAt: now }]
      });
      known.add(identifier);
    }
    await save();
  });
}
