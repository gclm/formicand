# Build a component people can edit

## Find the contract

Inspect the current document with `design_context({})`, `Print(Libraries())` and `Print(GetVariables())`. Find a real use of the control. Note the parts that carry meaning, the parts that change per instance and the stable dimensions. Reuse the available master. `Import(doc,nameOrId)` copies the source into the current design. `Link(doc,nameOrId)` follows updates. Inspect affected instances before an edit to a shared master.

Choose the smallest useful unit. For a music queue, separate the play control, the track information and the trailing duration. A play button is a button layer. Let the title take remaining width and wrap while keeping the icon and clock aligned. Set breathing room in the containing frame so a translated title changes the row height without breaking the rest of the list.

## A working example

A single row can hold different controls at the end. Give the slot and editable labels reliable names. Changes local to one copy stay with the instance.

```js
const master = Insert(page, {
  name: "Track",
  reusable: true,
  alignItems: "center",
  width: 380,
  padding: 12,
  gap: 12
});
Insert(master, {
  name: "Track title",
  type: "text",
  content: "Evening tide",
  width: "fill_container",
  textGrowth: "fixed-width",
  fontSize: 18
});
Insert(master, { name: "Control", slot: [], width: 80, height: 40 });
const queue = Insert(page, { name: "Up next", width: 380 });
const track = Copy(master, queue, { name: "Track 01" });
const parts = Names(track).named;
Update(parts["Track title"], { content: "Beyond the breakwater" });
Insert(parts.Control, { name: "Play track", type: "button", text: "Play", width: 80, height: 40 });
Print(Get(track, { resolveInstances: true, depth: 2 }));
```

For size or emphasis combinations, define axes on a `variants` group. Give each variant the same named editable parts. Consult `design_help({topic:"variants,slot,ref,theme"})`. A live two-way switch needs explicit targets and active colours, as shown in `views`.

## Check the family

View default, filled, long-label and disabled cases together. Change a shared inset and inspect both customised and untouched copies. Look for inherited theme values and lost overrides after switching axes. Exercise the real actions with `Play` in the consuming screen. Check that the original master still carries its neutral sample content.
