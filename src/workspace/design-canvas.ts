import { z } from "zod";
import type { DesignEditor } from "./design-editor.js";
import type { Task } from "./prototype.js";
import { designFiles } from "./prototype.js";
import { hash, withDesignStore } from "./design-store.js";
import { editCanvas } from "./design.js";

// Human gestures use a closed vocabulary. Neither code nor executable helpers
// cross the HTTP boundary. One gesture is one atomic edit, even for a selection.
const id = z
  .string()
  .regex(/^[\w-]+(?:\/[\w-]+)*$/)
  .max(256);
const scalar = z.number().min(-100000).max(100000);
const size = z.union([z.number().positive().max(32768), z.enum(["fit_content", "fill_container"])]);
const color = z.string().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
const patch = z
  .strictObject({
    name: z.string().trim().min(1).max(160),
    content: z.string().max(8192),
    x: scalar,
    y: scalar,
    width: size,
    height: size,
    rotation: scalar,
    fontSize: z.number().positive().max(512),
    fontWeight: z.number().int().min(100).max(900),
    fill: color,
    color,
    opacity: z.number().min(0).max(1),
    cornerRadius: z.number().nonnegative().max(8192),
    layout: z.enum(["horizontal", "vertical", "none"]),
    gap: scalar,
    padding: z.number().nonnegative().max(8192),
    position: z.enum(["absolute", "flow"]),
    enabled: z.boolean(),
    reusable: z.boolean(),
    justifyContent: z.enum(["start", "center", "end", "space_between", "space_around"]),
    alignItems: z.enum(["start", "center", "end"]),
    textAlign: z.enum(["left", "center", "right", "justify"]),
    focusBoard: id.nullable()
  })
  .partial();
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("update"), id, patch: patch.refine((p) => Object.keys(p).length > 0) }),
  z.strictObject({
    action: z.literal("insert"),
    parent: id,
    type: z.enum(["rectangle", "ellipse", "text", "frame", "note"]),
    patch
  }),
  z.strictObject({ action: z.literal("instance"), parent: id, ref: id }),
  z.strictObject({ action: z.literal("move"), id, parent: id, index: z.number().int().min(0).max(5000) }),
  z.strictObject({
    action: z.literal("copy"),
    id,
    patch: z.strictObject({ x: scalar, y: scalar }).optional()
  }),
  z.strictObject({ action: z.literal("delete"), id })
]);
export const canvasRequest = z.strictObject({
  doc: z.string().regex(/^[a-f0-9]{20}$/),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  edit: z.union([
    z.strictObject({
      view: z.string().uuid().optional(),
      select: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/)).max(100)
    }),
    z.enum(["undo", "redo"]),
    z.array(command).min(1).max(100)
  ])
});
type Input = z.infer<typeof canvasRequest>;

function apply(editor: DesignEditor, commands: z.infer<typeof command>[]) {
  const selection: string[] = [];
  for (const c of commands) {
    let value: unknown;
    switch (c.action) {
      case "update":
        // A hand-set dimension replaces the previous text growth preference.
        // Flow margins are invalid after a drag makes a child absolute.
        value = editor.run(
          "Update",
          [
            c.id,
            {
              ...c.patch,
              ...(c.patch.width !== undefined || c.patch.height !== undefined ? { textGrowth: null } : {}),
              ...(c.patch.position === "absolute"
                ? { margin: null, marginTop: null, marginRight: null, marginBottom: null, marginLeft: null }
                : {})
            }
          ],
          1
        );
        break;
      case "insert":
        value = editor.run("Insert", [c.parent, { type: c.type, ...c.patch }], 1);
        break;
      case "instance":
        value = editor.run("Insert", [c.parent, { type: "ref", ref: c.ref }], 1);
        break;
      case "copy":
        value = editor.run("Copy", [c.id, undefined, c.patch], 1);
        break;
      case "move":
        value = editor.run("Move", [c.id, c.parent, c.index], 1);
        break;
      case "delete":
        editor.run("Delete", [c.id], 1);
        break;
    }
    if (typeof value === "string") selection.push(value);
  }
  return selection;
}

export async function changeCanvas(
  location: Pick<Task, "workspaceRoot" | "taskId">,
  principal: string,
  { doc, digest, edit }: Input,
  signal?: AbortSignal
) {
  const task = { ...location, runId: "canvas-" + hash(principal).slice(0, 24) };
  if (typeof edit === "object" && "select" in edit) {
    const owner = task.runId + "-" + (edit.view ?? "");
    await withDesignStore(task, async (store) => {
      if (edit.select.length) {
        if (!store.index.some((f) => f.id === doc && f.sha256 === digest)) return;
        store.state.canvas = { doc, digest, ids: edit.select, owner };
      } else {
        if (
          store.state.canvas?.doc !== doc ||
          store.state.canvas.owner !== owner ||
          store.state.canvas.digest !== digest
        )
          return;
        delete store.state.canvas;
      }
      await store.save();
    });
    return { selection: edit.select };
  }
  let selection: string[] = [];
  const outcome = await editCanvas(
    task,
    doc,
    digest,
    typeof edit === "string"
      ? edit
      : (editor) => {
          selection = apply(editor, edit);
        },
    signal
  );
  const files = await designFiles(task);
  return { files, file: files.find((f) => f.id === doc), selection, ...outcome };
}
