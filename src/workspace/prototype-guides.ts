export const guideTopics = [
  "new-design",
  "web-app",
  "mobile-app",
  "design-system",
  "components",
  "table",
  "charts",
  "landing-page",
  "composition",
  "logo",
  "slides",
  "responsive"
] as const;
export type Topic = (typeof guideTopics)[number];

// Guides are requested per surface. Keep the common process in prototype-design
// and the examples here executable with the layer vocabulary of this renderer.
const guides: Record<Topic, string[]> = {
  "new-design": [
    "Read design_read_skill({path:'new-design.md'}) with the relevant surface guide. Start from the audience, format, language, material and actual subject. Honour supplied references and brand. Try two different relationships between the subject and the message. Choose one and see how it develops in a second passage.",
    "Build the most distinctive part at the intended size early. This might be an image, a bold play of type, a revealing comparison or a working tool. Give pictures coherent lighting, crop and medium. Keep labels, controls and quantitative marks editable. A colour request leaves the composition open. Avoid automatic card grids, pills and glows.",
    "Check first impression and reading detail. On a long page use TakeScreenshot([opening,later],'detail') together. Give both sections a reason to belong to this subject. Check the end of each line and the smallest labels. For a flow verify selection, result and return. Repair and reshoot the changed area."
  ],
  "web-app": [
    "Open in use. Show a selected record, a live editing surface or a decision awaiting action. Give the specific thing being worked on the largest useful region. A mixer needs tracks and a playhead. A fleet operator may need a fault trace anchored to a selected host.",
    "Try one work area and one supporting area first. Add persistent navigation only for real destinations. Keep actions beside their effects and secondary details close to the selection. Give one action the strongest contrast. Use it to advance the task. Drop buttons that duplicate a tab or back arrow. Use the platform's native window and toolbar conventions when the brief specifies one.",
    "Align the title, active selection and its evidence. Try 24–32 px section gutters, 12–16 px within groups, 32–40 px desktop controls and a 14–16 px reading size. Use smaller mono text for identifiers and values. A single hairline often separates rows better than many cards.",
    "A track on a map needs its identifier, direction and a leader tied to the selected point. A timeline needs a labelled interval, units and a current tick. Ask design_help for radar,ruler,gauge as needed. Put status text where it changes a decision. Verify selection, action, recovery and location at actual size."
  ],
  "mobile-app": [
    "Respect an explicit single-screen brief. For a flow pick the meaningful moments, often 4–6 equal device boards side by side in journey order. Start around 390 × 844. Vary the dominant region as browsing becomes selection, confirmation and result.",
    "Make the board a column. Reserve the top safe area and a consistent status bar (about 62 px on this device). Use one fill wrapper with 16–20 px sides. Place the focal subject high and the primary action within thumb reach. Aim for 44 px touch targets.",
    "For 3–5 stable destinations use an optional final navigation row, about 56 px high, with 22 px icons above short labels, a distinct active state and 12 px bottom clearance. Keep it in flow. A detail view may need a back action in its place.",
    "Make the choices operable. Label positions in a grid on both axes. Carry selected values into confirmation and give the main action a visible result. Keep back navigation secondary. Check that long labels, the last record and the keyboard-sensitive action have room. If a feed must extend beyond one screen, give that board its actual content height."
  ],
  "design-system": [
    "Read the existing screen or supplied system first. Record roles for page, raised surface, boundary, title, body, muted copy, action, selection and danger. Match the type metrics, corner treatment, control sizes and icon family. Drop roles that serve no purpose.",
    "Establish shared alignment edges and a small spacing scale. Keep related controls closer than adjacent sections. Choose a compact data rhythm or an open reading rhythm, then keep it stable through the flow.",
    "Use the style result as reference values and put concrete values on layers. Reuse the same geometry for the same component. Check long text, disabled and selected states. Verify small text at 4.5:1 contrast, large text and essential boundaries at 3:1 where applicable."
  ],
  components: [
    "Model each reusable unit as a layout frame with a content area and any stable controls. Put a flexible text column between fixed leading and trailing actions. Size labels to content, let descriptions wrap, and reserve space for long translated names.",
    "For a button use a button layer, width:'fit_content', height 40, padding {left:16,right:16} and align center. Add icon:'arrow-right',iconPosition:'right' to pair an icon and label. Use the same insets and baseline across states.",
    "Give editable parts stable names across variants. Copy a reusable master, then use Update(Names(instance).named.Label,{content:'Save'}) for one instance. Fill an empty Actions slot with Insert(Names(instance).named.Actions,spec). Use variants for authored combinations and paired toggles for live tab selection."
  ],
  table: [
    "Build a column frame containing row frames. Each row is a horizontal layout of cell frames, each containing its text or controls. Share column widths, insets and alignment between header and data rows. Let one descriptive column fill the remainder.",
    "Right-align comparable values with the same unit and precision. Align names left. Give actions a fixed-width column. Keep a quiet header, a clear selected row and one hairline between adjacent records. Raise a row's height when its description wraps.",
    "Sort by what matters and give the selected record an action. On a narrow board keep the primary comparison and move secondary fields into an expanded row or a detail view. Verify totals against the visible or explicitly filtered data."
  ],
  charts: [
    "Choose the comparison first. Derive geometry from actual values. For a line in a fixed W × H frame use x=i*W/(n-1), y=H*(max-v)/(max-min), with a middle baseline for a flat series. Keep stroke inside the plot. Use one local path, for example M 1 39 L 80 21 L 159 8.",
    "Start magnitude bars at zero. Keep each bar and label together in one column, with a fixed-height bottom-aligned plot. Use cornerRadius:[3,3,0,0] for a rounded top. For a clockwise 82% ring use type:'ellipse',innerRadius:0.88,startAngle:90,sweepAngle:-295.2. Match track and fill bounds. See design_help({topic:'ellipse,ruler,gauge,radar'}).",
    "Write the time window, units and relevant scale. Place the important value beside its mark. Give series distinct labels or shapes. Label each threshold with its value and unit. Draw it at the right height across the entire interval it covers. Compare endpoints, peaks, intervals, totals and selection state with the source. Skip a chart that adds nothing to one readable number."
  ],
  "landing-page": [
    "Make the first screen one composition. Show a completed operation, the scale of a real place or the way a material catches light. Connect the headline to the strongest edge, crop or detail. Plan what a visitor understands before scrolling. Use guide/landing-page.md for visual development.",
    "Plan an ordered reading path. Follow the first impression with a closer demonstration, comparison, terms or proof that helps a visitor decide. Position the main action where a person has enough information to take it. Use real supplied claims and assets. Do not invent endorsements.",
    "Carry the same alignment through later sections while varying scale. Avoid interchangeable feature tiles. Set deliberate headline breaks at desktop and mobile widths. Inspect the first screen and a later evidence section side by side."
  ],
  composition: [
    "Propose a relationship between the main subject and type. Try a shared edge, a deliberate interruption to a title, or a precise annotation attached to a real feature. Establish a quiet field behind all reading text.",
    "Build depth with scale, overlap and occlusion in paint order. Use parent-local geometry for the evidence and its labels. Clip the intentional crop on that frame only. Keep controls clear of display lettering and make reading order obvious in a thumbnail.",
    "Squint at the overview. If every region has the same weight, consolidate containers and promote the strongest evidence. Inspect seams, crops, negative space, and type against the lightest and darkest parts."
  ],
  logo: [
    "Use an existing mark intact when available. For a new mark find a specific relationship to the name or activity. Test a few distinct silhouettes in one colour before adding any treatment.",
    "Build a simple editable symbol using local path geometry and a separate text layer for the name. Align optically. Use library icons for ordinary controls. A brand mark should remain distinguishable from neighbouring controls.",
    "Inspect the actual header size, a small icon size and an inverse surface. Check counters, edge gaps and visual centre. Supply clear space around the mark and remove detail that disappears at small sizes."
  ],
  slides: [
    "Use equal 16:9 boards, typically 1920 × 1080 with at least 100 px edge clearance. Start at 40 px for titles and 28–32 px for ordinary text. Split dense material before dropping below 24 px.",
    "Give each board one claim and the visual evidence for it. Enlarge the decisive comparison, use short annotations and keep units visible. Establish a small set of repeating alignments, with deliberate variations for opening, argument and conclusion.",
    "Read the set as thumbnails, then check data and annotations at detail size. Provide connected boards for a requested presentation prototype. Do not promise a slide-file export."
  ],
  responsive: [
    "Build distinct boards for requested widths. Find the first region that stops working at the narrow width. Change its structure there. Preserve information priority and source order while moving filters to a sheet or turning columns into stacked sections.",
    "Keep headings and main actions recognisable. Use width:'fill_container' on flexible groups and height:'fit_content' on wrapping content. Recompose dense plots, labels and navigation for the smaller space. Keep IDs distinct across boards.",
    "Compare both sizes with realistic long text. Check that the same action is reachable and that selected values match. For code, check the widths immediately above and below each transition in the built-in browser."
  ]
};

export function designGuides(topics: Topic[] = ["new-design"]) {
  return Object.fromEntries(topics.map((topic) => [topic, guides[topic]]));
}
