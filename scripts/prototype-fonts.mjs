import { readFile } from "node:fs/promises";
import { convert } from "fontverter";
import { Blob, Face, Font } from "harfbuzzjs";

// The renderer uses these static faces with kerning and ligatures disabled.
// Extract advances at build time. Remote agents need neither a GUI nor a
// font installation. Keep the two weights' identical Han metrics only once.
export async function prototypeAdvances() {
  const tables = {};
  for (const [key, family] of [
    ["400", "Sans-Regular"],
    ["600", "Sans-SemiBold"],
    ["han", "UISC-Regular"],
    ["han", "UITC-Regular"]
  ]) {
    const bytes = await convert(await readFile(`web/assets/fonts/Formicand${family}.woff2`), "sfnt");
    const face = new Face(
      new Blob(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    );
    const font = new Font(face);
    const table = (tables[key] ??= {});
    for (const code of face.collectUnicodes()) {
      const glyph = font.nominalGlyph(code);
      if (glyph !== undefined) table[String.fromCodePoint(code)] ??= font.glyphHAdvance(glyph) / face.upem;
    }
  }
  return tables;
}
