import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Page } from "playwright-core";
import type { buildScene } from "../kit/prototype/scene.js";
import { publishTaskArtifact } from "./artifact-store.js";
import type { ExportPlan } from "./design-export-plan.js";
import { PrototypeBrowser } from "./prototype-browser.js";
import { envelope, mount, snapshotModule, type Preview } from "./prototype-snapshot.js";
import type { Task } from "./prototype.js";

type Scene = ReturnType<typeof buildScene>;
const assets = new URL("../../../web/assets/", import.meta.url);
const shell = "markdown/generated/shell/";
const read = (file: string) => readFile(new URL(file, assets), "utf8");

async function serialize(page: Page, kind: string, plan?: unknown) {
  return page.evaluate(
    async ({ kind, plan, url }): Promise<string> => {
      const renderer = await import(url);
      return renderer.serialize(kind, plan);
    },
    { kind, plan, url: snapshotModule }
  );
}

// Use exactly the font subsets requested by this render, including CJK
// ranges, and remove unused URLs. The export has no network dependency.
async function fonts(page: Page, scene: Scene) {
  const used = new Set(
    await page.evaluate(() =>
      performance.getEntriesByType("resource").map((item) => item.name.split("/").pop())
    )
  );
  let css = await read("fonts.css");
  for (const [rule, file] of css.matchAll(
    /@font-face\s*\{[^}]*?\.\/fonts\/(Formicand[A-Za-z]+-[A-Za-z]+\.woff2)[^}]*\}/g
  )) {
    if (!used.has(file)) {
      css = css.replace(rule, "");
      continue;
    }
    const data = await readFile(new URL("fonts/" + file, assets));
    css = css.replace("./fonts/" + file, "data:font/woff2;base64," + data.toString("base64"));
  }
  for (const { face, weight, data } of scene.doc.fonts ?? [])
    css += '\n@font-face{font-family:"' + face + '";font-weight:' + weight + ';src:url("' + data + '")}';
  const notices = await Promise.all(
    [
      "Inter",
      "NotoSansCJK",
      "Iosevka",
      ...new Set(
        Array.from(used).flatMap((file) => {
          const match = /^Formicand(Design[A-Za-z]+)-/.exec(file ?? "");
          return match ? [match[1]] : [];
        })
      )
    ].map((name) => read("fonts/" + name + "-OFL.txt"))
  );
  return "/*\n" + notices.join("\n").replaceAll("*/", "* /") + "\n*/\n" + css;
}
function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
const pageStyle = `
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:#edf0ef;font:14px var(--ui-font)}
nav{display:flex;align-items:center;justify-content:center;gap:6px;flex-wrap:wrap;padding:10px;position:sticky;top:0;background:#fff;z-index:1}
nav button{font:inherit;cursor:pointer;background:transparent;border:none;border-radius:8px;padding:7px 12px}
nav button[aria-current=true]{background:#182925;color:#fff}
[data-view]{background:transparent;isolation:isolate}
`;
async function html(page: Page, scene: Scene, plan: ExportPlan) {
  const [body, faces, css, player] = await Promise.all([
    serialize(page, "html", plan),
    fonts(page, scene),
    read(shell + "prototype-canvas.css"),
    read(shell + "prototype-player.js")
  ]);
  const styles = "<style>" + faces + "\n" + css + "\n" + pageStyle + "</style>";
  const script = player.replace(/<\/script/gi, "<\\/script");
  const hash = createHash("sha256").update(script).digest("base64");
  const content = body + "\n<script>" + script + "</script>";
  if (plan.options.includeHtmlScaffold === false) return Buffer.from(styles + "\n" + content);
  return Buffer.from(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:${body.includes("https://images.unsplash.com/") ? " https://images.unsplash.com" : ""}; font-src data:; script-src 'sha256-${hash}'; form-action 'none'; base-uri 'none'">
<title>${escape(scene.doc.title)}</title>${styles}</head>
<body>${content}</body></html>`);
}
async function webp(page: Page, png: Buffer, quality: number) {
  const data = await page.evaluate(
    async ({ image, quality }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + image;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext("2d")!.drawImage(img, 0, 0);
      return canvas.toDataURL("image/webp", quality / 100);
    },
    { image: png.toString("base64"), quality }
  );
  if (!data.startsWith("data:image/webp;base64,")) throw new Error("WebP encoder unavailable.");
  return Buffer.from(data.split(",")[1], "base64");
}

async function render(page: Page, scene: Scene, plan: ExportPlan, output: Preview) {
  const { format, views, options } = plan;
  const boardIds = new Set(views.map((view) => view.boardId));
  const boards = scene.doc.boards.filter((b) => boardIds.has(b.id));
  await mount(page, scene, boards, envelope(views.map((view) => view.box)), output.stockPreviews);
  if (format === "pdf") {
    await serialize(page, "pdf", views);
    return [
      await page.pdf({
        printBackground: true,
        preferCSSPageSize: true,
        margin: { top: 0, bottom: 0, right: 0, left: 0 }
      })
    ];
  }
  if (format === "svg" || format.startsWith("html")) {
    await serialize(page, "inline");
    if (format !== "svg") return [await html(page, scene, plan)];
    const fontCSS = await fonts(page, scene);
    const entries = [];
    for (const view of views) {
      const svg = await serialize(page, "svg", view);
      const index = svg.indexOf(">") + 1;
      entries.push(
        Buffer.from(svg.slice(0, index) + "<style>" + escape(fontCSS) + "</style>" + svg.slice(index))
      );
    }
    return entries;
  }
  const images = [];
  for (const view of views) {
    await page.setViewportSize({ width: view.width, height: view.height });
    await serialize(page, "raster", view);
    const quality = options.quality ?? 92;
    if (format === "jpeg") {
      images.push(await page.screenshot({ type: "jpeg", quality, animations: "disabled" }));
    } else {
      const png = await page.screenshot({ type: "png", omitBackground: true, animations: "disabled" });
      images.push(format === "webp" ? await webp(page, png, quality) : png);
    }
  }
  return images;
}

async function publish(task: Task, name: string, content: Buffer) {
  for (let n = 1; n < 1000; n++) {
    const ext = extname(name);
    const relativePath = n === 1 ? name : name.slice(0, -ext.length) + "-" + n + ext;
    try {
      const result = await publishTaskArtifact({
        ...task,
        producerAgentId: "main",
        relativePath,
        content,
        createOnly: true
      });
      return {
        artifactPath: relativePath,
        artifactId: result.artifactId,
        sha256: result.sha256,
        bytes: result.size
      };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
  throw new Error("Choose another export folder.");
}

export async function exportDesign(task: Task, scene: Scene, plans: ExportPlan[], options: Preview) {
  const output: Awaited<ReturnType<typeof publish>>[] = [];
  const browser = options.browser ?? new PrototypeBrowser(task.workspaceRoot);
  try {
    const pending: { name: string; content: Buffer }[] = [];
    let bytes = 0;
    for (const plan of plans) {
      const files = await browser.capture({ width: 1024, height: 768 }, options.signal, (page) =>
        render(page, scene, plan, options)
      );
      for (const [i, content] of files.entries()) {
        bytes += content.length;
        if (bytes > 128 * 1024 * 1024) throw new Error("Split exports over 128 MiB into separate calls.");
        pending.push({ name: plan.names[i], content });
      }
    }
    for (const file of pending) {
      options.signal?.throwIfAborted();
      const receipt = await publish(task, file.name, file.content);
      output.push(receipt);
      options.onPublished?.(receipt);
    }
    return { exports: output };
  } catch (error) {
    options.signal?.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    return {
      exports: output,
      exportError: message.includes(task.workspaceRoot)
        ? "Could not write export. Check the task-relative destination."
        : message.slice(0, 280)
    };
  } finally {
    if (!options.browser) await browser.close();
  }
}
