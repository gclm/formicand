# Design a table for the comparison

## Determine the row

Name what one row represents, the order readers expect and the field they compare. Preserve important units and the active sort. Put identifying information on the leading edge. Use a compact value column aligned on the right. Distinguish zero, missing and withheld values. Give the action column a stable width.

## Build the hierarchy

Use a vertical frame for the table. Each header or record is a horizontal row. Each cell is a frame containing text or a control. Share the width definitions across all rows. A flexible column can absorb a long name while the number stays aligned. Let the row grow with wrapping content. Separate records with a single rule or spacing. Keep the selected row sufficiently different without changing the reading alignment.

```js
const ledger = Insert(page, { name: "Receiving", width: 480, layout: "vertical" });
const rows = [
  ["Item", "Units"],
  ["Pens", "12"],
  ["Folders", "108"],
  ["Total", "120"]
];
for (const [i, pair] of rows.entries()) {
  const row = Insert(ledger, {
    name: pair[0],
    width: "fill_container",
    padding: 12,
    gap: 16,
    fill: i === 0 ? "#EAEDEB" : "#FFFFFF"
  });
  for (const [j, value] of pair.entries()) {
    const cell = Insert(row, { name: j ? "Count" : "Name", width: j ? 88 : "fill_container" });
    Insert(cell, {
      type: "text",
      content: value,
      fontSize: 16,
      fill: "#193629",
      fontWeight: i === 0 || i === rows.length - 1 ? 600 : 400,
      textGrowth: "fixed-width",
      width: "fill_container",
      textAlign: j ? "right" : "left"
    });
  }
}
```

## Check the edges

Confirm header and body share the same insets. Check the last digits vertically. Test a long label, a large or negative number, an empty result and a selected record. Sum the visible rows and check whether a subtotal should reflect a filter or all results. For narrow screens keep the decisive comparison visible and move secondary columns to details. Use appropriate table semantics in a coded implementation.
