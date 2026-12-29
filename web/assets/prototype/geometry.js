// All coordinates are local pixels. SVG receives only numeric coordinates
// and validated path commands. The same shapes are used for vector export.
const rad = Math.PI / 180;
const point = (x, y) => [x, y].map((n) => Math.round(n * 1e5) / 1e5).join(" ");

function ring({ width, height, startAngle = 0, sweepAngle = 360, innerRadius = 0 }) {
  if (!sweepAngle || innerRadius === 1) return "M0 0";
  const x = width / 2,
    y = height / 2;
  const at = (a, r) => point(x + Math.cos(a * rad) * x * r, y - Math.sin(a * rad) * y * r);
  const arc = (from, sweep, r) => {
    const segment = (a, angle) =>
      "A" +
      point(x * r, y * r) +
      " 0 " +
      (Math.abs(angle) > 180 ? 1 : 0) +
      " " +
      (angle < 0 ? 1 : 0) +
      " " +
      at(a + angle, r);
    return Math.abs(sweep) < 360
      ? segment(from, sweep)
      : segment(from, sweep / 2) + segment(from + sweep / 2, sweep / 2);
  };
  const full = Math.abs(sweepAngle) === 360;
  const outer = "M" + at(startAngle, 1) + arc(startAngle, sweepAngle, 1);
  if (!innerRadius) return outer + (full ? "" : "L" + point(x, y)) + "Z";
  return (
    outer +
    (full ? "ZM" : "L") +
    at(startAngle + sweepAngle, innerRadius) +
    arc(startAngle + sweepAngle, -sweepAngle, innerRadius) +
    "Z"
  );
}
function polygon({ width, height, polygonCount, radius = 0 }) {
  const x = width / 2,
    y = height / 2;
  const vertices = Array.from({ length: polygonCount }, (_, i) => {
    const angle = (i * 2 * Math.PI) / polygonCount;
    return [x + x * Math.sin(angle), y - y * Math.cos(angle)];
  });
  const segment = (from, to) => {
    const dx = to[0] - from[0],
      dy = to[1] - from[1];
    const t = Math.min(0.5, radius / Math.hypot(dx, dy));
    return point(from[0] + dx * t, from[1] + dy * t);
  };
  return (
    vertices
      .map(([a, b], i) => {
        const p = vertices[i],
          before = vertices[(i + polygonCount - 1) % polygonCount],
          after = vertices[(i + 1) % polygonCount];
        return (
          (i ? "L" : "M") +
          (radius ? segment(p, before) + "Q" + point(a, b) + " " + segment(p, after) : point(a, b))
        );
      })
      .join("") + "Z"
  );
}
export function outlinePath({ type, width: w, height: h, radius = 0, corners, ...spec }) {
  if (type === "ellipse") return ring({ width: w, height: h, ...spec });
  if (type === "polygon") return polygon({ width: w, height: h, radius, ...spec });
  if (type === "path") return spec.path;
  const [a, b, c, d] = (corners ?? [radius, radius, radius, radius]).map((n) => Math.min(n, w / 2, h / 2));
  return `M${a} 0H${w - b}Q${w} 0 ${w} ${b}V${h - c}Q${w} ${h} ${w - c} ${h}H${d}Q0 ${h} 0 ${h - d}V${a}Q0 0 ${a} 0Z`;
}

const ns = "http://www.w3.org/2000/svg";
export function svgNode(tag, attributes = {}, children = []) {
  const node = document.createElementNS(ns, tag);
  for (const [name, value] of Object.entries(attributes))
    if (value !== undefined) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}
const boundsCache = new Map();
export function tightBox(geometry) {
  if (boundsCache.has(geometry)) return boundsCache.get(geometry);
  const path = svgNode("path", { d: geometry });
  const canvas = svgNode("svg", { "aria-hidden": true }, [path]);
  canvas.style.cssText = "position:absolute;visibility:hidden;width:0;height:0;pointer-events:none";
  document.body.append(canvas);
  try {
    const { x, y, width, height } = path.getBBox();
    const box = [x, y, width, height];
    if (boundsCache.size >= 128) boundsCache.clear();
    boundsCache.set(geometry, box);
    return box;
  } finally {
    canvas.remove();
  }
}
export function viewTransform([x, y, width, height], w, h, inverse = false) {
  const sx = width ? w / width : 1,
    sy = height ? h / height : 1;
  const tx = width ? -x * sx : w / 2 - x,
    ty = height ? -y * sy : h / 2 - y;
  const matrix = inverse ? [1 / sx, 0, 0, 1 / sy, -tx / sx, -ty / sy] : [sx, 0, 0, sy, tx, ty];
  return "matrix(" + matrix.join(" ") + ")";
}
