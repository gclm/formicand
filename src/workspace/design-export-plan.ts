import { Check } from "typebox/value";
import { Type, type Static } from "typebox";
import { pathParts } from "./contained-path.js";
import { crop } from "./prototype-snapshot.js";
import type { buildScene } from "../kit/prototype/scene.js";

const formats = Type.Enum(["png", "jpeg", "webp", "pdf", "svg", "html-css", "html-tailwind"]);
const settings = Type.Object(
  {
    scale: Type.Optional(Type.Number({ minimum: 0.05, maximum: 8 })),
    quality: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    includeHtmlScaffold: Type.Optional(Type.Boolean()),
    includeLayerNames: Type.Optional(Type.Boolean()),
    includeLayerIds: Type.Optional(Type.Boolean())
  },
  { additionalProperties: false }
);
export type ExportRequest = {
  ids: string[];
  format: Static<typeof formats>;
  path: string;
  options: Static<typeof settings>;
};

export function parseExport(
  ids: string[],
  format: unknown,
  output: unknown,
  options: unknown = {}
): ExportRequest {
  if (!Check(formats, format))
    throw new Error("Export as png, jpeg, webp, svg, pdf, html-css or html-tailwind.");
  if (typeof output !== "string") throw new Error("Give a task-relative output path such as './exports'.");
  if (!ids.length || new Set(ids).size !== ids.length)
    throw new Error("Export at least one node. Use unique IDs.");
  const path = output.replace(/^\.\//, "").replace(/\/$/, "");
  if (
    !path ||
    path.length > 180 ||
    pathParts(path).some(
      (p) =>
        p.startsWith(".") ||
        /[<>:"|?*]|[. ]$/.test(p) ||
        /^((aux|con|prn|nul|lpt\d|com\d)(\.|$)|prototypes$)/i.test(p)
    )
  )
    throw new Error("Use an output path in this task's artifacts such as './exports'.");
  if (format.startsWith("html") ? !/\.html$/i.test(path) : /\.(png|jpe?g|webp|svg|pdf|html)$/i.test(path))
    throw new Error("Use a .html filename for HTML and a folder for image and PDF exports.");
  if (!Check(settings, options))
    throw new Error(
      "Export options: scale 0.05–8, quality 1–100, includeHtmlScaffold, includeLayerNames, includeLayerIds."
    );
  return { ids, format, path, options };
}

export function exportPlans(scene: ReturnType<typeof buildScene>, requests: ExportRequest[]) {
  const reserved = new Set<string>();
  let pixels = 0;
  return requests.map((request) => {
    const { format, ids, options, path } = request;
    const html = format.startsWith("html");
    const scale = ["svg", "pdf"].includes(format) || html ? 1 : (options.scale ?? 2);
    const views = ids.map((id) => {
      const { box, boardId } = crop(scene, id);
      const width = Math.ceil(box.width * scale),
        height = Math.ceil(box.height * scale);
      if (scale !== 1 || (!html && format !== "svg")) {
        pixels += width * height;
        if (width > 16384 || height > 16384 || width * height > 36_000_000 || pixels > 96_000_000)
          throw new Error("Reduce export scale or split large boards into separate calls.");
      }
      return { id, boardId, box, scale, width, height };
    });
    const names = html
      ? [path]
      : format === "pdf"
        ? [path + "/export.pdf"]
        : ids.map((id) => path + "/" + id + "." + format);
    for (const name of names) {
      const key = name.toLowerCase();
      if (reserved.has(key))
        throw new Error("Duplicate export path " + name + ". Choose distinct output paths.");
      reserved.add(key);
    }
    return { ...request, views, names };
  });
}
export type ExportPlan = ReturnType<typeof exportPlans>[number];
