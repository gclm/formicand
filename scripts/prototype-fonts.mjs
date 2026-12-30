import { readFile } from "node:fs/promises";
import { convert } from "fontverter";
import { Blob, Buffer as ShapingBuffer, Face, Feature, Font, shape } from "harfbuzzjs";

// The renderer uses these static faces with ligatures disabled. Extract
// advances and verified kerning pairs at build time. Remote agents need neither a GUI nor a
// font installation. Keep the two weights' identical Han metrics only once.
export async function prototypeAdvances() {
  const tables = {};
  for (const [key, family] of [
    ["Chakra Petch400", "DesignChakraPetch-Regular"],
    ["Chakra Petch600", "DesignChakraPetch-SemiBold"],
    ["IBM Plex Mono400", "DesignIBMPlexMono-Regular"],
    ["IBM Plex Mono600", "DesignIBMPlexMono-SemiBold"],
    ["Inter400", "DesignInter-Regular"],
    ["Inter600", "DesignInter-SemiBold"],
    ["Space Grotesk400", "DesignSpaceGrotesk-Regular"],
    ["Space Grotesk600", "DesignSpaceGrotesk-SemiBold"],
    ["sans400", "Sans-Regular"],
    ["sans600", "Sans-SemiBold"],
    ["text400", "Text-Regular"],
    ["text600", "Text-SemiBold"],
    ["mono400", "Mono-Regular"],
    ["mono600", "Mono-SemiBold"],
    ["full", "HanSC-Regular"],
    ["full", "HanTC-Regular"],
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
    if (!/^(?:Inter|IBM Plex Mono|Space Grotesk|Chakra Petch)/.test(key)) continue;
    const pairs = {};
    const characters = Object.keys(table).filter((char) => !/[\p{Cc}\p{Cf}]/u.test(char));
    const buffer = new ShapingBuffer();
    const features = ["liga", "clig", "dlig", "hlig", "calt", "rlig"].map((tag) => new Feature(tag, 0));
    const unkernedFeatures = [...features, new Feature("kern", 0)];
    const measurePair = (left, right, features) => {
      buffer.addText(left + right);
      buffer.guessSegmentProperties();
      shape(font, buffer, features);
      const glyphs = buffer.getGlyphInfos().map((glyph) => glyph.codepoint);
      const advance = buffer.getGlyphPositions().reduce((sum, position) => sum + position.xAdvance, 0);
      buffer.clearContents();
      return { glyphs, advance };
    };
    for (const left of characters)
      for (const right of characters) {
        const kerned = measurePair(left, right, features);
        const unkerned = measurePair(left, right, unkernedFeatures);
        if (kerned.glyphs.join() !== unkerned.glyphs.join()) continue;
        const adjustment = (kerned.advance - unkerned.advance) / face.upem;
        if (adjustment) pairs[left + right] = adjustment;
      }
    if (Object.keys(pairs).length) tables[`${key}Kerning`] = pairs;
  }
  return tables;
}
