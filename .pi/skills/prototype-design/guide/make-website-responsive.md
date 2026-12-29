# Reflow an existing website

## Find where the structure breaks

Open the current page through the built-in browser. Inspect it first at the intended desktop width, then narrower until a line wraps badly, controls collide, content overflows or the reading order becomes awkward. Record the first affected section, the widths on both sides and the element causing the problem. Check long labels, zoom, translated text and actual images. Compare any supplied mobile design.

## Change the smallest responsible group

Determine what has to stay visible together. Allow a flexible child to shrink. Let controls wrap as a group where appropriate. For a larger change, turn a spread into an ordered column, move secondary filters into a labelled disclosure or give a data grid a clearly bounded scrolling region. Keep focus and source order logical. Choose the breakpoint where the content needs the change. Preserve working wider layouts.

For a product photograph beside purchase controls, the important details are the title, image, selected variant, cost and action. Try a narrow flow in that order. Preserve the focal part of the photo and shorten the distance between price and action. This CSS assumes the two columns have been measured to fit at 48rem.

```css
.product {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: clamp(1rem, 3vw, 3rem);
}
.product img {
  display: block;
  width: 100%;
  height: auto;
}
@media (min-width: 48rem) {
  .product {
    grid-template-columns: minmax(0, 3fr) minmax(18rem, 2fr);
  }
}
```

## Verify in the browser

Revisit widths just below and above the change, the original desktop and the smallest target. Check full-page horizontal overflow, keyboard order, menu opening and closing, sticky controls, body scroll and the last paragraph. Test the primary path with touch-sized controls and long content. Capture matched states and compare their information priority. If the task concerns design boards, show the distinct widths and identify the intended transition in the handoff.
