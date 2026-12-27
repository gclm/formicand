import { expect } from "./renderer-test.js";

/** A CSS mask can reserve space even when the shipped SVG is missing. Check the actual image. */
export async function expectChannelLogo(row, id) {
  const logo = row.locator("[data-channel-logo]");
  await expect(logo).toBeVisible();
  const path = await logo.evaluate(async (node) => {
    const url = getComputedStyle(node).maskImage.match(/^url\(["']?([^"')]+)["']?\)$/)?.[1];
    if (!url || new URL(url).origin !== location.origin) return null;
    const image = new Image();
    image.src = url;
    await image.decode();
    return new URL(image.src).pathname;
  });
  expect(path).toMatch(new RegExp(`/channels/${id}\\.svg$`));
}
