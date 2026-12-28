import { searchIcons } from "../kit/prototype/icons.js";
import { readIconCatalog } from "./prototype.js";
import { prototypeStyle } from "./prototype-style.js";
import { designFields, fieldHelp } from "./design-layout.js";
import { designGuides, guideTopics, type Topic } from "./prototype-guides.js";

const examples: Record<string, [string, string]> = {
  execute: [
    "screen=(name)=>Insert(page,{name,width:1200,layout:'vertical',padding:56,gap:24}); home=screen('Home'); story=screen('Story'); Insert(home,{type:'button',text:'Read',icon:'arrow-right',focusBoard:story}); Insert(story,{type:'button',text:'Back',focusBoard:home}); TakeScreenshot([home]); Play(home)",
    "page is ready. Build real screens with short design_execute batches. IDs, globals and named helpers persist. Keep cross-call data in a global assignment like rows=[{name:'Overview',draw:drawCard}] using a named helper. Top-level let, const, var, plain data and helpers persist. Use blocks for temporary variables. Use an ID directly or '@name' for a target you will assign later. Frame: horizontal by default, vertical, grid with columns, or none with fixed sizes and x/y. Fill a row with width:'fill_container'. Omit height to fit. Text uses content, fontSize, fill. Buttons use text, icon, focusBoard or toggle. For two views put a switch outside both siblings with toggle:grid,alternate:list and start grid hidden:true. Overlay: hidden:true,anchorTo:opener,placement:'top', then Update(opener,{toggle:popup}). Print(Children(home)), Print(Get(home,{depth:1})), Update(id,patch), Move(id,parent,index), Copy(id,parent,patch), Delete(id). Fix a rolled back script by passing next.arguments to next.tool. Use Play(home) after all targets have content."
  ],
  pages: [
    "kit=Insert(document,{type:'page',name:'Library'}); Print(Pages(),Selection()); Print(Get((n,c)=>c.depth===1?[c.page,n.id,n.name]:undefined))",
    "Pages returns ordered pages. page is the first page ID. Each page has independent coordinates. Insert into a page, Move a board to another page or reorder pages with Move(kit,document,0). Name, Copy and Delete pages like nodes. Selection returns the current comment targets."
  ],
  variants: [
    "kit=Insert(document,{type:'page',name:'Kit'}); buttons=Insert(kit,{type:'variants',name:'Button',reusable:{size:['sm','lg']}}); for(const size of ['sm','lg'])Insert(buttons,{name:size,reusable:{size},padding:size==='lg'?16:8,children:[{name:'Label',type:'text',content:'New'}]}); ok=Copy(buttons,home,{descendants:{Label:{content:'Save'}}}); Update(ok,{variant:{size:'lg'}})",
    "Set axes on a variants frame. Missing axes use the first declared value. The first matching reusable child wins, with the first child as fallback. Update replaces variant. Unique child names carry text and style overrides to the matching variant."
  ],
  slot: [
    "card=Insert(kit,{name:'Card',reusable:true,layout:'vertical'}); body=Insert(card,{type:'frame',name:'Body',slot:[]}); copy=Copy(card,home); Insert(copy+'/'+body,{type:'button',text:'Save'}); Print(Get(copy,{resolveInstances:true}))",
    "Use an empty frame as a slot. Fill a root slot with Insert(instance,spec). A descendants entry with type replaces the node, children replaces its children. Insert(instance+'/'+slotId,spec) adds editable content local to one instance. Update(instance+'/Label',{content:'New'}) overrides a layer. Use slash paths through nested refs. Use enabled:false to hide an inherited child."
  ],
  library: [
    "Print(Libraries())",
    "In this task, Import(doc,nameOrId) embeds an independent master. Link(doc,nameOrId) follows the source. Copy(master,home) adds an instance. Unlink(master) keeps the rendered copy and stops updates. To transfer multiple independent components use Import(doc,['Card','Button'])."
  ],
  theme: [
    "SetVariables({ink:{type:'color',value:[{theme:{mode:'light'},value:'#14252C'},{theme:{mode:'dark'},value:'#FFF9F1'}]}}); Update(home,{theme:{mode:'dark'}}); Insert(home,{type:'text',content:'Title',fill:'$ink'}); Print(GetVariables().themes)",
    "Themes cascade through frames, slots and instances. The first value of each axis is the default. The last matching entry wins. Use typed $aliases. SetVariables updates just the supplied modes. SetVariables(definitions,true) replaces all variables."
  ],
  paints: [
    "Insert(home,{type:'rectangle',width:180,height:120,cornerRadius:[24,4,24,4],fill:[{type:'gradient',gradientType:'linear',rotation:90,colors:[{color:'#EE752C',position:0},{color:'#822D46',position:1}]},'#F6EACF22'],stroke:'#873F2433',strokeWidth:3,effect:{type:'shadow',offset:{x:0,y:4},blur:12,color:'#16020235'}})",
    "Layer hex, color, gradient and image fills in order. For images use fill:{type:'image',url:'./hero.png'} with the path from Assets(). Gradients: linear (0 up, 90 left), radial or angular. Use opacity 0–1. Effects: shadow (inner or outer), blur, background_blur and glass tint. Mask with mask:'ellipse' or mask:{geometry,viewBox}. Use strokeDash, strokeAlignment and per-side strokeWidth."
  ],
  path: [
    "Insert(home,{type:'path',width:160,height:60,geometry:'M0 0 C40 50 45 0 80 25',viewBox:[0,0,80,30],stroke:'#A33915',strokeWidth:4,strokeLinecap:'round',strokeLinejoin:'round'})",
    "A path without geometry reserves empty space. SVG geometry scales to its frame. viewBox is [x,y,width,height]. Use fillRule:'evenodd' for holes. Get(id,{includePathGeometry:true}) includes paths. For a ring use ellipse with innerRadius:0.7 and sweepAngle:270. Angles start at right and run counterclockwise. A polygon needs polygonCount."
  ],
  image: [
    "const photos=Assets(); if(photos.length){const cover=Insert(page,{width:640,height:400}); Insert(cover,{width:640,height:400,fill:{type:'image',url:photos[0],mode:'cover'}})}else Print(photos)",
    "Pass an Assets() entry directly to fill.url, e.g. fill:{type:'image',url:'./hero.png',mode:'cover'}. Paths are relative to this task's artifacts/ directory. Attachments use attachment:<uploadId>. Assets('info').services.stock lists available providers. Add a fourth argument {provider:'pixabay'} to Generate('stock',id,query) to use only pexels, unsplash, pixabay or wikimedia. Omit it for automatic fallback. Configure in Settings > Tools > Stock photos. Use fill:{type:'image',url:'https://…',mode:'cover'} for a public photo. Generate('stock',id,query) or Generate('ai',id,prompt) fills an existing shape or frame. AI requires configuration and may incur charges. Unsplash requires a connection. Other libraries embed images for offline use. Use short, concrete stock queries. Check mediaPending. failedReplacements retains the prior photo on lookup failure."
  ],
  viewport: [
    "CheckLayout(home,[390,768,1440]); TakeScreenshot([home],{widths:[390,768],detail:true}); Play(home,[{click:open,expect:{visible:pop}}],{viewportWidth:390,viewportHeight:800})",
    "Reflow at a width without editing the source. Read viewports[i].issues or Print(Get(home,(n,c)=>[n.id,c.bounds],{viewportWidth:390})). CheckLayout accepts up to eight widths. Screenshots allow eight views total."
  ],
  export: [
    "Export([home],'png','./exports',{scale:1}); Export([home,story],'pdf','./exports'); Export([home,story],'html-css','./preview.html')",
    "Export nodes or pages. PNG, JPEG, WebP and SVG take a folder. Raster scale defaults to 2, quality is 1–100. PDF creates one export.pdf. html-css and html-tailwind take an HTML filename and keep interactions offline. HTML options: includeHtmlScaffold, includeLayerNames, includeLayerIds. Inspect exports for the actual filenames. Existing files stay intact."
  ],
  start: [
    "Title('Portfolio'); home=Insert(page,{type:'frame',name:'Home',width:1440,layout:'vertical',padding:72,gap:20}); Insert(home,{type:'text',content:'Selected work'}); TakeScreenshot([home])",
    "page is ready. Insert defaults to a frame, including inside a board. Specify type for text, shapes and other nodes. Global IDs, small data and named drawing helpers survive successful batches. Use parameters and globals in helpers. Top-level variables persist. Successful changes save to the same file. Undo the last edit with {undo:true}. Resolve @names and clear placeholders before the final answer."
  ],
  layout: [
    "row=Insert(home,{type:'frame',layout:'horizontal',width:'fill_container',padding:[8,16],gap:12,alignItems:'center',justifyContent:'space_between'})",
    "Omit type for frames even inside a board with only size and fill. Frames default to horizontal and fit_content. Use vertical, horizontal, grid with columns, or none with x/y and fixed sizes. Wrap rows with wrap:true. Align start/center/end/stretch/baseline (alignItems or align). Justify start/center/end/space_between/space_around/space_evenly. Padding and flow margin accept 1–4 values in CSS order. Layers rotate clockwise in degrees. Fill needs a sized parent. Use position:'absolute' for overlays."
  ],
  grid: [
    "axis=Insert(chart,{type:'frame',layout:'grid',columns:8,width:'fill_container'}); for(const m of months)Insert(axis,{type:'text',content:m,width:'fill_container',textAlign:'center'})",
    "Equal columns. A flow frame without a width fills its cell. Use width:'fit_content' for a small badge. Use the same width, gap and padding for bars and labels."
  ],
  shape: [
    "Insert(home,{type:'rectangle',width:128,height:72,cornerRadius:12,fill:'#934426'})",
    "Use rectangle, ellipse, polygon or path with width and height. For layers, gradients and effects see paints. Put x and y in a layout:'none' frame for a drawing."
  ],
  shadow: [
    "Insert(home,{type:'frame',width:120,height:80,fill:'#FFFFFF',shadow:{x:0,y:4,blur:16,color:'#00000020'}})",
    "Use shadow:true for the preset, false to remove it. An object takes x, y, blur, optional spread and a hex color."
  ],
  text: [
    "Insert(home,{type:'text',content:'Hello',fontSize:32,fontWeight:'600',fill:'#332418',width:'fill_container',lineHeight:1.3})",
    "textGrowth:'auto' sizes both axes. 'fixed-width' wraps and grows vertically. 'fixed-width-height' keeps both dimensions. Use fontFamily sans, text, serif, mono or a local family name. Missing fonts fall back on this machine. Use fontWeight 100–900, fontStyle, letterSpacing and textAlign. lineHeight is a multiplier. For pixels use lineHeightPx. Use hex colors."
  ],
  button: [
    "Insert(home,{type:'button',text:'Next',icon:'arrow-right',iconPosition:'right',fill:'#AA492B',focusBoard:'@atlas'})",
    "Text and optional icon size the button. Icon defaults left and lucide. color controls label and icon. toggle shows or hides a local layer. focusBoard navigates to a board. Assign atlas=Insert(page,...) later to resolve @atlas."
  ],
  switch: [
    "Insert(home,{type:'switch',text:'Grid',activeFill:'#AA492B',toggle:grid,alternate:list})",
    "Create grid with hidden:true. Only the visible view takes space in a layout. A checked switch uses activeFill or $accent. The fill property colors the outside."
  ],
  input: [
    "email=Insert(home,{type:'input',text:'Email',width:'fill_container'}); Play(home,[{input:email,value:'hello',expect:{focused:email,value:{[email]:'hello'}}}])",
    "text sets the placeholder. Defaults to 240 by 40 pixels. Use enabledBy to require a selection first."
  ],
  radio: [
    "for(const text of ['Week','Month'])Insert(home,{type:'radio',group:'period',text}); Insert(home,{type:'button',text:'Continue',enabledBy:'period'})",
    "Each group allows one checked option per board. enabledBy can name the group or a particular option."
  ],
  checkbox: [
    "agree=Insert(home,{type:'checkbox',text:'Agree',activeFill:'#AA492B'}); next=Insert(home,{type:'button',text:'Next',enabledBy:agree})",
    "Set checked:true to start selected. Test enabled and disabled states with Play."
  ],
  views: [
    "list=Insert(home,{type:'frame',name:'List',width:'fill_container',layout:'vertical'}); cards=Insert(home,{type:'frame',name:'Cards',width:'fill_container',layout:'grid',columns:2,hidden:true}); mode=Insert(home,{type:'switch',text:'Cards',toggle:cards,alternate:list}); Move(mode,home,0)",
    "Start with two sibling panels. For separate tabs use two sibling buttons with reversed toggle and alternate targets. Repeating the active tab keeps it selected. Put hidden:true on the second panel, then set toggle:second and alternate:first together. The same switch swaps them back. Add content inside each panel, then add the footer as a sibling. Use Play(home) to try both views."
  ],
  overlay: [
    "open=Insert(home,{type:'button',text:'Info',icon:'info'}); pop=Insert(home,{type:'frame',hidden:true,anchorTo:open,placement:'top',layout:'vertical',fill:'#FFFFFF',padding:24}); close=Insert(pop,{type:'button',text:'Close',toggle:pop}); Update(open,{toggle:pop}); Play(home,[{click:open,expect:{visible:pop},shot:true},{click:close,expect:{hidden:pop}}])",
    "Place the hidden popover last at board level. Both opener and close button toggle the same layer. A board itself cannot be hidden. For full overlays use position:'absolute' with coordinates. Use Move(pop,home) to bring it to front."
  ],
  interaction: [
    "send=Insert(home,{type:'button',text:'Send',enabledBy:'choice',toggle:notice})",
    "Use hidden:true on a local result, toggle on the trigger and on its close control. radio requires group. enabledBy accepts a checkbox, switch, radio or radio group. The same control can focusBoard. Try Play after editing."
  ],
  anchor: [
    "Update(pop,{anchorTo:contact,placement:'top',offset:12,hidden:true}); Update(contact,{toggle:pop})",
    "Anchor a floating layer to a non-floating layer on this board. Choose top, bottom, left or right. The board limits the position."
  ],
  variables: [
    "SetVariables({accent:{type:'color',value:'#AA492B'}}); Update(card,{fill:'$accent'}); Print(GetVariables())",
    "Use color, number, boolean or string variables. Plain values work too, e.g. SetVariables({gap:16}). Escape literal dollar names as $$price. SetVariables merges updates. Null removes an unused variable. Inspect with Get(id,{resolveVariables:true})."
  ],
  ref: [
    "Update(card,{reusable:true}); other=Copy(card,home,{descendants:{[label]:{content:'New'}}}); Print(Get(other,{resolveInstances:true,depth:3}))",
    "Copy of a reusable node creates a linked instance, also available via Insert(parent,{type:'ref',ref:card}). Override by master child ID or unique name. Copy of an ordinary node is independent. Internal links follow the copy."
  ],
  edit: [
    "Update(label,{content:'Title'}); Move(label,row,0); copy=Copy(row,home,{name:'Second'}); Replace(label,{type:'text',content:'New'}); Delete(copy)",
    "Update changes given fields. Null removes a property. Replace keeps the root ID. Move takes a zero-based sibling index. Delete removes descendants. Repair links to removed IDs within the same batch."
  ],
  bounds: [
    "Print(Bounds(axis), Bounds(axis,'board').centerX); Print(Get(bars,(n,c)=>c.depth===1?Bounds(n.id,'board').centerX:undefined))",
    "Bounds(id) returns measured x, y, width, height, centerX and centerY relative to the parent. Use 'board' or 'world' to compare nodes from different parents."
  ],
  get: [
    "Print(Get(chart,{depth:2})); Print(Get(chart,(n,c)=>c.depth===1?[n.id,n.name,c.bounds.x+c.bounds.width/2]:undefined)); Print(Problems(chart))",
    "Insert returns a string ID. Children(id) returns child IDs. Get(id) returns one node and direct children. Empty frames have children:[]. If truncated:true increase depth or use a visitor. Use fields:['name','bounds'] to limit data. parentId is the editing parent. x/y are inputs, bounds is computed. Use Get(visitor) to visit all pages. Only Get(id, visitor, options) returns an array, excluding undefined. Use Bounds(id) for measurements. Context includes depth, index, page, parentCtx.node, bounds relative to parent, boardBounds, worldBounds, problems, skipChildren(). Options resolveInstances and resolveVariables expand source values. Only Print sends data back."
  ],
  screenshot: [
    "TakeScreenshot([chart],'detail'); TakeScreenshot()",
    "Takes local crops then an overview at the end of the batch. Check layoutIssues, warnings and pending. For a forced view use TakeScreenshot([pop],'detail',{show:pop,check:mode}). show/hide/check/uncheck accept IDs or arrays. Only Play verifies actions. If image input is unavailable use Get and Play."
  ],
  play: [
    "Play(home,[{click:mode,expect:{checked:mode,visible:grid}},{click:contact,expect:{visible:pop},shot:home}])",
    "Play(home) automatically clicks up to 16 paths from the initial and alternate views including return links, close buttons and controls enabled by a visible choice. Inspect routes.passed, failed, oneWay, pending and unchecked. Use explicit steps for required outcomes. Fresh offline preview per call. For a click, checked:true or hidden:false checks that button. Each step takes click:id, input:id with value, press:'Enter', scroll:pixels, or just expect. For a long board, Play(home,[{scroll:640,expect:{visible:footer}}],{viewportHeight:720}). Default height is 900 with scroll, full board otherwise. Check board, visible/hidden, checked/unchecked, enabled/disabled, focused and value:{[id]:'text'}. shot:true captures the viewport. A miss reports the hit layer. An unmet expect or {required:true} in the third argument is recorded and retries on edits. Changes stay saved even when a check fails. Use {required:false} for a negative probe. To correct an obsolete test, supply a new expect and {replaces:pathId} using failedPaths from design_context."
  ],
  errors: [
    "{editId:'e…',edits:[{find:'wrongId',replace:'axis'}]}",
    "Read one failed line with design_context({editId,line,offset:0}). Pass the correction as the tool arguments instead of input. Exact matches in order. Set all:true for repeated text. A failed patch keeps its editId. On stale_edit inspect design_context and resend only the last small batch."
  ],
  icon: [
    "Insert(home,{type:'icon',icon:'mail',library:'lucide',width:24,height:24,fill:'#AA492B'})",
    "Search design_help({topic:'icons',query:'mail'}). Supports lucide, feather, phosphor and Material Symbols Rounded, Sharp or Outlined."
  ],
  findemptyspace: [
    "const pos=FindEmptySpace(page,{width:640,height:480,padding:64,direction:'right'}); Print(pos)",
    "Returns {x,y,parentId}. Pass a board ID instead of page to place a neighbor. Directions: top, right, bottom or left. Default padding is 0. Boards without a position appear to the right automatically."
  ]
};
const aliases: Record<string, string> = {
  reference: "execute",
  schema: "execute",
  guide: "execute",
  api: "execute",
  page: "pages",
  selection: "pages",
  variant: "variants",
  slots: "slot",
  libraries: "library",
  import: "library",
  theme: "theme",
  themes: "theme",
  gradient: "paints",
  fill: "paints",
  effect: "paints",
  mask: "paints",
  stroke: "paints",
  effects: "paints",
  polygon: "path",
  ellipse: "path",
  "fill.url": "image",
  assets: "image",
  images: "image",
  checklayout: "viewport",
  viewports: "viewport",
  responsive: "viewport",
  fonts: "text",
  font: "text",
  svg: "path",
  html: "export",
  pdf: "export",
  png: "export",
  shapes: "shape",
  insert: "start",
  title: "start",
  frame: "layout",
  rect: "shape",
  rectangle: "shape",
  generate: "image",
  link: "library",
  unlink: "library",
  textgrowth: "text",
  board: "start",
  children: "get",
  toggle: "overlay",
  modal: "overlay",
  popover: "overlay",
  visible: "overlay",
  hidden: "overlay",
  alternate: "views",
  navigation: "button",
  focusboard: "button",
  "auto-layout": "layout",
  copy: "ref",
  component: "ref",
  components: "ref",
  getvariables: "variables",
  setvariables: "variables",
  problems: "get",
  print: "get",
  takescreenshot: "screenshot",
  update: "edit",
  delete: "edit",
  move: "edit",
  replace: "edit",
  error: "errors",
  anchorto: "anchor",
  links: "interaction",
  broken_link: "interaction",
  missing_size: "layout",
  invalid_field: "layout",
  unknown_node: "get",
  stale_edit: "errors",
  icon_font: "icon"
};
export async function designHelp({ topic, query }: { topic: string; query?: string }) {
  const topics = [
    ...new Set(
      topic
        .toLowerCase()
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  ];
  if (topics.length <= 1) return topicHelp(topic.replace(/[,，]/g, "").trim(), query);
  // Keep fields and legal values in grouped answers.
  const answers = await Promise.all(topics.slice(0, 8).map((name) => topicHelp(name, query, true)));
  return { answers, ...(topics.length > answers.length ? { remaining: topics.slice(answers.length) } : {}) };
}

async function topicHelp(topic: string, query?: string, compact = false) {
  const key = topic.toLowerCase().trim().replace(/\(\)$/, "");
  if (key === "icons") {
    const request = { query, limit: 16 };
    if ((query?.length ?? 0) > 120) throw new Error("Use a shorter icon query.");
    return {
      topic,
      ...searchIcons(await readIconCatalog(), request),
      example: examples.icon[0],
      usage: examples.icon[1]
    };
  }
  const name = Object.hasOwn(aliases, key) ? aliases[key] : key;
  const kind =
    name === "image"
      ? "image"
      : key === "layout"
        ? "frame"
        : key === "shape" || name === "paints"
          ? "rect"
          : key;
  const fields = designFields(kind);
  if (Object.hasOwn(examples, name) || fields) {
    let [example, usage] = examples[name] ?? examples.shape;
    if (key === "ellipse" || key === "polygon")
      example = `Insert(home,{type:'${key}',width:100,height:100,fill:'#AA492B'})`;
    if (key === "switch") example = "Insert(home,{type:'switch',content:'Grid',activeFill:'#AA492B'})";
    if (key === "grid")
      example =
        "grid=Insert(home,{type:'frame',layout:'grid',columns:2,width:'fill_container'}); for(const text of ['A','B'])Insert(grid,{type:'text',content:text})";
    if (key === "get") example = "Print(Get(page,{depth:1,fields:['name','bounds']})); Print(Children(page))";
    if (fields || ["shape", "layout", "grid", "paints", "icon"].includes(name)) {
      if (example.includes("home"))
        example =
          "if(typeof home==='undefined')home=Insert(page,{width:640,layout:'vertical',padding:20}); " +
          example;
    }
    return { topic, example, usage, ...fieldHelp(kind, compact) };
  }
  const guide = guideTopics.find((t) => t === key);
  if (guide) {
    const guides = designGuides([guide]);
    return compact ? { topic, guides } : guides;
  }
  if (compact) return { topic, error: "Unknown topic. Ask for start or a specific node type." };
  return {
    topics: [...Object.keys(examples), "icons", "charts", "web-app", "mobile-app", "table", "landing-page"],
    example: examples.start[0]
  };
}

export function designStyle({
  name,
  palette,
  topics
}: {
  name?: string;
  palette?: string;
  topics?: string[];
}) {
  const supported = guideTopics;
  const requested = [...new Set((topics ?? []).map((s) => s.trim().toLowerCase()))];
  const accepted = requested.filter((s): s is Topic => supported.some((key) => key === s)).slice(0, 4);
  const skipped = requested.filter((s) => !accepted.some((t) => t === s));
  const info: Record<string, unknown> = {};
  if (skipped.length)
    Object.assign(info, {
      skippedTopics: skipped.slice(0, 8).map((s) => s.slice(0, 50)),
      availableTopics: supported
    });
  const catalog = prototypeStyle({});
  if (!("styles" in catalog)) throw new Error("Missing style index.");
  const styleKey = name?.trim().toLowerCase(),
    paletteKey = palette?.trim().toLowerCase();
  if (name && !catalog.styles.some((s) => s.name.toLowerCase() === styleKey)) {
    info.warning = "Unknown style. Select a name below, or use the brief's visual direction directly.";
    name = undefined;
  }
  if (name && palette && !catalog.palettes.some((s) => s.toLowerCase() === paletteKey)) {
    info.warning = "Unknown palette. Showing the default palette for this style.";
    palette = undefined;
  }
  const result = prototypeStyle({
    style: name || undefined,
    palette: name && palette ? palette : undefined,
    topics: accepted.length ? accepted : undefined
  });
  if (!("typography" in result))
    return {
      ...result,
      ...info,
      availableTopics: supported,
      styles: result.styles.map((style) => style.name),

      next: "Load a style with design_style({name, palette, topics}). Existing references take precedence."
    };
  const variables = Object.fromEntries(
    Object.entries(result.colors)
      .filter(([, value]) => value.startsWith("#"))
      .map(([key, value]) => [key, { type: "color", value }])
  );
  return {
    ...result,
    ...info,
    typography: Object.fromEntries(
      Object.entries(result.typography).map(([key, { lineHeight, ...spec }]) => [
        key,
        { ...spec, lineHeightPx: lineHeight }
      ])
    ),
    variables,
    example:
      "SetVariables(" +
      JSON.stringify(variables) +
      "); if(typeof home==='undefined')home=Insert(page,{layout:'vertical',width:640}); Insert(home,{type:'button',text:'Continue',fill:'$accent'})"
  };
}
