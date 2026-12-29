# Editable document and node reference

A Formicand document has ordered pages containing boards. The board is the top-level design surface for a screen, poster or presentation slide. Each page has its own coordinate space. The document keeps editable authoring data and a preview. Save and reopen through the design tools.

## Hierarchy and sizing

- `page` identifies the first page. `Pages()` returns page records including IDs. `Insert(document,{type:"page",name:"Materials"})` creates another. Place a frame under a page and put text, controls and decoration inside it.
- A frame defaults to horizontal flow. Set `layout:"vertical"` for columns, `"grid"` with `columns` for equal cells, or `"none"` with local x and y for exact drawing. Use a sized parent for `width:"fill_container"`. Omit a dimension to fit content or use `"fit_content"`. Avoid fitting a parent to a child whose only size comes from that parent.
- Use `alignItems` across the flow and `justifyContent` along it. `padding:[top,right,bottom,left]` insets the container. A negative `gap` overlaps neighbours, e.g. `gap:-8` for adjacent portraits. Use `position:"absolute"` for a freely placed layer in a flow. Check its position after resizing.
- Name meaningful nodes for later editing. An enclosing `placeholder:true` records unfinished content. Clear it after inspection. Use `hidden:true` to start a panel outside the visible flow. Look up `design_help({topic:"layout,placeholder,views"})` for valid keys.

A `group` defaults to fixed local positions. Give it dimensions. A `note` is an editable sticky visible on the canvas. For example, `Insert(page,{type:"note",color:"#FEE484",content:"Try the side entrance."})` creates a yellow note. `color` sets its background. For a review thread use `design_comments`.

## Visible layers

| Kind         | Essential fields and examples                                                                                                                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text         | `type:"text",content:"35 km",fontSize:18,fontWeight:600,fill:"#224336"`. `lineHeight` is a multiplier and `lineHeightPx` a pixel value. Auto text sizes to content. Set `textGrowth:"fixed-width",width:260` to wrap. A fixed width and height can cut a final line. |
| Shapes       | `rectangle`, `ellipse`, `polygon` and `path` take a width and height. For arcs use `innerRadius` as a fraction and a signed `sweepAngle` in degrees. Polygon corners come from `polygonCount`. Paths take SVG `geometry` with an optional `viewBox`.                 |
| Paints       | Use a hex fill, multiple paints, a gradient or an image fill such as `{type:"image",url:"./cover.png",mode:"cover"}`. Inspect crops. Specify stroke width and alignment. Look up `paints,mesh_gradient,shader` for effects and materials.                            |
| Icons        | Search `design_help({topic:"icons",query:"calendar"})`. Use the returned icon name and library, with an explicit size.                                                                                                                                               |
| Controls     | A `button` can target a board or toggle a panel. Paired tabs use reversed `toggle` and `alternate`. Use `activeFill` and `activeColor` for selection, then test each state. Inputs, checkboxes, radio groups and switches have dedicated fields.                     |
| Reuse        | Mark masters `reusable:true`. Use a `ref`, a linked copy or a variant instance. Work through the [component guide](guide/components.md) before overriding descendants.                                                                                               |
| Rich content | A `script` draws from stored inputs. A `browser` displays a captured web viewport with an entry to the live page. Use [materials](goodies.md) or [website work](code-website.md) where appropriate.                                                                  |

A shader can bind up to four `sampler2D` uniforms to images, `pencil:object` or `pencil:background`. Use `effect` to process the whole node and its children.

`enabled:false` hides a layer or board. `flipX` and `flipY` mirror the contents within the local frame. `context` and `metadata` preserve annotations without loading external resources. Use `Get` to inspect them. On a browser node, specify `deviceId`, `zoom`, `scrollX` and `scrollY` for the captured state.

## Read before changing

`Print(Get(page,{depth:1}))` reads the visible structure. `Get(id,{resolveVariables:true,resolveInstances:true,includePathGeometry:true})` expands values and content when needed. For a large design use a visitor to select only matching nodes. `GetVariables()` lists variables. `SetVariables({ink:{type:"color",value:"#23332A"}})` makes `fill:"$ink"` available. Preserve existing roles and inspect themes before changes.

Inspect `design_help({topic:"text,frame,button"})` for field types and defaults. A text style belongs on the text layer, and its ink uses `fill`. Give a label a separate parent when you need a coloured background behind it. Inspect the rendered line endings at the destination size.
