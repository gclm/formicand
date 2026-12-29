# Draw from the actual data

## Choose the comparison

Use a common baseline for magnitudes, a line for an ordered trend and a divided length or ring for parts of a meaningful whole. A lone value with no useful comparison can stand on its own. Identify the measure, units, source, time range, denominator and treatment of missing data. Show the point of interest in the language of the audience.

## Convert values to geometry

For a plot with width W and height H, reserve insets for strokes and labels. Within the usable plot, a value v sits at `H * (max - v) / (max - min)` from the top. For a flat series, give it a line through the middle with its actual value. Measure x by elapsed time for irregular samples. Avoid connecting across a missing interval unless an interpolation is explicitly intended. Start magnitude bars at zero and extend negative values below it.

Keep a column's label with its mark. For a timeline of 60 minutes of work followed by 30 minutes of rest, the first segment occupies two thirds of the duration. Compute shared endpoints to avoid rounding gaps.

```js
const durations = [60, 30];
const total = durations.reduce((a, b) => a + b, 0);
const timeline = Insert(page, { name: "Session", width: 360, layout: "vertical", gap: 8 });
Insert(timeline, { type: "text", content: "Work 60 min     Rest 30 min", fontSize: 16 });
const strip = Insert(timeline, { name: "Minutes", width: 360, height: 24, gap: 0 });
let elapsed = 0;
for (const [i, minutes] of durations.entries()) {
  const start = Math.round((elapsed * 360) / total);
  elapsed += minutes;
  Insert(strip, {
    type: "rectangle",
    name: i ? "Rest" : "Work",
    width: Math.round((elapsed * 360) / total) - start,
    height: 24,
    fill: i ? "#FDB552" : "#1C544B"
  });
}
```

## Verify the story

For a clockwise arc use `sweepAngle:-360*part/total` and check the sign, start position and remaining track. See `design_help({topic:"ellipse,gauge,ruler,radar"})`. Compare endpoints, totals, gaps, threshold lines, unit conversions and selected labels to the source. Check the smallest label and distinguish series by text or shape as well as colour.
