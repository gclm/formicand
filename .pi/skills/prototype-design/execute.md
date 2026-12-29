# Execute, inspect and repair

## Documents and scope

Use `design_document({action:"list"})` to locate an existing document, `{action:"open",doc}` to select it or `{action:"new",name:"Field study"}` to start a separate one. Changes save on successful execution. Use `save` to confirm and `close` to finish a document. `design_context({doc})` shows board IDs, editable names, references, assets and pending work. Inspect the marked targets in a review before changing the same design.

`design_comments({action:"list",doc,status:"open"})` reads local threads. Use `nodeId` to filter by a page, board or layer, `threadId` for a discussion and `offset` with the previous `nextOffset` to continue. Numbered `image` values refer to the attached images starting at 1. Pin an unresolved design question with `{action:"create",doc,nodeId,body}` or specify both `x` and `y`. Coordinates are local to the named node or page. Without `nodeId` they refer to the first board’s page. Reply with `{action:"reply",doc,threadId,body}`. Resolve or reopen the thread when requested. Check the new status on the relevant board.

## Build and edit

Send ordinary synchronous JavaScript as `design_execute({doc,input})`. Use one coherent section per batch. Short top-level declarations, assignments and named helpers can persist across batches within a run. Use a block around temporary variables. Resume by inspecting `refs` and `helpers`. Repeat a helper definition if the session changed.

```js
const specimen = Insert(page, { name: "Workshop", width: 800, layout: "vertical", padding: 40, gap: 20 });
const caption = Insert(specimen, { name: "Date", type: "text", content: "12 May", fontSize: 24 });
const variant = Copy(caption, specimen, { name: "Time", content: "09:00" });
Move(variant, specimen, 0);
Update(caption, { content: "13 May" });
Print(Get(specimen, { depth: 1 }));
TakeScreenshot([specimen], "detail");
```

- `Replace(id,spec)` replaces a node. `Delete(id)` removes it. Re-query after structural edits. `FindEmptySpace(id,{direction:"right",width:800,height:500,padding:64})` locates space for a neighbouring board.
- `Pages()` lists the ordered pages. `page` is the first one. `Selection()` gives an array of `{id,type,name}` for the current canvas selection or review targets. `GetVariables()` and `Get` inspect the document. `SetVariables` changes shared values. Use `Print(Names(frame))` or `Print(Get(frame,(n,c)=>c.problems?[n.id,c.problems]:undefined,{resolveInstances:true}))` to narrow large results.
- `ReadAsset`, `WriteAsset` and `EditAsset` manage embedded text assets. Use a relative .js, .mjs, .frag, .glsl, .json, .svg or .txt path without hidden folders. Keep each file within 1 MiB and the editable source within 2 MiB. See [materials](goodies.md) for the built-in paths. Read a preset before copying it to a local path, e.g. `WriteAsset("scripts/chart.js",ReadAsset("pencil://scripts/chart.js"))`. `Generate` creates imagery or paths. See [generation](generate.md).
- `Export([specimen],"png","./exports",{scale:2})` writes images. JPEG, WebP and SVG also take a folder. `pdf` combines the selected boards in order as `export.pdf` in the selected folder. `html-css` and `html-tailwind` take an HTML filename. Check the returned paths, then open the actual output.

## Recover a batch

A failed batch rolls back. Keep the returned `editId`. Review every `errors[]` item and its source. Follow a verified patch in `next` or read nearby lines with `design_context({editId,count:10})`. Source starts at the reported error line by default. Request another range with `line` starting at 1, `offset` within that line starting at 0 and `count` from 1 to 40. Continue with the returned `nextLine` and `nextOffset` when present. Apply exact substitutions in order with `design_execute({editId,edits:[{find:"width:'fixed-width'",replace:"width:320,textGrowth:'fixed-width'"}]})`. Omit `input` during a patch. Use `all:true` only for intentional repeats. Continue from the patched source if another error appears.

A compact history entry may omit a prior script. Use the result and saved IDs. If the file changed elsewhere, reread before applying a fresh small edit. On truncation split the work into complete sections. `{undo:true}` reverses the last eligible edit. `{redo:true}` reapplies it. Use either on its own. `design_context` reports `canUndo` and `canRedo`.

## Verify in three passes

1. Capture the whole work. Review its first impression, balance and content. For a long page use `TakeScreenshot([opening,later],"detail")` and compare the two together. Confirm that both show what is distinctive about the subject.
2. Zoom into the smallest frame showing each issue and its context. Detail images reach 1440px on the longer side, overviews 400px. Check the last line and digit, selected and resting colours, a wrapped row's alignment, real values and positions, empty space, material seams and image edges. For interaction use `Play` with explicit expectations and `shot:true`. Match `screenshots[].image` from 1, including played steps. Confirm the actual promised result after each click.
3. Correct the original and capture it again. Re-run affected paths and recheck neighbouring regions. Clear outstanding placeholders. Report unresolved media, unavailable screenshots or unverified states accurately.
