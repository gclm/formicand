// Resolve only bundled icon sprites that were already used by the trusted
// renderer. No URL from authored data is followed by the export process.
export async function inlineGlyphs(scope) {
  const files = new Map();
  for (const use of scope.querySelectorAll("svg use")) {
    const url = new URL(use.getAttribute("href"), document.baseURI);
    if (
      url.origin !== location.origin ||
      !url.pathname.includes("/prototype-icons/") ||
      !/^#g\d+$/.test(url.hash)
    )
      throw Error("Missing offline icon.");
    if (!files.has(url.pathname)) {
      const data = await (await fetch(url.pathname)).text();
      files.set(url.pathname, new DOMParser().parseFromString(data, "image/svg+xml"));
    }
    const symbol = files.get(url.pathname).getElementById(url.hash.slice(1));
    const svg = use.ownerSVGElement;
    svg.setAttribute("viewBox", symbol.getAttribute("viewBox"));
    use.replaceWith(...[...symbol.children].map((el) => document.importNode(el, true)));
  }
}

// An SVG image does not share the document's FontFaceSet. Use only local
// font files referenced by our two trusted stylesheets. Cache the decoded
// data URLs, not the (potentially many) text and asset combinations.
let bundled;
const files = new Map();
function fontRules() {
  const rules = [];
  for (const sheet of document.styleSheets) {
    if (!sheet.href) continue;
    const url = new URL(sheet.href);
    if (
      url.origin !== location.origin ||
      !["/assets/fonts.css", "/assets/markdown/generated/shell/shell.css"].includes(url.pathname)
    )
      continue;
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const match = /\/fonts\/(Formicand[A-Za-z]+-(?:Regular|SemiBold)\.woff2)/.exec(
        rule.style.getPropertyValue("src")
      );
      if (!match) continue;
      const family = rule.style.fontFamily.replaceAll('"', "");
      rules.push({ family, weight: rule.style.fontWeight, file: match[1], rule });
    }
  }
  return rules;
}

async function fontData(file) {
  const response = await fetch("/assets/fonts/" + file);
  if (!response.ok) throw new Error("Missing local font " + file);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(blob);
  });
}

export async function inlineFonts(used, charge) {
  const css = [];
  if (!used.size) return css;
  bundled ??= fontRules();
  for (const { family, weight, file, rule } of bundled) {
    if (!used.has(family + " " + weight)) continue;
    if (!files.has(file))
      files.set(
        file,
        fontData(file).catch((error) => {
          files.delete(file);
          throw error;
        })
      );
    const data = await files.get(file);
    charge(data.length);
    css.push(rule.cssText.replace(/url\([^)]+\)/, 'url("' + data + '")'));
  }
  return css;
}
