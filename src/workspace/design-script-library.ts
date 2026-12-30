// Source copied into a design by ReadAsset + WriteAsset. Each recipe runs
// independently in the drawing sandbox and stays editable in the saved file.
// Bound path detail as well as layer counts for large and very dense frames.
const frame = String.raw`
const { width: w, height: h, input: p } = formicand;
const side = Math.min(w, h);
const layers = [];
function number(value, fallback, min, max) {
  const n = Number(value ?? fallback);
  return Math.max(min, Math.min(max, Number.isFinite(n) ? n : fallback));
}
function count(value, fallback, min, max) {
  return Math.round(number(value, fallback, min, max));
}
function px(x) {
  return Math.round(100 * x) / 100;
}
`;

const paths = String.raw`
function point(x, y) {
  return px(x) + " " + px(y);
}
function path(name, geometry, style) {
  if (geometry)
    layers.push({
      type: "path",
      name,
      x: 0,
      y: 0,
      width: w,
      height: h,
      viewBox: [0, 0, w, h],
      geometry,
      ...style
    });
}
`;

const spectrum = String.raw`
function blend(start, end, t) {
  const alpha = start.length === 9 || end.length === 9;
  function rgb(color) {
    if (!/^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(color))
      throw Error("Choose hexadecimal colours for both ends of the spectrum.");
    if (color.length === 4) color = color.replace(/[^#]/g, "$&$&");
    const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
    if (alpha) rgb.push(color.length === 9 ? parseInt(color.slice(7), 16) : 255);
    return rgb;
  }
  const a = rgb(start),
    b = rgb(end);
  return (
    "#" +
    a
      .map((n, i) =>
        Math.round(n + (b[i] - n) * t)
          .toString(16)
          .padStart(2, "0")
      )
      .join("")
  );
}
`;

const contours =
  frame +
  paths +
  String.raw`
const num = count(p.lines, 19, 1, 44);
const stroke = number(p.stroke, 1.25, 0.1, 24);
const relief = number(p.relief, 0.85, 0, 3);
const detail = number(p.detail, 1, 0.1, 3);
const phase = (number(p.seed, 7, -1e8, 1e8) * 2.399963) % (2 * Math.PI);
const rows = Math.round(32 + 5 * detail),
  cols = Math.round(48 + 5 * detail);
const samples = [];
let low = Infinity,
  high = -Infinity;
// A tilted field, two summits and a saddle. Changing the seed moves the ridges.
for (let j = 0; j <= rows; j++) {
  const row = [];
  for (let i = 0; i <= cols; i++) {
    const x = i / cols,
      y = j / rows;
    const u = x + 0.09 * Math.sin(5 * y + phase),
      v = y + 0.08 * Math.cos(7 * x - phase);
    const ripple =
      Math.sin(7 * u - 4 * v + phase) * Math.cos(6 * v + phase) +
      0.18 * detail * Math.sin(11 * u + 8 * v) * Math.cos(13 * v - 3 * u);
    const z =
      0.82 * y +
      relief *
        (0.18 * ripple +
          0.83 * Math.exp(-16 * ((u - 0.32) ** 2 + (v - 0.38) ** 2)) -
          0.59 * Math.exp(-20 * ((u - 0.78) ** 2 + (v - 0.58) ** 2)));
    row.push(z);
    low = Math.min(low, z);
    high = Math.max(high, z);
  }
  samples.push(row);
}
// March across cells. Visit just the levels between a cell's extrema.
const lines = Array(num).fill("");
const step = (high - low) / (num + 1);
for (let j = 0; j < rows; j++)
  for (let i = 0; i < cols; i++) {
    const a = samples[j][i],
      b = samples[j][i + 1],
      c = samples[j + 1][i + 1],
      d = samples[j + 1][i];
    const first = Math.max(1, Math.ceil((Math.min(a, b, c, d) - low) / step));
    const last = Math.min(num, Math.floor((Math.max(a, b, c, d) - low) / step));
    for (let k = first; k <= last; k++) {
      const z = low + step * k;
      const cuts = [];
      if (a < z !== b < z) cuts.push(point(((i + (z - a) / (b - a)) * w) / cols, (j * h) / rows));
      if (b < z !== c < z) cuts.push(point(((i + 1) * w) / cols, ((j + (z - b) / (c - b)) * h) / rows));
      if (d < z !== c < z) cuts.push(point(((i + (z - d) / (c - d)) * w) / cols, ((j + 1) * h) / rows));
      if (a < z !== d < z) cuts.push(point((i * w) / cols, ((j + (z - a) / (d - a)) * h) / rows));
      if (cuts.length === 4 && a < z !== (a + b + c + d) / 4 < z) cuts.push(cuts.shift());
      for (let n = 0; n < cuts.length; n += 2) lines[k - 1] += "M" + cuts[n] + "L" + cuts[n + 1];
    }
  }
lines.forEach((g, i) =>
  path("Contour " + (i + 1), g, {
    stroke: p.color ?? "#276454",
    strokeWidth: stroke,
    strokeLinecap: "round"
  })
);
return layers;
`;

const dots =
  frame +
  paths +
  String.raw`
const spacing = number(p.spacing, 14, 1, Math.max(w, h));
const fx = number(p.focusX, 0.43, 0, w),
  fy = number(p.focusY, 0.4, 0, h);
const focusX = fx <= 1 ? fx * w : fx,
  focusY = fy <= 1 ? fy * h : fy;
const falloff = number(p.falloff, 3.6, 0, 50);
const jitter = number(p.jitter, 0, 0, 1);
// Preserve a circular focus on rectangular frames. Batch one path per row.
const pitch = Math.max(spacing, Math.sqrt((w * h) / 1800), w / 160, h / 160);
const size = number(p.maxSize, 0.75 * pitch, 0.01, pitch);
const cols = Math.max(1, Math.floor(w / pitch)),
  rows = Math.max(1, Math.floor(h / pitch));
for (let j = 0; j < rows; j++) {
  let geometry = "";
  for (let i = 0; i < cols; i++) {
    const x = w / 2 + (i - (cols - 1) / 2 + jitter * (Math.random() - 0.5)) * pitch;
    const y = h / 2 + (j - (rows - 1) / 2 + jitter * (Math.random() - 0.5)) * pitch;
    const d = ((x - focusX) ** 2 + (y - focusY) ** 2) / (side * side);
    const r = px(Math.min(x, w - x, y, h - y, (size * (0.08 + 0.92 * Math.exp(-falloff * d))) / 2));
    if (r <= 0) continue;
    const arc = "A" + r + " " + r + " 0 1 0 ";
    geometry += "M" + point(x - r, y) + arc + point(x + r, y) + arc + point(x - r, y) + "Z";
  }
  path("Dot row " + (j + 1), geometry, { fill: p.color ?? "#3656BD" });
}
return layers;
`;

const flow =
  frame +
  paths +
  String.raw`
const colors = [p.color1 ?? "#AEE8E4", p.color2 ?? "#FFD27C", p.color3 ?? "#6AABC4", p.color4 ?? "#F68875"];
const particles = count(p.particles, 126, 1, 400);
const steps = count(p.steps, 28, 1, Math.min(120, Math.floor(7200 / particles)));
const lineWidth = number(p.lineWidth, 1.2, 0.05, 40);
const scale = number(p.noiseScale, 0.011, 0.0001, 100);
const frequency = scale > 0.1 ? scale / side : scale;
const stride = side / 75;
if (p.bgColor !== "transparent" && p.bgColor !== false && p.bgColor !== "")
  layers.push({ name: "Field", type: "rectangle", width: w, height: h, fill: p.bgColor ?? "#102534" });
// Follow a continuous vector field in short steps. Split long layers to keep
// the path data editable even on a very large canvas.
for (let i = 0; i < particles; i += 16) {
  const trails = ["", "", "", ""];
  for (let k = i; k < Math.min(i + 16, particles); k++) {
    let x = Math.random() * w,
      y = Math.random() * h;
    let trail = "M" + point(x, y);
    for (let n = 0; n < steps; n++) {
      const u = x * frequency,
        v = y * frequency;
      const angle = 2.4 * Math.sin(u - 0.7 * v) + 1.8 * Math.cos(v + 0.66 * u) + 0.35 * Math.cos(1.8 * u + v);
      x += Math.cos(angle) * stride;
      y += Math.sin(angle) * stride;
      if (x < 0 || x > w || y < 0 || y > h) break;
      trail += "L" + point(x, y);
    }
    if (trail.includes("L")) trails[k % 4] += trail;
  }
  trails.forEach((g, c) =>
    path("Stream " + (i / 16 + 1) + "." + (c + 1), g, {
      stroke: colors[c],
      strokeWidth: lineWidth,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      opacity: 0.82
    })
  );
}
return layers;
`;

const circleText =
  frame +
  String.raw`
const text = Array.from(String(p.text ?? "FORM AND SOUND • ").replace(/[\r\n\t]/g, " "));
if (!text.join("").trim() || text.length > 240) throw Error("Supply 1 to 240 characters for a text ring.");
const size = number(p.fontSize, Math.round(side * 0.078), 4, Math.min(500, Math.max(4, side / 4)));
const circles = count(p.circles, 2, 1, 10),
  gap = number(p.ringGap, size * 0.45, 0, side);
const pitch = size + gap;
const family = p.fontFamily ?? "Space Grotesk";
const fill = p.color ?? "#2B4641";
function advance(ch) {
  if (ch.codePointAt(0) > 255) return 1.18;
  if (/[iJlr .,'!]/.test(ch)) return 0.44;
  if (/[WwMm%]/.test(ch)) return 1;
  return 0.76;
}
// Allocate tangent space by glyph width and distribute spare space evenly.
const advances = text.map(advance);
const unit = advances.reduce((a, b) => a + b, 0);
for (let ring = 0; ring < circles; ring++) {
  const radius = side / 2 - size - ring * pitch;
  if (radius < size * 0.7) break;
  const circumference = 2 * Math.PI * radius;
  const repeats = Math.min(
    Math.floor((320 - layers.length) / text.length),
    Math.max(1, Math.floor(circumference / (unit * size)))
  );
  const length = text.length * repeats;
  if (!length) break;
  const fontSize = px(Math.min(size, circumference / (unit * repeats)));
  if (fontSize < 4) break;
  const tracking = (circumference - fontSize * unit * repeats) / length;
  let distance = 0;
  for (let i = 0; i < length; i++) {
    const index = i % text.length,
      content = text[index];
    const step = fontSize * advances[index] + tracking;
    const angle = (distance + step / 2) / radius;
    distance += step;
    if (!content.trim()) continue;
    layers.push({
      type: "text",
      name: "Ring " + (ring + 1) + " glyph " + (i + 1),
      content,
      fontFamily: family,
      fontSize,
      fontWeight: 600,
      lineHeight: 1.2,
      fill,
      x: px(w / 2 + radius * Math.sin(angle) - fontSize),
      y: px(h / 2 - radius * Math.cos(angle) - fontSize * 0.6),
      width: 2 * fontSize,
      textGrowth: "fixed-width",
      textAlign: "center",
      rotation: px((angle * 180) / Math.PI)
    });
  }
}
if (!layers.length) throw Error("Use less text or a larger frame.");
return layers;
`;

const visualizer =
  frame +
  paths +
  spectrum +
  String.raw`
const bars = count(p.bars, 84, 3, 200);
function measure(value, fallback, max) {
  const px = value > 0 && value < 1 ? value * side : value;
  return number(px, fallback, 0, max);
}
const radius = measure(p.radius, side * 0.256, side * 0.47);
const length = measure(p.maxHeight, side * 0.19, side * 0.49 - radius);
const thickness = Math.max(
  0.4,
  Math.min(32, ((Math.PI * 2 * radius) / bars) * 0.62, side - 2 * (radius + length))
);
const glow = number(p.glow, 0, 0, 1);
const low = p.colorStart ?? "#185E88",
  high = p.colorEnd ?? "#E05270";
for (let i = 0; i < bars; i++) {
  const a = (i * 2 * Math.PI) / bars;
  const level =
    0.16 + 0.65 * Math.abs(Math.sin(3 * a + 0.5) * Math.cos(a + 0.35 * Math.sin(8 * a))) + 0.19 * Math.random();
  const end = radius + length * level;
  const at = (r) => point(w / 2 + r * Math.sin(a), h / 2 - r * Math.cos(a));
  const stroke = blend(low, high, (1 - Math.cos(a)) / 2);
  path("Frequency " + (i + 1), "M" + at(radius) + "L" + at(end), {
    stroke,
    strokeWidth: thickness,
    strokeLinecap: "round",
    ...(glow
      ? {
          effect: {
            type: "shadow",
            blur: px(thickness * glow * 2.25),
            color: stroke.slice(0, 7) + "A0",
            offset: { x: 0, y: 0 }
          }
        }
      : {})
  });
}
return layers;
`;

const digitalSpectrum =
  frame +
  paths +
  spectrum +
  String.raw`
const bands = count(p.bands, 24, 1, 96);
const intensity = number(p.intensity, 0.92, 0, 4);
const hold = p.peakHold ?? true;
const rows = count(h / 9, 24, 8, 44);
const dx = w / bands,
  dy = h / rows;
const stages = Array(rows).fill("");
let peaks = "";
function cell(i, j) {
  const x = dx * (i + 0.1),
    y = h - (j + 0.9) * dy;
  return "M" + point(x, y) + "h" + px(dx * 0.8) + "v" + px(dy * 0.68) + "h-" + px(dx * 0.8) + "Z";
}
layers.push({ type: "rectangle", name: "Display", width: w, height: h, fill: "#111F23" });
for (let i = 0; i < bands; i++) {
  const t = (i + 0.5) / bands;
  const level = intensity * (0.08 + 0.48 * (1 - t) + 0.21 * Math.sin(t * 13) ** 2 + 0.24 * Math.random());
  const n = Math.min(rows, Math.round(rows * level));
  for (let j = 0; j < n; j++) stages[j] += cell(i, j);
  if (hold && level > 0) peaks += cell(i, Math.min(rows - 1, n + Math.round(1 + 2 * Math.random())));
}
stages.forEach((g, j) => {
  const t = j / (rows - 1);
  const fill =
    t < 0.72 ? blend("#228B88", "#A7F99A", t / 0.72) : blend("#FFE872", "#FA6341", (t - 0.72) / 0.28);
  path("Level " + (j + 1), g, { fill });
});
path("Peak hold", peaks, { fill: "#F9EBCD" });
return layers;
`;

const data = String.raw`
function list(value) {
  if (typeof value === "string")
    value = value.trim().startsWith("[") ? JSON.parse(value) : value.split(",").map((x) => x.trim());
  if (!Array.isArray(value)) throw Error("Supply an array or a comma-separated list.");
  return value;
}
function numeric(v) {
  if (
    (typeof v !== "number" && typeof v !== "string") ||
    String(v).trim() === "" ||
    !Number.isFinite(Number(v))
  )
    throw Error("Supply finite values for each data point.");
  return Number(v);
}
`;

const chart =
  frame +
  paths +
  data +
  String.raw`
const sample = p.series1 == null && p.series2 == null;
const values = (v) => (v == null || v === "" ? [] : list(v).map(numeric));
const first = values(sample ? [12, 22, 18, 30, 25, 41, 38, 52] : p.series1);
const second = values(sample ? [7, 10, 16, 14, 22, 19, 31, 27] : p.series2);
const n = Math.max(first.length, second.length);
if (!n || n > 512 || (first.length && second.length && first.length !== second.length))
  throw Error("Give one or two series of the same length with 1 to 512 numbers.");
const labels = p.xLabels == null || p.xLabels === "" ? [] : list(p.xLabels).map(String);
if (labels.length && labels.length !== n) throw Error("Give each sample one x label.");
const series = [
  { values: first, color: p.color1 ?? "#2863D7", label: p.label1 ?? "Series 1" },
  { values: second, color: p.color2 ?? "#D16431", label: p.label2 ?? "Series 2" }
].filter((s) => s.values.length);
const size = number(Math.round(side * 0.047), 13, 9, 15);
const legend = w >= 130 && h >= 86;
const axis = labels.length && legend;
const top = legend ? 2.6 * size : 0.06 * h;
const bottom = h - (axis ? 2 * size : 0.07 * h);
const margin = Math.min(0.15 * w, Math.max(6, axis ? size * 2 : 6));
const lo = Math.min(0, ...first, ...second);
const hi = Math.max(0, ...first, ...second);
const showScale = w >= 240 && h >= 140;
const left = showScale ? 4 * size : margin;
const x = (i) => (n === 1 ? (left + w - margin) / 2 : left + (i * (w - left - margin)) / (n - 1));
const y = (v) => bottom - ((bottom - top) * (v - lo)) / (hi - lo || 1);
function label(name, content, cx, cy, width) {
  layers.push({
    type: "text",
    name,
    content: String(content),
    x: px(cx - width / 2),
    y: px(cy - size * 0.6),
    width: px(width),
    textAlign: "center",
    textGrowth: "fixed-width",
    fontSize: size,
    fontFamily: "Inter",
    lineHeight: 1.2,
    fontWeight: 500,
    fill: "#394B61"
  });
}
const intervals = hi === lo ? 0 : 4;
for (let i = 0; i <= intervals; i++) {
  const yy = top + ((bottom - top) * i) / 4;
  if (Math.abs(yy - y(0)) < 1) continue;
  path("Grid " + i, "M" + point(left, yy) + "L" + point(w - margin, yy), {
    stroke: "#91A4B242",
    strokeWidth: 1
  });
}
if (showScale) {
  for (let i = 0; i <= intervals; i += 2) {
    const v = hi - ((hi - lo) * i) / 4;
    const text = String(Number(v.toPrecision(4)));
    label("Scale " + i, text, (left - 6) / 2, y(v), left - 6);
  }
}
path("Zero", "M" + point(left, y(0)) + "L" + point(w - margin, y(0)), { stroke: "#899AAD", strokeWidth: 1 });
if (axis) {
  const space = Math.max(36, Math.max(...labels.map((s) => s.length)) * size * 0.74);
  const skip = Math.max(1, Math.ceil(((n - 1) * space) / (w - left - margin)));
  for (let i = 0; i < n; i += skip) {
    const width = Math.min(w, space);
    label(
      "Sample " + (i + 1),
      labels[i],
      Math.max(width / 2, Math.min(w - width / 2, x(i))),
      h - size * 0.8,
      width
    );
  }
}
const foreground = [];
for (const [index, s] of series.entries()) {
  const { values, color } = s;
  const name = String(s.label).slice(0, 70) || "Series " + (index + 1);
  const start = point(x(0), y(0)),
    end = point(x(n - 1), y(0));
  const line = values.map((v, i) => (i ? "L" : "M") + point(x(i), y(v))).join("");
  if (n > 1) path(name + " area", line + "L" + end + "L" + start + "Z", { fill: color, opacity: 0.13 });
  foreground.push(() => {
    if (n > 1)
      path(name + " line", line, {
        stroke: color,
        strokeWidth: 2.5,
        strokeLinejoin: "round",
        strokeLinecap: "round"
      });
    layers.push({
      type: "ellipse",
      name: name + " last",
      x: px(x(n - 1) - 3),
      y: px(y(values[n - 1]) - 3),
      width: 6,
      height: 6,
      fill: color
    });
  });
  if (legend) {
    const cell = w / series.length;
    const mid = cell * (index + 0.5);
    const textWidth = Math.min(cell - 24, Math.max(36, size * name.length * 0.75));
    const mark = mid - textWidth / 2 - 8;
    layers.push({
      type: "ellipse",
      name: name + " key",
      x: px(mark - 4),
      y: size - 4,
      width: 8,
      height: 8,
      fill: color
    });
    label(name + " legend", name, mid + 4, size, textWidth);
  }
}
for (const draw of foreground) draw();
return layers;
`;

const candlestick =
  frame +
  paths +
  data +
  String.raw`
function sample(count) {
  let previous = 106;
  return Array.from({ length: count }, (_, i) => {
    const open = previous;
    previous += Math.sin(i * 0.49) * 1.6 + 0.46 + 5 * (Math.random() - 0.5);
    return [
      open,
      Math.max(open, previous) + Math.random() * 2,
      Math.min(open, previous) - Math.random() * 2,
      previous,
      0.12 + Math.random()
    ];
  });
}
let input = p.candles ?? 30;
if (typeof input === "string") {
  const text = input.trim();
  if (/^[0-9]+$/.test(text)) input = Number(text);
  else if (text.startsWith("[")) input = JSON.parse(text);
  else
    input = text
      .split(/[;\n]+/)
      .filter((s) => s.trim())
      .map((s) => s.trim().split(/[,\s]+/));
}
if (typeof input === "number") input = sample(count(input, 30, 1, 160));
if (!Array.isArray(input) || !input.length || input.length > 160)
  throw Error("Supply 1 to 160 candles as open, high, low, close and optional volume.");
const candles = input.map((c, i) => {
  const row = Array.isArray(c)
    ? c
    : [c.open ?? c.o, c.high ?? c.h, c.low ?? c.l, c.close ?? c.c, c.volume ?? c.v];
  const [open, high, low, close] = row.slice(0, 4).map(numeric);
  const volume = numeric(row[4] ?? 0);
  if (row.length < 4 || low > Math.min(open, close) || high < Math.max(open, close) || volume < 0)
    throw Error("Check the high, low and volume for candle " + (i + 1) + ".");
  return { open, high, low, close, volume };
});
const lo = Math.min(...candles.map((c) => c.low)),
  hi = Math.max(...candles.map((c) => c.high));
const peak = Math.max(...candles.map((c) => c.volume));
const showVolume = (p.showVolume ?? true) && peak > 0;
const active = Number(p.activeCandle ?? -1);
const dx = w / candles.length;
const body = dx * 0.64;
const bottom = h * (showVolume ? 0.72 : 0.96);
const y = (v) => (hi === lo ? bottom / 2 : bottom - ((bottom - h * 0.04) * (v - lo)) / (hi - lo));
const line = Math.min(1.8, 0.23 * dx);
if (Number.isInteger(active) && active >= 0 && active < candles.length)
  layers.push({
    type: "rectangle",
    name: "Selected interval",
    x: active * dx,
    y: 0,
    width: dx,
    height: h,
    fill: "#779BC228"
  });
if (showVolume)
  path("Volume boundary", "M0 " + px(h * 0.77) + "H" + w, { stroke: "#8497A65C", strokeWidth: 1 });
for (const [i, c] of candles.entries()) {
  const mid = (i + 0.5) * dx;
  const color = c.close >= c.open ? (p.bullColor ?? "#168571") : (p.bearColor ?? "#DA5146");
  const name = "Candle " + (i + 1);
  const rect = (kind, width, top, height, opacity = 1) =>
    layers.push({
      type: "rectangle",
      name: name + " " + kind,
      x: mid - width / 2,
      y: top,
      width,
      height: Math.max(0.3, height),
      fill: color,
      opacity
    });
  rect("wick", line, y(c.high), y(c.low) - y(c.high));
  const height = Math.max(1, Math.abs(y(c.open) - y(c.close)));
  rect("body", body, (y(c.open) + y(c.close) - height) / 2, height);
  if (showVolume && c.volume > 0) {
    const volume = Math.max(0.3, (h * 0.19 * c.volume) / peak);
    rect("volume", body, h - volume, volume, i === active ? 1 : 0.46);
  }
  if (i === active)
    path("Selected close", "M0 " + px(y(c.close)) + "H" + w, {
      stroke: color,
      strokeWidth: 1,
      strokeDash: [4, 4],
      opacity: 0.8
    });
}
return layers;
`;

export const scriptLibrary: Record<string, string> = {
  "scripts/contours.js": contours,
  "scripts/dot-field.js": dots,
  "scripts/flow-field.js": flow,
  "scripts/circle-text.js": circleText,
  "scripts/circular-visualizer.js": visualizer,
  "scripts/digital-spectrum.js": digitalSpectrum,
  "scripts/chart.js": chart,
  "scripts/candlestick.js": candlestick
};
