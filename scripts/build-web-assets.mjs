import { build, context } from "esbuild";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildMath } from "./build-math.mjs";
import { buildPrototypeIcons } from "./prototype-icons.mjs";
import { layerValidator } from "./prototype-validator.mjs";

const web = fileURLToPath(new URL("../web/", import.meta.url));
const pickerStyles = resolve(web, "../scripts/browser-handoff/extension/model-picker.css");
// The shell uses px for both text and geometry. Scale just its type tokens and
// explicit text metrics. Relative sizes already follow their parent, and the
// generated math styles own their own proportions.
function scaleTextMetrics(css) {
  return css.replace(
    /^(\s*(?:font(?:-size)?|line-height|--ui-font-size|--(?:(?:ui|panel)-)?type-[\w-]+):\s*)([^;{}]+);/gm,
    (declaration, property, value) => {
      if (value.includes("calc(")) return declaration;
      return (
        property +
        value.replace(
          /clamp\([^()]+\)|\b\d+(?:\.\d+)?px\b/g,
          (size) => `calc(${size} * var(--text-scale, 1))`
        ) +
        ";"
      );
    }
  );
}

await buildMath();
// Hashed chunk names change with their contents; drop the previous build's.
const outdir = "assets/markdown/generated/shell";
const destination = resolve(web, outdir);
await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
// esbuild embeds the parser and VM in the offline Worker. Keep their notices
// alongside it even when the desktop package omits development dependencies.
const libraries = [
  "acorn",
  "acorn-jsx",
  "quickjs-emscripten-core",
  "@jitl/quickjs-singlefile-browser-release-sync"
];
const notices = await Promise.all(
  libraries.map(
    async (name) => name + "\n\n" + (await readFile(resolve(web, "../node_modules", name, "LICENSE"), "utf8"))
  )
);
await writeFile(resolve(destination, "queen-jsx-LICENSE.txt"), notices.join("\n\n"));
// The prototype chunk also runs in desktop packages with only bundled web assets.
const prototypeNotices = await Promise.all(
  [
    "@open-pencil/scene-graph",
    "@open-pencil/std",
    "culori",
    "es-toolkit",
    "image-size",
    "nanoevents",
    "typebox",
    "valibot"
  ].map(async (name) => {
    const file = name === "typebox" ? "license" : name === "valibot" ? "LICENSE.md" : "LICENSE";
    return name + "\n\n" + (await readFile(resolve(web, "../node_modules", name, file), "utf8"));
  })
);
await writeFile(resolve(destination, "prototype-LICENSE.txt"), prototypeNotices.join("\n\n"));
// Offline previews load the renderer and bundled icons, with validated raster fills embedded as data URLs.
await writeFile(
  resolve(destination, "prototype-snapshot.html"),
  `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data: https://images.unsplash.com">
<link rel="stylesheet" href="/assets/fonts.css">
<link rel="stylesheet" href="./prototype-canvas.css">
<link rel="stylesheet" href="./prototype-snapshot.css">
</head><body><div id="artifact-drawer"><div class="prototype-world"></div></div></body></html>`
);
const options = {
  absWorkingDir: web,
  entryPoints: [
    "app.js",
    "shell.css",
    // An open window can first encounter a saved card after a rebuild has retired the old chunks.
    // Keep both lazy entry URLs stable without loading Vega or the sandbox at startup.
    { in: "assets/genui/render.js", out: "queen-genui" },
    { in: "assets/genui/jsx-sandbox.js", out: "queen-jsx-sandbox" },
    { in: "assets/genui/jsx-worker.js", out: "queen-jsx-worker" },
    { in: "assets/prototype/reader-worker.js", out: "design-reader-worker" },
    { in: "assets/prototype/snapshot.js", out: "prototype-snapshot" },
    { in: "assets/styles/work/prototype-canvas.css", out: "prototype-canvas" }
  ],
  // Existing desktop source updaters publish this generated tree on upgrade and rollback.
  outdir,
  bundle: true,
  splitting: true,
  format: "esm",
  target: "esnext",
  charset: "utf8",
  minify: true,
  // Shared chunks are all called "chunk"; the hash tells them apart.
  chunkNames: "[name]-[hash]",
  logLevel: "info",
  plugins: [
    {
      name: "shipped-assets",
      setup(builder) {
        builder.onLoad({ filter: /[/\\]prototype[/\\]check-layer\.ts$/ }, layerValidator);
        // The catalog belongs to the lazy canvas chunk, never the chat entry.
        let iconData;
        builder.onResolve({ filter: /^formicand:prototype-icons$/ }, () => {
          return { path: "catalog", namespace: "prototype-icons" };
        });
        builder.onLoad({ filter: /.*/, namespace: "prototype-icons" }, async () => {
          iconData ??= buildPrototypeIcons(destination);
          return { contents: JSON.stringify(await iconData), loader: "json" };
        });
        builder.onLoad({ filter: /\.css$/ }, async ({ path }) => {
          const file = relative(web, path);
          if ((file.startsWith("..") && path !== pickerStyles) || file.split(sep).includes("generated"))
            return;
          return { contents: scaleTextMetrics(await readFile(path, "utf8")), loader: "css" };
        });
        // Keep fonts, brand marks and the working indicator at their shipped URLs.
        builder.onResolve({ filter: /\.(woff2?|ttf|png|webp|svg)$/ }, async ({ path, resolveDir }) => {
          const asset = await realpath(resolve(resolveDir, path));
          return { path: "/" + relative(web, asset).split(sep).join("/"), external: true };
        });
      }
    }
  ]
};

const player = {
  entryPoints: [resolve(web, "assets/prototype/player.js")],
  outfile: resolve(destination, "prototype-player.js"),
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2022",
  charset: "utf8"
};
if (process.argv.includes("--watch")) {
  const playerCompiler = await context(player);
  await playerCompiler.watch();
  const compiler = await context({ ...options, sourcemap: "linked" });
  await compiler.watch();
} else {
  await Promise.all([build(options), build(player)]);
}
