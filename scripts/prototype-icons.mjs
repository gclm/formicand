import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { convert } from "fontverter";
import { Blob, Buffer as ShapingBuffer, Face, Font, Variation, shape } from "harfbuzzjs";

const sources = { lucide: "lucide", feather: "feather", phosphor: "ph" };
const groupSize = 64;
const read = async (file) => JSON.parse(await readFile(join("node_modules", file), "utf8"));

async function iconSet(key) {
  return read(`@iconify-json/${sources[key]}/icons.json`);
}

export async function prototypeIconNames() {
  const names = {
    material: Object.keys(await read("@material-symbols/metadata/versions.json")).sort()
  };
  for (const key of Object.keys(sources)) {
    const { icons, aliases } = await iconSet(key);
    names[key] = [...Object.keys(icons), ...Object.keys(aliases ?? {})].sort();
  }
  return names;
}

// Only the pinned packages supply artwork. Neither a design file nor a tool
// argument can supply SVG markup, an asset URL or a symbol fragment.
function symbol(set, name, index) {
  const alias = set.aliases?.[name];
  const icon = set.icons[alias?.parent ?? name];
  if (
    !icon ||
    (alias && Object.keys(alias).length !== 1) ||
    /<(?!\/?(?:path|g|rect|circle|ellipse)\b)|\bon\w+\s*=|href|url\(/i.test(icon.body)
  )
    throw new Error(`Unsupported prototype icon: ${set.prefix}/${name}`);
  return `<symbol id="g${index}" viewBox="0 0 ${icon.width ?? set.width} ${icon.height ?? set.height}">${icon.body}</symbol>`;
}

// Material's OpenType avar table maps each named weight to a fraction
// between the regular outline and the corresponding thin or bold master.
function weightCurve(face) {
  const table = face.referenceTable("avar");
  const data = new DataView(table.buffer, table.byteOffset, table.byteLength);
  let at = 8;
  for (let i = 0; i < face.getAxisInfos().wght.axisIndex; i++) at += 2 + 4 * data.getUint16(at);
  const count = data.getUint16(at);
  return Array.from({ length: count }, (_, i) => [
    Math.round(400 + (300 * data.getInt16(at + 2 + i * 4)) / 16384),
    Math.abs(data.getInt16(at + 4 + i * 4) / 16384)
  ]);
}

async function materialStyle(style) {
  const bytes = await convert(
    await readFile(`node_modules/material-symbols/material-symbols-${style}.woff2`),
    "sfnt"
  );
  const face = new Face(new Blob(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
  const [regular, thin, bold] = [400, 100, 700].map((weight) => {
    const font = new Font(face);
    font.setVariations([new Variation("wght", weight)]);
    return font;
  });
  // Store one path and two coordinate deltas per glyph. At 24px a design
  // unit is 1/40px. The renderer needs no icon fonts, shaper or WASM.
  function glyph(name) {
    const buffer = new ShapingBuffer();
    buffer.addText(name);
    buffer.guessSegmentProperties();
    shape(regular, buffer);
    const infos = buffer.getGlyphInfos();
    if (infos.length !== 1 || !infos[0].codepoint) throw new Error(`Missing ${style} symbol: ${name}`);
    const id = infos[0].codepoint;
    const number = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;
    const base = [];
    const path = regular.glyphToPath(id).replace(number, (n) => {
      const value = Math.round(Number(n));
      base.push(value);
      return String(value);
    });
    const delta = (font) => {
      const values = font.glyphToPath(id).match(number);
      if (!values || values.length !== base.length) throw new Error(`Incompatible ${style} symbol: ${name}`);
      return values.map((n, i) => Math.round(Number(n)) - base[i]);
    };
    return [path, delta(thin), delta(bold)];
  }
  return { glyph, curve: weightCurve(face), size: face.upem };
}

export async function buildPrototypeIcons(destination) {
  const dir = join(destination, "prototype-icons");
  await mkdir(dir, { recursive: true });
  const names = await prototypeIconNames();
  for (const key of Object.keys(sources)) {
    const set = await iconSet(key);
    for (let i = 0; i < names[key].length; i += groupSize) {
      const symbols = names[key].slice(i, i + groupSize).map((name, index) => symbol(set, name, index));
      await writeFile(
        join(dir, `${key}-${i / groupSize}.svg`),
        `<svg xmlns="http://www.w3.org/2000/svg">${symbols.join("")}</svg>`
      );
    }
  }
  const styles = {};
  for (const style of ["rounded", "outlined", "sharp"]) {
    const { glyph, curve, size } = await materialStyle(style);
    styles[style] = { curve, size };
    for (let i = 0; i < names.material.length; i += groupSize) {
      const group = names.material.slice(i, i + groupSize).map(glyph);
      await writeFile(join(dir, `${style}-${i / groupSize}.gz`), gzipSync(JSON.stringify(group)));
    }
  }
  return { names, styles, groupSize };
}
