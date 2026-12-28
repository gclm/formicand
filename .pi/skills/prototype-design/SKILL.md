---
name: prototype-design
description: Design or revise interactive UI prototypes in Formicand. Use for visual drafts, screen layouts, style exploration, redesigns, multi-screen flows and pinned comments. Skip implementation-only requests.
metadata:
  summary-zh: 为交互原型选择设计方向，编排画板和交互，检查成稿截图并按评论改稿
  summary-en: Plan interactive screens, choose a visual direction, inspect renders and revise from comments
---

# Interactive design

For a new direction, start with the audience, real content and any supplied references. Explore different layouts or visual hierarchies using the design tool's built-in styles. When the user wants options, show distinct approaches and explain the tradeoff. For a focused edit, keep the existing style and change only what serves the request.

Work on the actual prototype in the current task. Maestro uses `design_prototype`. If the tool is missing, load `enable_tools({"groups":["design"]})`. A delegated specialist without this tool can supply a composition or critique to Maestro. Use the audience's language for the interface.

## Read the brief as a task

Start with the user's references, brand, real content and existing screens. Inspect a supplied image at readable size if the model accepts images. Preserve explicit constraints, the product's vocabulary and details that users rely on. For an edit, skip style discovery and go to **Revise**.

Identify a person, their decision and what they need to see to make it. Imagine a few materially different arrangements. For a node console, a queue with one expanded fault and a time-aligned fleet view answer different questions. Choose the one that helps the requested task. A new background on the same grid is a cosmetic change.

## Choose a direction before drawing

1. Call `{"action":"style"}` for the visual index. A known name can be loaded directly. For a new design or redesign, choose one direction and load it with the relevant guides, e.g. `{"action":"style","style":"Technical Console 1","topics":["web-app","table","charts"]}`. Use `{"action":"guide","topics":["mobile-app"]}` to add a guide. Choose for content and audience. Existing brand and user references take precedence.
2. Decide what carries the design at a glance, which edges align and how each state changes. Use the returned palette, typography and spacing as a starting point. Apply the chosen values to actual layers. Keep one icon family. On a light surface a bright accent often needs dark text. Check contrast on the actual fill.
3. Sketch the path mentally and start drawing promptly. The primary region should let a person recognise or operate something specific. Put a control near its result. Let the same subject do a second job on the next screen. A selected time interval can become the bounds of a log search. Preserve identity across states while changing the composition where the task changes.

## Build the flow

- Use `create` for one new design. Put action, title, board sizes and layout first, then complete layers in paint order. A frame comes before its children. Set stable, document-wide IDs. Use layout for controls, records and text. Use explicit geometry for a measured plot or overlay. Set `heightMode:"hug"` on wrapping text and its containing row. Keep touch areas generous even with small glyphs.
- Give the main subject enough room to examine it. Keep supplied copy. Use specific, internally consistent records, units and dates. Identify invented data as examples. Check totals and distinguish percentage points from relative changes. Trim labels that repeat a graphic or a heading. Avoid automatic rows of metric cards, badges on every item, nested white panels, gratuitous gradients and decorative emoji. Use a border, shadow or second surface only when it explains grouping, depth or state.
- Use the real controls. `focusBoard` moves to a state, `toggle` shows or hides a layer, `group` links radios and `enabledBy` gates an action. Bind choices to their actual targets, carry selections into the next state and make the result visible. Keep a way back. The main action should advance the task. Remove duplicates of a tab or back arrow. A prototype is local. Never imply a live service performed the action.
- Use `icons` for uncertain glyphs. Draw data and domain geometry with native layers or `path`. The prototype cannot embed external photos, arbitrary SVG markup, CSS or remote fonts. When a subject depends on a photo, respect the reference and design around evidence available here. Do not fill the space with generic fake image tiles.

## Inspect and repair

Read the publication result. Check `layoutIssues` and `iconSubstitutions`. With image input, inspect the returned images before replying. Request any missing views using `screenshot` and the exact `artifactPath`.

1. **Overview** — At thumbnail size identify the task, focal object and reading order. Does the composition still belong to this product if you cover its title? Compare a later screen. Remove repeated chrome, strengthen missing evidence and correct unexplained empty regions.
2. **Detail** — Inspect the working area with its neighbours at readable size. Use `{"action":"screenshot","artifactPath":"…","nodeIds":["editor","after"],"detail":true}` for up to four boards or nested frames. Check wrapping, the final digits, control alignment, padding, icon semantics, contrast, clipping and accidental overlaps. Inspect both ends of a long page. Check every affected screen, not just its first header.
3. **Task** — Trace the actual controls and target IDs from start to visible outcome. Where choices exist, trace a second selection and the way back. Verify that each path reaches the intended result with the right values. Check totals, timestamps and units. Match plot endpoints and labelled thresholds to the scale. For grids, use row and column labels that identify the selected item. A static screenshot shows a state. Only claim interactions you exercised.
4. **Repair** — Fix concrete defects together with `revise` and inspect the changed area again. Stop when the brief and checks are satisfied. If images are unavailable, use `inspect`, bounds and layout diagnostics. Say which visual checks could not be done. Never report an unseen screenshot as checked.

## Revise

Use `list` if the path is missing. `inspect` the referenced board, the latest version and its affected neighbours as needed. A pin identifies a layer or a region relative to the board. Read each note in its original context. In a comment batch, change only boards with pins in that batch, including during visual repairs. Keep every other board intact. Check `reviewNotice` for skipped edits. A separate chat request can target any board. If the version has advanced, match stable IDs to the latest board and preserve unrelated edits. Make one coherent revision per batch. Pass the latest `artifactPath` and local `changes` by ID. Passing `boards` replaces or appends whole boards. Preserve styles, working interactions and IDs. Recheck the changed area and the next state. The conversation already contains the version card. Summarize the outcome briefly.
