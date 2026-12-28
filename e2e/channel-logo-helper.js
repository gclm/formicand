import { expect } from "./renderer-test.js";

/** Check the shipped artwork as well as the row, in both the app and Queen settings. */
export async function expectChannelLogo(row, id) {
  const logo = row.locator("[data-channel-logo]");
  await expect(logo).toBeVisible();
  const result = await logo.evaluate(async (node) => {
    const style = getComputedStyle(node);
    const url = style.backgroundImage.match(/^url\(["']?([^"')]+)["']?\)$/)?.[1];
    if (!url || new URL(url).origin !== location.origin) return null;
    const image = new Image();
    image.src = url;
    await image.decode();
    const ctx = new OffscreenCanvas(48, 48).getContext("2d");
    ctx.drawImage(image, 0, 0, 48, 48);
    const pixels = ctx.getImageData(0, 0, 48, 48).data;
    let colored = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b, a] = pixels.subarray(i, i + 4);
      if (a > 200 && Math.max(r, g, b) - Math.min(r, g, b) > 50) colored++;
    }
    return { path: new URL(image.src).pathname, colored, mask: style.maskImage };
  });
  expect(result?.path).toMatch(new RegExp(`/channels/${id}\\.svg$`));
  expect(result.mask).toBe("none");
  expect(result.colored).toBeGreaterThan(150);
}
