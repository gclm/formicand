// The same tip marks a point on the empty canvas and on the saved layers.
export const designPointer =
  '<svg viewBox="0 0 25 25" aria-hidden="true"><path d="M7 3.5C4.8 2.6 2.6 4.8 3.5 7L8.6 19.6C9.6 22 13 21.9 13.8 19.4L14.7 16.7C15 15.7 15.7 15 16.7 14.7L19.4 13.8C21.9 13 22 9.6 19.6 8.6Z" fill="currentColor" stroke="white" stroke-width="1.85" stroke-linejoin="round"/></svg>';

// Rotate the whole color wheel each batch. Jitter each sector independently,
// leaving enough distance between neighbors even at the wrap around.
export function pointerColors(count) {
  const start = 360 * Math.random();
  return Array.from({ length: count }, (_, i) => {
    const hue = start + ((i + 0.4 * Math.random()) * 360) / count;
    return `oklch(63% 0.19 ${hue % 360})`;
  });
}
