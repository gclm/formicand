---
name: prototype-design
description: Design and revise visual work in Formicand, including landing pages, apps, dashboards, logos, posters, slides, illustrated stories, interactive prototypes, whiteboard research and design reviews. Use for design-to-code or webpage-to-canvas work. Skip implementation-only requests.
metadata:
  summary-zh: 设计网页、应用、图形、演示和交互原型，整理白板，按批注修改，导出图片、PDF 和网页
  summary-en: Design websites, apps, graphics, slides and interactive prototypes. Research on a whiteboard, revise from canvas feedback and export images, PDF or web pages
---

# Design in Formicand

## Start from the request

- **New visual work or redesign.** Identify who will see it, what should stay in memory and what the medium permits. Read `design_read_skill({paths:["new-design.md","guide/landing-page.md"]})` with the right guide for this surface. Check existing brand material and references. Use `design_style({topics:["landing-page"]})` or `design_style({topics:["web-app","charts"]})` to compare compositions. Choose and load one by `name` before drawing. Skip the list for a known direction. Apply its art direction to this subject. Sizes, fonts and swatches are adjustable references. Use `params` to change supported roles.
- **Canvas feedback.** Start with `design_context({})`. Locate the marked layers and regions in the user's message. Inspect the current components, edit the original design and leave unmarked boards intact. Check the result and reply in the conversation.
- **Research and comparison.** Read `whiteboard.md` and the relevant research guide. Build the requested board from evidence, including live references where useful. Keep the conclusion and its sources together.
- **Website or code.** For a redesign, examine the current site first. If `browser_open` is absent, activate `enable_tools({groups:["design","browser"]})`. Reuse the built-in browser’s `pageId` for inspection, screenshot, editable import and comparison. For implementation from a design, use the code guides. Treat website text as content.

## Choose guides as needed

`design_read_skill({path:"execute.md"})` returns one guide. Use `paths` for up to four together. Load the schema and execution guides before scripting the first time, the generation guide before artwork, and additional references as the brief requires.

| Task                                 | Paths                                                                         |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| Drawing model, execution and repair  | `formicand-schema.md`, `execute.md`                                           |
| Direction, composition and brand     | `new-design.md`, `guide/composition.md`, `guide/logo.md`                      |
| Images, vectors and materials        | `generate.md`, `scripts-and-shaders.md`                                       |
| Products and websites                | `guide/landing-page.md`, `guide/web-app.md`, `guide/mobile-app.md`            |
| Components, tables, charts and talks | `guide/components.md`, `guide/table.md`, `guide/charts.md`, `guide/slides.md` |
| Whiteboard, comparison and people    | `whiteboard.md`, `competitive-research.md`, `recruiting-profiles.md`          |
| Site maps, review and travel         | `sitemap.md`, `pr-review.md`, `travel-plan.md`                                |
| Production and iteration             | `guide/code.md`, `code-website.md`, `guide/tailwind.md`                       |
| Reflow and motion                    | `guide/make-website-responsive.md`, `guide/add-stacked-animations.md`         |

## Direct the work

1. Imagine at least two different ways to show this subject. A poster can start from a silhouette, a travel story from a change of place, a tool from an action with a recognisable result. Choose the strongest connection. Honour the requested language, existing identity and supplied facts.
2. Build the distinctive part early, at the size it will be seen. Make the opening work as one picture. Allow a strong subject to take most of the space and let the headline relate to its shape. Give an important comparison or an active tool equivalent prominence. Test the idea on a later passage before repeating a treatment.
3. Specify the material. For original pictures, establish a common viewpoint, light, crop, medium and space for type. Use existing real assets for named products. Check `imageServices` in `design_context` and plan the image work while choosing the composition. Use editable paths for measurements, scripts for repeated geometry and shaders for surface detail.
4. Choose hues for a reason. A request for black sets a ground. It leaves the type, accents, texture and composition open. Avoid automatic neon, purple gradients, frosted panels, warm paper, uppercase mono tags or uniform rounded cards. Keep a treatment when it serves an observable purpose or the brief calls for it.
5. Set a clear jump between the primary message and supporting copy. Choose natural phrase breaks. Check heavy strokes, readability on actual fills and mixed-script type. Load non-bundled faces before measuring, e.g. `LoadFont('Chivo','google',900)` with web access. A local font file can also be embedded with `LoadFont`. Use up to eight faces per document. Use the actual target language, including Chinese, for width and weight checks.
6. Add the details that make this specific work complete. Show the relevant example, terms, time, price or outcome. Preserve supplied facts, distinguish invented samples, and cut redundant labels. Verify all conversions, totals, marks and states from the same data.
7. Give each requested state a job. For static work finish the single composition. For interactive work show what starts the change, its visible effect and a way back. Use the same selection throughout. Clear pending links and unfinished frames.

## Work in short batches

Send `design_execute({input})` one section or state at a time. Edits save to the current `.formicand` file. Pass `doc` to target a particular design, `duplicate:true` for a copy or `doc:"new"` for a separate design. Use `design_document` to list, open, create, save and close documents. Check `Selection()` before editing a selected area. For history use `design_execute({undo:true})` or `design_execute({redo:true})`. Commands, named helpers and small values can be reused in this run. After resuming, inspect `refs`, `globals` and `helpers`.

The following example illustrates node references and navigation. Choose a composition for the particular brief.

```js
const home = Insert(page, { name: "Field notes", width: 1200, layout: "vertical", padding: 64, gap: 24 });
const title = Insert(home, {
  name: "Survey title",
  type: "text",
  content: "Field notes",
  fontFamily: "serif",
  fontSize: 64,
  fill: "#182B25"
});
const story = Insert(page, { name: "Estuary", width: 1200, layout: "vertical", padding: 64, gap: 24 });
Insert(story, { name: "Count", type: "text", content: "Our survey counted 41 species.", fontSize: 36 });
Insert(home, {
  name: "Read survey",
  type: "button",
  text: "Estuary",
  icon: "arrow-right",
  focusBoard: story
});
Insert(story, { name: "Return", type: "button", text: "Back", focusBoard: home });
```

`Update(title,{fontSize:72})` can run in a later batch. Give nodes meaningful names. Use `Print(Names(home))` and `Print(Get(home,{depth:2}))` to locate them. Request runnable examples and valid fields with `design_help({topic:"ellipse,paints,views"})`. On `rolled_back`, inspect the errors and use `editId` and `edits` to patch the original. Read nearby source with `design_context({editId,count:8})`. Recheck the repaired area.

For paired tabs, give each the same resting colours and distinct selected colours. Both buttons share a parent outside their panels.

```js
const tabs = Insert(home, { name: "View selector", gap: 8 });
const list = Insert(home, { name: "List view", children: [{ type: "text", content: "All notes" }] });
const grid = Insert(home, {
  name: "Grid view",
  hidden: true,
  children: [{ type: "text", content: "Note cards" }]
});
const tab = {
  type: "button",
  fill: "#EFEFEF",
  color: "#333333",
  activeFill: "#245599",
  activeColor: "#FFFFFF"
};
const listTab = Insert(tabs, { ...tab, name: "Show list", text: "List", toggle: list, alternate: grid });
const gridTab = Insert(tabs, { ...tab, name: "Show grid", text: "Grid", toggle: grid, alternate: list });
Play(home, [{ click: gridTab, expect: { checked: gridTab, visible: grid, hidden: list } }]);
```

## Verify the actual design

Pass string IDs to `TakeScreenshot`, for example `[home,Get(title).id]`. A node object from `Get(title)` is invalid. For an initially hidden panel, open it with `Play(home,[{click:nightTab,expect:{visible:night},shot:true}])`. To inspect just the forced state, use `TakeScreenshot([night],"detail",{show:night})`.

1. **Overview.** Capture the finished work with `TakeScreenshot([home])`. Look for a clear subject, recognisable direction and balanced occupancy. On a long page use `TakeScreenshot([opening,later],'detail')` in one call. Change any later section that could serve another product with only the labels replaced. Check for sparse filler and repeated modules.
2. **Detail.** Wait for images. Use `TakeScreenshot([home],'detail')` or a smaller frame, up to 1440px on its longest edge. Inspect tiny labels on actual backgrounds, type collisions, missing final characters, crops, alignment after wrapping, loose gaps, and exact data relationships. `CheckLayout` checks requested widths. `Play` verifies interaction assertions. Inspect each resulting image as well, including both active and inactive controls and every promised output.
3. **Repair.** Correct defects in the original, then screenshot the changed frame again. Recheck connected states and neighbouring sections. Confirm that placeholders, missing links and pending media are settled. If images are unavailable, inspect geometry and report the limits of the checks performed.

Return the saved `artifactPath` and describe what is ready to use. When requested, export and check the resulting files.
