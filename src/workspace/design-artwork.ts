import { PNG } from "pngjs";
import { SaxesParser } from "saxes";
import { object, type Props, type NodeEntry } from "./design-document.js";
import { sanitizedPng } from "./design-media.js";
import { TraceLimit, tracePixels } from "./design-trace.js";

type Destination = { id: string; subject: string; width: number; height: number };
export type Artwork = {
  kind: "svg" | "icons";
  targets: Destination[];
  columns: number;
  rows: number;
  prompt: string;
  line: number;
};

export function planArtwork(
  kind: Artwork["kind"],
  value: unknown,
  description: unknown,
  line: number,
  find: (id: string) => NodeEntry
): Artwork {
  if (typeof description !== "string" || !description.trim() || description.length > 3500)
    throw new Error("Use a prompt or shared icon style of 1–3500 characters.");
  const items: unknown[] =
    kind === "svg" ? [{ nodeId: value, subject: "Artwork" }] : Array.isArray(value) ? value : [];
  if (!items.length || items.length > 9)
    throw new Error("Generate('icons',[{nodeId,subject},...],style) needs 1–9 icons.");
  const targets = items.map((item) => {
    if (
      !object(item) ||
      typeof item.nodeId !== "string" ||
      typeof item.subject !== "string" ||
      !item.subject.trim() ||
      item.subject.length > 100 ||
      Object.keys(item).some((k) => k !== "subject" && k !== "nodeId")
    )
      throw new Error("Supply a frame ID and one short subject per icon.");
    const { id, props } = find(item.nodeId);
    const { width, height } = props;
    if (
      props.type !== "frame" ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      width <= 0 ||
      height <= 0 ||
      (kind === "icons" && width !== height)
    )
      throw new Error("Use fixed-size empty frames for vector artwork. Icon frames must be square.");
    return { id, subject: item.subject.trim(), width, height };
  });
  if (
    new Set(targets.map((t) => t.id)).size !== targets.length ||
    new Set(targets.map((t) => t.subject.toLowerCase())).size !== targets.length
  )
    throw new Error("Use one distinct frame and subject per icon.");
  const columns = Math.ceil(Math.sqrt(targets.length)),
    rows = Math.ceil(targets.length / columns);
  const request =
    kind === "svg"
      ? "One isolated vector-style drawing. " + description
      : "Draw a sheet of " +
        targets.length +
        " separate icons in a grid of " +
        columns +
        " equal columns and " +
        rows +
        " equal rows. Center each symbol in its own cell, leaving a clear margin. No grid lines, captions or numbers. Leave any unused cells blank. Subjects in reading order: " +
        targets.map((t, i) => i + 1 + ". " + t.subject).join(", ") +
        ". Shared style: " +
        description;
  return {
    kind,
    targets,
    columns,
    rows,
    line,
    prompt:
      request +
      ". Flat solid inks, sharp contours, no shadows or gradients. Use a transparent background or pure white matte. Keep all edges inside the image."
  };
}

// An image provider may supply flat SVG paths. Parse inert geometry and
// colors only, never put provider markup, scripts or URLs in the document.
function svgPaths(bytes: Buffer, target: Destination): Props[] {
  const layers: Props[] = [];
  const parser = new SaxesParser({ xmlns: false });
  let viewBox: number[] | undefined;
  const invalid = () => {
    throw new Error("Use a flat path-only SVG with solid colors and a viewBox.");
  };
  parser.on("doctype", invalid);
  parser.on("opentag", ({ name, attributes }) => {
    if (name === "svg" && !viewBox) {
      if (!Object.hasOwn(attributes, "viewBox")) invalid();
      viewBox = attributes.viewBox.trim().split(/[ ,]+/).map(Number);
      if (
        viewBox.length !== 4 ||
        viewBox.some((x) => !Number.isFinite(x) || Math.abs(x) > 16384) ||
        viewBox[2] <= 0 ||
        viewBox[3] <= 0 ||
        Object.keys(attributes).some((k) => !["xmlns", "viewBox", "width", "height", "version"].includes(k))
      )
        invalid();
      return;
    }
    const { d, fill = "#000000", "fill-rule": fillRule = "nonzero" } = attributes;
    if (
      name !== "path" ||
      !viewBox ||
      layers.length >= 64 ||
      Object.keys(attributes).some((k) => !["d", "fill", "fill-rule", "id"].includes(k)) ||
      !/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(fill) ||
      !["evenodd", "nonzero"].includes(fillRule) ||
      !d ||
      d.length > 48000 ||
      !/^[Mm][MmLlHhVvCcSsQqTtAaZzEe0-9.,+ \-\r\n\t]+$/.test(d)
    )
      invalid();
    layers.push({
      type: "path",
      name: "Vector " + (layers.length + 1),
      x: 0,
      y: 0,
      width: target.width,
      height: target.height,
      viewBox,
      geometry: d,
      fill,
      fillRule
    });
  });
  parser.write(bytes.toString("utf8")).close();
  if (!layers.length) invalid();
  return layers;
}

function cell(sheet: PNG, request: Artwork, index: number) {
  const { rows, columns } = request;
  const x = index % columns,
    y = Math.floor(index / columns);
  const left = Math.round((sheet.width * x) / columns),
    top = Math.round((sheet.height * y) / rows);
  const width = Math.round((sheet.width * (x + 1)) / columns) - left,
    height = Math.round((sheet.height * (y + 1)) / rows) - top;
  if (!width || !height) throw new Error("Image smaller than icon grid.");
  const region = new PNG({ width, height });
  PNG.bitblt(sheet, region, left, top, width, height, 0, 0);
  const { data } = region;
  // Keep white artwork on transparent canvases. Only drop a white matte
  // on images returned opaque, with white at all four corners.
  const white = (i: number) =>
    data[i] >= 250 && data[i + 1] >= 250 && data[i + 2] >= 250 && data[i + 3] === 255;
  if (
    [0, width - 1, width * (height - 1), width * height - 1].every((i) => white(4 * i)) &&
    !data.some((v, i) => i % 4 === 3 && v < 255)
  )
    for (let i = 0; i < data.length; i += 4) if (white(i)) data[i + 3] = 0;
  return region;
}

export async function drawArtwork(request: Artwork, bytes: Buffer) {
  if (
    request.kind === "svg" &&
    bytes.length <= 512 * 1024 &&
    /^\s*<(?:svg\b|\?xml)/.test(bytes.toString("utf8", 0, 100))
  ) {
    return { method: "svg-paths", layers: [svgPaths(bytes, request.targets[0])] };
  }
  const sheet = PNG.sync.read(await sanitizedPng(bytes));
  const layers = request.targets.map((target, index) => {
    const pixels = cell(sheet, request, index);
    const paths = traceResult(pixels, target, request.kind);
    return paths.map((path, i) => ({ ...path, name: target.subject.slice(0, 84) + " " + (i + 1) }));
  });
  if (Buffer.byteLength(JSON.stringify(layers)) > 512 * 1024)
    throw new Error("Artwork exceeds vector budget.");
  return { method: "raster-trace", layers };
}

// Keep the first usable resolution. A textured model response can exceed
// the contour budget even for simple artwork due to its antialiased edges.
function traceResult(pixels: PNG, target: Destination, kind: Artwork["kind"]) {
  const icons = kind === "icons";
  for (let detail = icons ? 96 : 224; ; detail = Math.floor(detail / 2)) {
    try {
      return tracePixels(pixels, target, icons ? 4 : 8, detail);
    } catch (error) {
      if (!(error instanceof TraceLimit) || detail <= 64) throw error;
    }
  }
}
