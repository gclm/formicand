---
name: prototype-design
description: Design or revise interactive UI prototypes in Formicand. Use for visual drafts, screen layouts, style exploration, redesigns and pinned comments. Skip implementation-only requests.
metadata:
  summary-zh: 绘制和试用交互原型，按批注修改设计，导出图片、PDF 和离线网页
  summary-en: Draw, try and revise interactive designs and export images, PDFs or offline prototypes
---

# Interactive design

For a clear new brief, start drawing with `design_execute({input})`. Use the requested language, references and style. For edits, `design_context({})` shows saved files, reusable IDs, pending links, selection and available images. Edit only marked boards in a review. Saved designs use `.formicand`. Use the returned `artifactPath` for links.

```js
const home = Insert(page, { name: "Field notes", width: 1200, layout: "vertical", padding: 64, gap: 24 });
const title = Insert(home, { type: "text", content: "Field notes", fontSize: 64, fill: "#182B25" });
const story = Insert(page, { name: "Estuary", width: 1200, layout: "vertical", padding: 64, gap: 24 });
Insert(story, { type: "text", content: "Our survey counted 41 species.", fontSize: 36 });
Insert(home, { type: "button", text: "Estuary", icon: "arrow-right", focusBoard: story });
Insert(story, { type: "button", text: "Back", focusBoard: home });
```

Each successful edit saves the same file immediately. Top-level variables, small arrays and drawing helpers persist between calls. `helpers` shows parameter order, e.g. `card(parent,title)`. Use blocks for temporary data and parameters for helper inputs. The next batch can be just `Update(title,{fontSize:72})`. Use `doc:'new'` for another design or `duplicate:true` for an independent copy. Use the doc ID from context when choosing among files.

- For a single page, draw all requested sections before polishing. For multiple screens, give every destination real content and connect the flow early. For related detail pages, define a helper once and call it for each item. Keep each batch to one section or screen. Fill any `emptyBoards` before revisiting imagery. A later link can use `focusBoard:'@story'` until `story=Insert(page,...)` binds it.
- `Insert` defaults to `type:'frame'` on a page and inside other frames, even with just size and fill. Set `type` for text, shapes, icons and components. Frames default to horizontal layout. Use `layout:'vertical'` for stacks or `layout:'grid',columns:3` for equal columns. In flow, `width:'fill_container'` stretches and omitted height fits. Padding and margin follow CSS order. Use `layout:'none'` and x/y for manual art, or `position:'absolute'` inside flow. Clear redundant coordinates with `Update(id,{x:null,y:null})`. Shapes need width and height.
- Check `Assets()` for existing images, including files saved by other tools in this task's `artifacts/` folder. Pass the returned path or attachment ID directly, e.g. `Insert(home,{width:640,height:400,fill:{type:'image',url:'./hero.png',mode:'cover'}})`. Paths are relative to `artifacts/`. Public HTTPS URLs also work.
- For stock photos use `Generate('stock',id,'coastal field research')` on a frame or rectangle. Use short subjects. Choose a source from `Assets('info').services.stock` with `Generate('stock',id,'mountain',{provider:'unsplash'})` to search only that source (pexels, unsplash, pixabay, wikimedia). Omit the option for automatic fallback. For offline designs choose a source other than Unsplash, which keeps online links. Check `mediaPending`, `previewWarning` and credits. A failed replacement keeps the previous image. Leave retries until the screens are complete. Use `Generate('ai',id,prompt)` only for requested generation with a configured service.
- Put a view switch outside both sibling panels. Hide the second initially and `Update(mode,{toggle:second,alternate:first})`. For two tab buttons, set `toggle:grid,alternate:list` on Grid and `toggle:list,alternate:grid` on List. Place the footer after both panels. For an overlay, insert a hidden frame last with `anchorTo:opener,placement:'top'`. Set `toggle:pop` on its opener and close button.
- `Children(home)` returns IDs. `Get(home)` returns the node and direct children. Use `Print(Get(home,{depth:2,fields:['name','bounds']}))`, `Bounds(id,'board')` or `Print(Get(home,(n,c)=>[n.id,c.bounds]))`. Copy, Move, Replace and Delete take IDs. Query related topics together with `design_help({topic:'variants,slot,library'})`. Use `design_style` for an open visual brief.

If an output was truncated, that call did not run. Send its first complete section, then the next. On `rolled_back`, call `next.tool` with `next.arguments` directly. If inspection is needed, `design_context({editId,line,offset:0})` returns the failed line. Repair the original batch with `design_execute({editId,edits:[{find,replace}]})`, omitting `input`. For an accidental deletion, `design_execute({undo:true})` reverses the last unchanged edit in this session.

Check requested content, legibility, images and missing links with `TakeScreenshot([home],'detail')` and `CheckLayout(home,[390,768,1200])` as needed. For interactive designs run `Play(home)` and verify specific outcomes with `Play(home,[{click:open,expect:{board:story},shot:true}])`. Fix failures, clear placeholders, and report only what you actually checked. Export on request with `Export([home,story],'html-css','./preview.html')` or `Export([home,story],'pdf','./exports')`.
