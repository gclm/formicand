import { sampled, surfaceImage } from "./surfaces.js";
import { registerEffects, registerPaint } from "./surface-inputs.js";
import { isUnsplashImage } from "../../../src/kit/prototype/stock.ts";
import { outlinePath, svgNode, tightBox, viewTransform } from "./geometry.js";

// The offline SVG exporter reuses the exact first frame of a sampled text fill.
export const textTextures = new WeakMap();
// Worker-decoded bitmaps are addressed only through this media-object map.
const mediaUrls = new WeakMap();
let sequence = 0;
export function attachMediaUrls(doc, blobs, original) {
  if (!blobs) return;
  const { media } = doc;
  const urls = new Map();
  for (const [key, blob] of blobs) {
    if (!(blob instanceof Blob)) continue;
    try {
      urls.set(key, URL.createObjectURL(blob));
    } catch (error) {
      console.warn("Could not create the image preview URL", error.name);
      for (const url of urls.values()) URL.revokeObjectURL(url);
      doc.media = original();
      return;
    }
  }
  if (!urls.size) return;
  mediaUrls.set(media, urls);
  return () => {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    if (mediaUrls.get(media) === urls) mediaUrls.delete(media);
  };
}
function mediaHref(media, key) {
  const url = mediaUrls.get(media)?.get(key);
  if (url) return url;
  const data = media?.[key];
  if (typeof data === "string" && (data.startsWith("data:image/") || isUnsplashImage(data))) return data;
}
const uid = () => "paint-" + ++sequence;
const angle = (a) => (a * Math.PI) / 180;
const blend = (mode) =>
  ({ light: "lighten", linearBurn: "multiply", linearDodge: "plus-lighter" })[mode] ??
  mode?.replace(/[A-Z]/g, (key) => "-" + key.toLowerCase()) ??
  "normal";
const shadows = (style, value) => {
  style.boxShadow = [style.boxShadow, value].filter(Boolean).join(", ");
};

function effects(el, spec, vector) {
  const { style } = el;
  const foreground = [],
    background = [];
  for (const effect of spec.effects) {
    if (effect.enabled === false) continue;
    const { type, offset, blur = 0, color = "#000000", spread = 0 } = effect;
    if (type === "shadow") {
      const shift = `${offset?.x ?? 0}px ${offset?.y ?? 0}px`;
      if (vector && effect.shadowType !== "inner")
        foreground.push(`drop-shadow(${shift} ${blur / 2}px ${color})`);
      else
        shadows(
          style,
          `${effect.shadowType === "inner" ? "inset " : ""}${shift} ${blur}px ${spread}px ${color}`
        );
    }
    if (type === "blur") foreground.push(`blur(${(effect.radius ?? 0) / 2}px)`);
    if (type === "background_blur") background.push(`blur(${(effect.radius ?? 0) / 2}px)`);
    if (type === "glass") {
      background.push(`blur(${blur / 2}px) saturate(${1 + (effect.refraction ?? 0) / 100})`);
      shadows(style, `inset 0 1px ${effect.depth ?? 0}px #ffffff99, inset 0 -1px 1px #00000018`);
      if (effect.tint) style.backgroundColor = effect.tint;
    }
  }
  if (foreground.length) style.filter = foreground.join(" ");
  if (background.length) style.backdropFilter = background.join(" ");
}

const solid = (color) => (color ? [{ type: "color", color }] : []);
const colorStops = (paint) => paint.colors.map((s) => s.color + " " + s.position * 100 + "%").join(",");
function cssGradient(paint) {
  const { rotation = 0, center: { x = 0.5, y = 0.5 } = {}, size: { width = 1, height = 1 } = {} } = paint;
  const at = `at ${x * 100}% ${y * 100}%`;
  const colors = colorStops(paint);
  if (paint.gradientType === "angular") return `conic-gradient(from ${-rotation}deg ${at},${colors})`;
  if (paint.gradientType === "radial")
    return `radial-gradient(ellipse ${width * 50}% ${height * 50}% ${at},${colors})`;
  return `linear-gradient(${-rotation}deg,${colors})`;
}

export function svgBrush(paint, defs, w, h, media, box, resolved) {
  if (paint.type === "color") return paint.color;
  const id = uid();
  if (paint.type === "mesh_gradient" || paint.type === "shader") {
    const image = svgNode("image", {
      href: sampled(paint) ? resolved : surfaceImage(paint, w, h),
      width: w,
      height: h,
      preserveAspectRatio: "none"
    });
    // Paths are drawn in viewBox coordinates. Keep the texture in layer pixels,
    // the same coordinates as the live canvas and the exported image.
    const patternTransform = box ? viewTransform(box, w, h, true) : undefined;
    defs.append(
      svgNode("pattern", { id, patternUnits: "userSpaceOnUse", width: w, height: h, patternTransform }, [
        image
      ])
    );
  } else if (paint.type === "image") {
    const data = mediaHref(media, paint.url);
    if (!data) {
      const pattern = svgNode("pattern", { id, width: 24, height: 24, patternUnits: "userSpaceOnUse" }, [
        svgNode("rect", { width: 24, height: 24, fill: "#EDF0F3" }),
        svgNode("path", { d: "M0 24 L24 0", stroke: "#D7DCE3", "stroke-width": 1 })
      ]);
      defs.append(pattern);
      return "url(#" + id + ")";
    }
    const fit =
      paint.mode === "contain" ? "xMidYMid meet" : paint.mode === "stretch" ? "none" : "xMidYMid slice";
    const image = svgNode("image", {
      href: data,
      width: w,
      height: h,
      preserveAspectRatio: fit,
      ...(isUnsplashImage(data) ? { referrerpolicy: "no-referrer", crossorigin: "anonymous" } : {})
    });
    if (paint.transform) {
      const [a, b, c, d, x, y] = paint.transform;
      image.setAttribute("transform", `matrix(${a} ${(b * h) / w} ${(c * w) / h} ${d} ${x * w} ${y * h})`);
    }
    defs.append(svgNode("pattern", { id, patternUnits: "userSpaceOnUse", width: w, height: h }, [image]));
  } else {
    const { rotation = 0, center: { x = 0.5, y = 0.5 } = {}, size: { width = 1, height = 1 } = {} } = paint;
    const colors = paint.colors.map((s) => svgNode("stop", { offset: s.position, "stop-color": s.color }));
    if (paint.gradientType === "radial") {
      const transform = `translate(${x * w} ${y * h}) rotate(${-rotation}) scale(${(w * width) / 2} ${(h * height) / 2})`;
      defs.append(
        svgNode(
          "radialGradient",
          { id, cx: 0, cy: 0, r: 1, gradientUnits: "userSpaceOnUse", gradientTransform: transform },
          colors
        )
      );
    } else if (paint.gradientType === "angular") {
      // SVG has no conic gradient primitive. Sample only the paint; its
      // enclosing shape, transforms, opacity and clips stay vector data.
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.min(1536, Math.ceil(w * 2)));
      canvas.height = Math.max(1, Math.min(1536, Math.ceil(h * 2)));
      const ctx = canvas.getContext("2d");
      ctx.scale(canvas.width * width, canvas.height * height);
      const gradient = ctx.createConicGradient(angle(-rotation - 90), x / width, y / height);
      for (const stop of paint.colors) gradient.addColorStop(stop.position, stop.color);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 1 / width, 1 / height);
      const image = svgNode("image", {
        href: canvas.toDataURL(),
        width: w,
        height: h,
        preserveAspectRatio: "none"
      });
      defs.append(svgNode("pattern", { id, patternUnits: "userSpaceOnUse", width: w, height: h }, [image]));
    } else {
      const dx = (Math.sin(angle(rotation)) * height) / 2,
        dy = (Math.cos(angle(rotation)) * height) / 2;
      defs.append(
        svgNode(
          "linearGradient",
          {
            id,
            x1: w * (x + dx),
            x2: w * (x - dx),
            y1: h * (y + dy),
            y2: h * (y - dy),
            gradientUnits: "userSpaceOnUse"
          },
          colors
        )
      );
    }
  }
  return "url(#" + id + ")";
}

export function drawPaints(el, spec, media, live) {
  const { type, width: w, height: h } = spec;
  const { style } = el;
  if (spec.corners) style.borderRadius = spec.corners.map((v) => v + "px").join(" ");
  if (spec.fontStyle) style.fontStyle = spec.fontStyle;
  if (spec.face === "-webkit-standard") {
    style.fontFamily = "initial";
    style.fontKerning = "auto";
    style.fontVariantLigatures = "normal";
    style.textRendering = "auto";
  } else if (spec.face) style.fontFamily = '"' + spec.face + '", ' + (style.fontFamily || "var(--ui-font)");
  if (spec.underline || spec.strikethrough)
    style.textDecorationLine = [spec.underline && "underline", spec.strikethrough && "line-through"]
      .filter(Boolean)
      .join(" ");
  if (spec.textAlignVertical)
    style.alignItems = { top: "flex-start", middle: "center", bottom: "flex-end" }[spec.textAlignVertical];
  if (spec.align === "justify") style.textAlign = "justify";
  const vector =
    ["path", "polygon"].includes(type) ||
    (type === "ellipse" && (spec.innerRadius !== undefined || spec.sweepAngle !== undefined));
  if (vector || spec.strokeAlignment === "outer" || spec.strokeAlignment === "center")
    style.overflow = "visible";
  if (spec.effects?.length) effects(el, spec, vector);
  const top = spec.paints?.findLast((paint) => paint.enabled !== false);
  const iconFill = type === "icon" && top && sampled(top) ? top : undefined;
  if (spec.effects?.length || iconFill) registerEffects(el, spec, live, blend, iconFill);
  let defs;
  if (spec.mask) {
    if (spec.mask === "ellipse") style.clipPath = "ellipse(50% 50% at 50% 50%)";
    else {
      const id = uid();
      const { geometry, viewBox, fillRule } = spec.mask;
      const path = svgNode("path", {
        d: geometry,
        transform: viewTransform(viewBox ?? tightBox(geometry), 1, 1),
        "clip-rule": fillRule
      });
      defs = svgNode("defs");
      defs.append(svgNode("clipPath", { id, clipPathUnits: "objectBoundingBox" }, [path]));
      style.clipPath = "url(#" + id + ")";
    }
  }
  const text = type === "text" || type === "icon";
  if (text && spec.paints) {
    if (top?.type === "color") style.color = top.color;
    if (iconFill)
      style.color =
        spec.paints.findLast((paint) => paint.enabled !== false && paint.type === "color")?.color ??
        style.color;
    if (type === "text" && top && top.type !== "color") {
      const label = el.querySelector("span");
      if (label) {
        const apply = (paint, resolved) => {
          const image =
            resolved ??
            (paint.type === "mesh_gradient" || paint.type === "shader"
              ? surfaceImage(paint, w, h)
              : mediaHref(media, paint.url));
          label.style.background =
            paint.type === "gradient"
              ? cssGradient(paint)
              : image
                ? 'url("' + image + '") center/cover'
                : (paint.color ?? "transparent");
          label.style.backgroundClip = "text";
          label.style.color = "transparent";
        };
        if (sampled(top)) {
          const enabled = spec.paints.filter((paint) => paint.enabled !== false);
          let previous;
          for (const paint of enabled) {
            if (sampled(paint)) {
              const base = previous;
              registerPaint(el, {
                paint,
                prepare: () => {
                  if (!base || !sampled(base)) apply(base ?? { type: "color", color: style.color });
                },
                apply: (data) => {
                  textTextures.set(el, data);
                  apply(paint, data);
                },
                clear: () => textTextures.delete(el)
              });
            }
            previous = paint;
          }
        } else apply(top);
      }
    }
  }
  const drawFill = !text && (vector || spec.paints);
  const drawStroke =
    (spec.strokePaints?.length ?? spec.stroke) &&
    (vector || spec.paints || spec.strokePaints || spec.strokeDash || spec.edges || spec.strokeAlignment);
  if (!drawFill && !drawStroke && !defs) return;
  defs ??= svgNode("defs");
  const svg = svgNode(
    "svg",
    { "aria-hidden": true, "data-paint": "", viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "none" },
    [defs]
  );
  svg.style.cssText =
    "display:block;position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none";
  if (!vector && spec.paints) style.backgroundColor = "transparent";
  const shape = { d: outlinePath(spec), "fill-rule": spec.fillRule };
  const box = spec.viewBox ?? (spec.fitPath ? tightBox(spec.path) : undefined);
  if (box) shape.transform = viewTransform(box, w, h);
  const render = (paint, stroke) => {
    if (paint.enabled === false) return;
    const defCount = defs.children.length;
    const color = svgBrush(paint, defs, w, h, media, box);
    let job;
    if (sampled(paint)) {
      const image = defs.lastElementChild.firstElementChild;
      job = {
        paint,
        defCount,
        paintCount: svg.children.length,
        apply: (data) => image.setAttribute("href", data),
        clear: () => image.removeAttribute("href")
      };
      registerPaint(el, job);
    }
    const path = svgNode("path", { ...shape, opacity: paint.opacity, fill: stroke ? "none" : color });
    path.style.mixBlendMode = blend(paint.blendMode);
    if (stroke) {
      const alignment = spec.strokeAlignment ?? (vector ? "center" : "inner");
      const width = spec.strokeWidth ?? 1;
      if (spec.edges) {
        const { top = 0, right = 0, bottom = 0, left = 0 } = spec.edges;
        const shift = alignment === "inner" ? 0.5 : alignment === "outer" ? -0.5 : 0;
        for (const [a, b, c, d, n] of [
          [0, shift * top, w, shift * top, top],
          [w - right * shift, 0, w - right * shift, h, right],
          [0, h - bottom * shift, w, h - bottom * shift, bottom],
          [shift * left, 0, shift * left, h, left]
        ]) {
          if (n)
            svg.append(
              svgNode("line", {
                x1: a,
                y1: b,
                x2: c,
                y2: d,
                stroke: color,
                "stroke-width": n,
                "stroke-dasharray": spec.strokeDash?.join(" ")
              })
            );
        }
        return;
      }
      path.setAttribute("stroke", color);
      path.setAttribute("stroke-width", width * (alignment === "center" ? 1 : 2));
      path.setAttribute("stroke-linecap", spec.strokeLinecap ?? "butt");
      path.setAttribute("stroke-linejoin", spec.strokeLinejoin ?? "miter");
      if (spec.strokeDash) path.setAttribute("stroke-dasharray", spec.strokeDash.join(" "));
      if (shape.transform) path.setAttribute("vector-effect", "non-scaling-stroke");
      if (alignment !== "center") {
        const id = uid();
        const inverse = alignment === "outer";
        const mask = svgNode("mask", {
          id,
          x: -2 * width,
          y: -2 * width,
          width: w + 4 * width,
          height: h + 4 * width,
          maskUnits: "userSpaceOnUse"
        });
        if (inverse)
          mask.append(
            svgNode("rect", {
              x: -2 * width,
              y: -2 * width,
              width: w + 4 * width,
              height: h + 4 * width,
              fill: "white"
            })
          );
        mask.append(svgNode("path", { ...shape, fill: inverse ? "black" : "white" }));
        defs.append(mask);
        svg.append(svgNode("g", { mask: "url(#" + id + ")" }, [path]));
        return;
      }
    }
    svg.append(path);
    if (live && !stroke && paint.type === "shader") {
      const canvas = document.createElement("canvas");
      if (!live.add(el, paint, w, h, canvas)) return;
      if (job) job.canvas = canvas;
      canvas.style.cssText = "display:block;width:100%;height:100%";
      const id = uid();
      defs.append(svgNode("clipPath", { id }, [svgNode("path", { ...shape, "clip-rule": spec.fillRule })]));
      const overlay = svgNode(
        "foreignObject",
        { width: w, height: h, "clip-path": "url(#" + id + ")", opacity: paint.opacity },
        [canvas]
      );
      overlay.style.mixBlendMode = blend(paint.blendMode);
      path.dataset.still = "";
      overlay.dataset.live = "";
      svg.append(overlay);
    }
  };
  if (drawFill) for (const paint of spec.paints ?? solid(spec.fill)) render(paint, false);
  if (drawStroke) for (const paint of spec.strokePaints ?? solid(spec.stroke)) render(paint, true);
  if (type === "input") el.append(svg);
  else el.prepend(svg);
}
