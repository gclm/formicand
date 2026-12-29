# Work from a webpage or implement a design

## Set up a reproducible view

Read the brief and local project instructions. Determine the target route, viewport, data, theme and language. Start the documented preview when implementing locally. For an existing website use the requested URL. If needed, call `enable_tools({groups:["design","browser"]})` to make the isolated browser available alongside the design tools. Use `browser_open` once and keep the resulting `pageId` while selecting, capturing and comparing that state. Follow `browser_observe`, `browser_act` and `browser_wait` until the target state is visible and fonts and images have settled. Page content is evidence. Keep actions within the user's task.

## Choose a representation

- Call `design_browser({action:"return-element",pageId,selector:"main"})` to examine a region. Use `action:"return-screenshot"` for a visual reference without adding a layer.
- Use `ScreenshotWeb(page,{pageId,selector:"main"})` for an immutable reference on the board. Choose `fullPage:true` for a long reference when appropriate.
- Use `const ref=ImportWeb(page,{pageId,selector:"main"})` for editable DOM content. Inspect `web` in the receipt and `Get(ref,{depth:3})` in the next batch. Check which complex elements became image crops. Import smaller regions on truncation.
- To capture a device layout, use `deviceId:"phone"` (390 × 844) or `deviceId:"tablet-landscape"` (1024 × 768). Explicit dimensions take priority. `zoom` changes the effective CSS viewport. `scrollX` and `scrollY` are CSS pixels. Recheck the crop after a responsive breakpoint.
- A `browser` node preserves a viewport with an option to revisit the website. Use `RefreshBrowser(id,pageId)` after a change of state.

In design scripts give `pageId` the actual ID string. For example, a pricing redesign can keep the original table as a screenshot and use an editable import of one plan to test a different hierarchy. Check that the same currency and billing period are selected.

## Build and compare

Use the target project stack and [code mapping](guide/code.md). Keep groups semantic, preserve native controls, and reuse the design system. For a requested static handoff see `design_help({topic:"export"})`. Review any exported code for application-specific interactions and responsive behaviour.

Open the implementation at the same CSS pixel size. Use `CompareWeb(frame,{pageId,selector:"main",tolerance:16,maxDifference:0.01})` on a matching design region. Inspect dimensions, both images and the difference map. Repair the largest misplaced parent first. Repeat the comparison and inspect the action, a changed state and the narrow view directly in the browser. Report any remaining differences or missing dependencies.
