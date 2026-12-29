import { imageDirections, presets, styleFonts, type StylePreset } from "./prototype-style-params.js";
import { designGuides, type Topic } from "./prototype-guides.js";

// Keep the Pen style and palette names as lookup keys. The compositions below
// describe how to realise them with Formicand's editable shapes and type.
const palettes = {
  "Alpine Terracotta": [
    "#FFFFFF",
    "#F9F9F9",
    "#1A1A1A",
    "#1A1A1A",
    "#666666",
    "#FFFFFF",
    "#5D5DFF",
    "#EEEEEE"
  ],
  "Amber Night": ["#FFFFFF", "#F5F5F5", "#000000", "#000000", "#4B5563", "#FFFFFF", "#FF9800", "#E5E7EB"],
  "Bold Tangerine": ["#FFFFFF", "#F5F5F5", "#000000", "#000000", "#444444", "#FFFFFF", "#FF6B35", "#CCCCCC"],
  "Carbon Frost": ["#FFFFFF", "#F7F8FA", "#0A0A0A", "#1A1A1A", "#666666", "#FFFFFF", "#4A9FD8", "#EEF0F2"],
  "Deep Space Neon": ["#0A0A0A", "#1A1A1A", "#FFFFFF", "#FFFFFF", "#A1A1AA", "#0A0A0A", "#A855F7", "#1A1A1A"],
  "Electric Cobalt": ["#FFFFFF", "#F7F8FA", "#0062FF", "#1A1A1A", "#4B5563", "#FFFFFF", "#0062FF", "#E5E7EB"],
  "Fern Journal": ["#FFFFFF", "#F4F5F5", "#1E3322", "#1E3322", "#6B7B6B", "#FFFFFF", "#2D6B3F", "#F4F5F5"],
  "Forest Sage": ["#FFFFFF", "#C8DBBC", "#1B3A28", "#1B3A28", "#4A6B52", "#FFFFFF", "#2D5E3A", "#D6DDD0"],
  "Heritage Warmth": ["#FFFFFF", "#F5F6F7", "#2D2926", "#2D2926", "#5E5954", "#FFFFFF", "#7D6B3D", "#D6DADE"],
  "Lavender Cream": ["#FFFFFF", "#F5F3FA", "#FFD700", "#1A1A1A", "#666666", "#1A1A1A", "#A881C2", "#EEEEEE"],
  "Lavender Mist": ["#F5F5F5", "#EBEBEB", "#1A1A1A", "#1A1A1A", "#666666", "#FFFFFF", "#8B5CF6", "#E0E0E0"],
  "Minimal Ink": ["#FFFFFF", "#F7F7F7", "#1A1A1A", "#1A1A1A", "#666666", "#FFFFFF", "#0066FF", "#E5E5E5"],
  "Onyx Peach": ["#FFFFFF", "#F7F8FA", "#0F0F0F", "#000000", "#333333", "#FFFFFF", "#007AFF", "#E5E7EB"],
  "Parchment Gold": ["#FFFFFF", "#1E1E1E", "#1A1A1A", "#1A1A1A", "#4A4A4A", "#FFFFFF", "#C8B496", "#EEECE8"],
  "Prismatic White": ["#FFFFFF", "#F7F8FA", "#1A1A1A", "#1A1A1A", "#4B5563", "#FFFFFF", "#635BFF", "#E5E7EB"],
  "Rose Charcoal": ["#FFFFFF", "#F3F4F6", "#000000", "#1A1A1A", "#4B5563", "#FFFFFF", "#FF4FB6", "#E5E7EB"],
  "Solar Warmth": ["#FFFFFF", "#F9F9F9", "#111827", "#111827", "#4B5563", "#FFFFFF", "#FACC15", "#E5E7EB"],
  "Spring Meadow": ["#FFFFFF", "#F0F5F2", "#1A1A1A", "#1A1A1A", "#4B5563", "#FFFFFF", "#72D350", "#E0DCD4"],
  "Tangerine Orbit": ["#FFFFFF", "#F7F8FA", "#0A0A0A", "#1A1A1A", "#666666", "#FFFFFF", "#FF5C00", "#F3F4F6"],
  "Terminal Green": ["#FFFFFF", "#F5F5F5", "#000000", "#000000", "#333333", "#FFFFFF", "#00FF00", "#CCCCCC"],
  "Twilight Garden": ["#FFFFFF", "#F8F8F8", "#1A1A1A", "#1A1A1A", "#999999", "#FFFFFF", "#4B0082", "#E5E5E5"],
  "Violet Bloom": ["#FFFFFF", "#FDE2D9", "#1A1A1A", "#1A1A1A", "#4B5563", "#FFFFFF", "#7B61FF", "#E5E7EB"],
  "Violet Void": ["#1A1A2E", "#141425", "#0A0A0A", "#FFFFFF", "#C0C0C0", "#FFFFFF", "#582CFF", "#222233"],
  "Warm Concrete": ["#E8E9EB", "#D7DADF", "#1A1A1A", "#1A1A1A", "#666666", "#FFFFFF", "#8F5A3C", "#E0E0E0"],
  "Warm Linen": ["#FFFFFF", "#E8ECEF", "#1A1A1A", "#1A1A1A", "#3D3D3D", "#FFFFFF", "#D4916E", "#CAD0D6"],
  "Warm Parchment": ["#FFFFFF", "#FFFFFF", "#000000", "#000000", "#666666", "#FFFFFF", "#FF9800", "#EEEEEE"]
};

const accents: Partial<Record<keyof typeof palettes, string[]>> = {
  "Alpine Terracotta": ["#E07A5F", "#3D5A80"],
  "Amber Night": ["#708DA9", "#D4A574"],
  "Onyx Peach": ["#FF9500", "#5856D6"],
  "Solar Warmth": ["#F59E0B", "#FDE68A"],
  "Spring Meadow": ["#FFF000", "#7C3AED"],
  "Tangerine Orbit": ["#FF8533"]
};

const elevations = {
  "Gentle Lift": { x: 0, y: 6, blur: 16, color: "#0000000d" },
  "Sharp Depth": { x: 0, y: 3, blur: 20, color: "#00000012" },
  "Soft Cloud": { x: 0, y: 4, blur: 12, color: "#0000000a" },
  "Soft Lift": { x: 0, y: 1, blur: 3, color: "#00000008" },
  Flat: false
};

function shadow(y: number, blur: number, color: string) {
  return { type: "shadow", offset: { x: 0, y }, blur, color };
}

const closeShadow = shadow(1, 3, "#00000008");
const shadowLayers = {
  "Gentle Lift": {
    sm: [shadow(1, 3, "#0000000a")],
    md: [shadow(2, 4, "#00000008"), shadow(6, 16, "#0000000d")],
    lg: [shadow(2, 5, "#00000008"), shadow(10, 28, "#0000000f")]
  },
  "Sharp Depth": {
    sm: [shadow(1, 8, "#0000000d")],
    md: [shadow(3, 20, "#00000012")],
    lg: [shadow(6, 40, "#00000017")]
  },
  "Soft Cloud": {
    sm: [shadow(1, 2, "#0000000a")],
    md: [closeShadow, shadow(4, 12, "#0000000a")],
    lg: [shadow(2, 4, "#00000008"), shadow(12, 32, "#0000000f")]
  },
  "Soft Lift": {
    sm: [shadow(1, 2, "#0000000a")],
    md: [closeShadow, shadow(4, 12, "#0000000a")],
    lg: [closeShadow, shadow(8, 24, "#0000000a")]
  }
};

const families = {
  grid: { display: 40, radius: 4, gap: 24, elevation: "Flat", library: "lucide" },
  editorial: { display: 52, radius: 0, gap: 32, elevation: "Flat", library: "phosphor" },
  technical: { display: 32, radius: 4, gap: 16, elevation: "Flat", library: "Material Symbols Sharp" },
  tactile: {
    display: 36,
    radius: 18,
    gap: 20,
    elevation: "Gentle Lift",
    library: "Material Symbols Rounded"
  },
  atmosphere: { display: 48, radius: 16, gap: 24, elevation: "Soft Cloud", library: "lucide" },
  playful: { display: 44, radius: 24, gap: 20, elevation: "Soft Lift", library: "phosphor" },
  scene: { display: 56, radius: 8, gap: 32, elevation: "Sharp Depth", library: "feather" },
  poster: { display: 64, radius: 0, gap: 24, elevation: "Flat", library: "Material Symbols Sharp" }
} as const;

// Material and type should still be recognisable when colours are replaced
// with the user's brand. Keep these notes out of the lightweight index.
const treatments: Record<keyof typeof families, string> = {
  grid: "Align the subject, its name and the controls that change it to the same few columns. Let one object interrupt that rhythm when it explains a choice. Repeat baselines across a continuous surface. Keep labels quiet and compare values at equal scale.",
  editorial:
    "Let the title set the pace, with deliberate breaks at natural phrases. Pair a single, generous reading column with an off-centre specimen and a tightly attached caption. Align further examples to that caption edge. Keep running text comfortable and use rules sparingly.",
  technical:
    "Build one measured diagram or trace on a flat field with shared 1 px rules. Use square seams and 2–4 px control corners. Reserve mono for IDs, time and readings. Set ordinary labels in sans. Align units, cursors and controls to the same scale. Spend signal colour on the selected mark and its linked readout. Avoid glow, floating tiles and ornamental status pills.",
  tactile:
    "Work from the size of a fingertip. Make the primary control visibly distinct from the material it sits on. Reuse the same light direction and match inner radii to the enclosing curve. A pressed or selected state should change a visible property of the subject.",
  atmosphere:
    "Concentrate a gentle change in light behind the subject. Sample the quieter end of the gradient for text and navigation. Keep continuous reading areas solid. Repeat one hue at a different scale as the selection moves into the next view.",
  playful:
    "Give one useful object an exaggerated scale and a recognisable silhouette. Let the action visibly transform it. Repeat its geometry in one control. Use rounded details and short, direct headings while keeping prices and longer explanations restrained.",
  scene:
    "Set a clear foreground, middle distance and quiet edge for type. Crop to show the detail the decision depends on. Use the same landmark to connect the next view. When no suitable imagery is available, choose a direction that can show the real subject in native layers.",
  poster:
    "Compose one short statement against one bold field. Break lines for meaning and silhouette, then align a smaller piece of evidence to a letter edge. Use asymmetry deliberately. Move to a quieter, regular reading size where interaction or comparison begins."
};

interface Direction {
  family: keyof typeof families;
  palette: keyof typeof palettes;
  composition: string;
  execution: string;
  identity: string;
  typeDirection: string;
  imagery: string;
  creativeRange: string;
}

const directions = {
  "Aerial Gravitas": {
    identity: "A place seen at two distances",
    typeDirection:
      "Size the place name to the terrain. A short italic line can speak for a resident beside factual coordinates.",
    imagery:
      "Choose an overhead view with a readable contour, low-detail water or field for type and an identifiable site. Keep the pin and route editable.",
    creativeRange:
      "Let a river bend become a trail itinerary or crop the same bend tightly for a flood-level study.",
    family: "scene",
    palette: "Forest Sage",
    composition: "Let a bird's-eye map carry the scale. Align the main title with its horizon.",
    execution: "Make a selected location expand into a close view. Reuse the same contour and scale marks."
  },
  "Anchored Ribbon Grid": {
    identity: "Motion threading through a stable page",
    typeDirection:
      "Let a wide angular title interrupt the current. Keep line ends and small text aligned beneath its centre of gravity.",
    imagery:
      "Shape one path with changes in width and light. Conceal a segment behind a letter or image to make the crossing tangible.",
    creativeRange:
      "In a transit guide it can connect stops. In a film festival it can unspool between actual screenings.",
    family: "grid",
    palette: "Prismatic White",
    composition: "Bend a continuous band around a strict column grid.",
    execution:
      "Trace an actual route between milestones. Keep the band behind the reading edge and reset the grid at each turn."
  },
  "Annotated Lookbook": {
    identity: "Decisions visible on the work itself",
    typeDirection:
      "Use narrow titles, compact neutral captions and a few handwritten corrections where an editor would intervene.",
    imagery:
      "Pair an unmarked view with a close crop. Give the reader one precise seam, cut or retouch to follow through the sequence.",
    creativeRange:
      "Move from a garment fitting to a restoration record by changing the evidence and what the notes measure.",
    family: "editorial",
    palette: "Warm Concrete",
    composition: "Show the original, a marked intervention and its result in sequence.",
    execution:
      "Use a fixed image or diagram scale, a narrow annotation rail and stable figure numbers so changes are legible."
  },
  "Artisan Editorial": {
    identity: "Craft revealed by touch and process",
    typeDirection:
      "Let a generous serif carry the maker's voice, with material, dimensions and order details in clearer small type.",
    imagery:
      "Direct side light across a joint, glaze line or weave. Include enough of a tool or hand to convey scale and authorship.",
    creativeRange:
      "A workshop journal can follow steps. A shop can pair the finished piece with the same material swatch.",
    family: "editorial",
    palette: "Heritage Warmth",
    composition: "Pair a large crafted specimen with a maker's note and close inspection.",
    execution:
      "Make the process legible through material samples, a tool profile or measured steps. Keep prices and provenance on a quiet edge."
  },
  "Blueprint Technical": {
    identity: "How a mechanism fits together",
    typeDirection:
      "Set a firm condensed identifier over compact units and dimensions. Keep long instructions in a reading face.",
    imagery:
      "Use an exploded view or cutaway with registration marks derived from the parts. Leave space outside the silhouette for measurements.",
    creativeRange:
      "A repair manual can isolate the broken part. A configurator can compare the fit of two alternatives.",
    family: "technical",
    palette: "Electric Cobalt",
    composition: "Base the screen on a measured construction drawing with a boxed callout.",
    execution:
      "Construct a local coordinate grid, dimension marks and a single enlarged working measurement. Connect only evidence that belongs together."
  },
  "Brutalist Console 3": {
    identity: "An operating station with unmistakable priorities",
    typeDirection:
      "Use tall, weighty labels on a common cap line. Keep operator instructions conversational and reserve coded type for channels.",
    imagery:
      "Separate controls by hard edges and broad changes of value. Put wear or texture on the casing, away from the readings.",
    creativeRange:
      "A stage desk can foreground the active cue. A depot can promote the bay that needs a decision.",
    family: "poster",
    palette: "Tangerine Orbit",
    composition: "Combine industrial station lettering with tightly aligned operating labels.",
    execution:
      "Build a heavy status strip, an open working area and a ruled command rail. Keep instructions in a readable face."
  },
  "Brutalist Editorial 1": {
    identity: "A forceful front page with a verifiable lead",
    typeDirection:
      "Keep the headline blunt and tight. Follow it with a readable summary before dropping into source notes.",
    imagery:
      "Place a documentary crop or one decisive diagram flush against the type. Use a thick rule to mark a genuine change of story.",
    creativeRange: "Lead with a witness's face in a profile or the decisive vote in a civic report.",
    family: "poster",
    palette: "Minimal Ink",
    composition: "Make an uninterrupted news sheet with a block masthead and flush evidence.",
    execution:
      "Run a rule from headline to edge. Use small record codes and let one oversized fact break the columns."
  },
  "Brutalist Lattice 5": {
    identity: "A public board built on exposed joints",
    typeDirection: "Keep slab lettering sparse at the seams. Use a less insistent face for repeated entries.",
    imagery:
      "Leave the substrate visible between adjacent planes. Let a map, image or assembly span several cells without losing its subject.",
    creativeRange: "Combine rooms into a venue map or give the headliner an oversized space in a timetable.",
    family: "poster",
    palette: "Solar Warmth",
    composition: "Let a contrasting foundation show through a lattice of flat cells.",
    execution:
      "Set a common dark parent fill and a consistent 2 px gap. Merge cells visually where the subject needs room."
  },
  "Brutalist Poster 4": {
    identity: "A message that can be read across a room",
    typeDirection:
      "Use the broadest face for a few words and give the place and date a separate reading distance.",
    imagery:
      "Anchor one high-contrast silhouette or print impression to the edge. Keep crop decisions visible at poster size.",
    creativeRange:
      "A programme can begin with the date as shape. A campaign can let a physical object break the lettering.",
    family: "poster",
    palette: "Bold Tangerine",
    composition: "Give a terse numbered statement the mass of a street poster.",
    execution:
      "Use a square field, bold numbers and one short opposing line. Place practical details outside the headline rhythm."
  },
  "Brutalist Spine 2": {
    identity: "A bound series someone can navigate by eye",
    typeDirection:
      "Set the issue name in a firm slab. Keep the spine text short enough to recognise in a stack.",
    imagery:
      "Use a binding seam, ink change or aligned crop to separate editions. Preserve the spine's position when imagery changes.",
    creativeRange:
      "A record shelf can expose catalogue numbers. An archive can expose years and the selected edition.",
    family: "poster",
    palette: "Warm Concrete",
    composition: "Organise a publication along a continuous identifying edge.",
    execution:
      "Repeat a narrow coloured spine and align the issue number with the next section. Keep the text block spacious."
  },
  "Calligraphic Atelier": {
    identity: "A composed identity with one personal gesture",
    typeDirection:
      "Balance upright fine capitals against a brief, legible handwritten accent. Keep ordinary captions in the reading face.",
    imagery:
      "Plan a single pen stroke from a real detail of the mark. Let it cross still space well away from the smallest type.",
    creativeRange: "A signature can close an invitation or identify the maker under an editioned print.",
    family: "editorial",
    palette: "Parchment Gold",
    composition: "Stage a restrained wordmark and one flowing signature.",
    execution:
      "Use an original path flourish sparingly as a divider. Keep the mark away from prices, controls and small copy."
  },
  "Centered Device Cascade": {
    identity: "A change of state shown in depth",
    typeDirection:
      "Build the title as a compact centred group with line lengths that follow the foreground device.",
    imagery:
      "Use precise, readable product states. Recede older states in scale and contrast, leaving the triggering action unobscured.",
    creativeRange: "Show a photo edit through three crops or show a receipt emerging from a completed order.",
    family: "scene",
    palette: "Prismatic White",
    composition: "Centre the main promise above a cascade of product states.",
    execution:
      "Use one foreground board-like frame in sharp detail. The smaller supporting states should reveal a transition."
  },
  "Centered Serif List": {
    identity: "An invitation followed by an orderly index",
    typeDirection:
      "Give the centred title room for ascenders and descenders. Put changing times and prices on steady baselines.",
    imagery:
      "Hold an image or a subtle refraction near one selected item. Keep the list readable without the image.",
    creativeRange:
      "An exhibition can preview the chosen work. A restaurant can unfold ingredients beneath the selected course.",
    family: "editorial",
    palette: "Heritage Warmth",
    composition: "Follow a centred title with a precisely ruled index.",
    execution:
      "Set dates in a narrow column. Align titles left and actions right within a common measure. Reserve a quiet gap before the first entry."
  },
  "Ceramic Console": {
    identity: "A tactile control panel made from one material",
    typeDirection:
      "Use a rounded practical voice for labels and stable numerals for settings. Baselines should follow the hardware.",
    imagery:
      "Study a bevel under diffuse side light. Cast short shadows at points of contact and keep engraved tracks consistent.",
    creativeRange:
      "Use a rotary dial for continuous gain or a bank of raised keys for discrete scene choices.",
    family: "tactile",
    palette: "Warm Concrete",
    composition: "Give the workspace the feel of one cast surface with inset tracks and raised controls.",
    execution:
      "Use one light direction. Recess inactive channels with a tone step. Raise only the selected handle or active key."
  },
  "Cinematic Alternating": {
    identity: "Atmosphere with a change of camera distance",
    typeDirection:
      "Use tall headlines over still regions. Let the close views carry quieter, more precise language.",
    imagery:
      "Plan a wide view, then isolate the detail that changes its meaning. Preserve time of day and light direction across the cut.",
    creativeRange:
      "Move from a theatre stage to a player's hands, or from a coastline to one sample under examination.",
    family: "scene",
    palette: "Deep Space Neon",
    composition: "Alternate a broad establishing view with tight views of the subject.",
    execution:
      "Repeat a distinctive contour in the closer view. Move labels between a fixed pair of reading edges to maintain continuity."
  },
  "Cinematic Device Column": {
    identity: "A product used in a specific setting",
    typeDirection:
      "Choose condensed type that fits the space beside the device. Keep labels aligned with the display's meaningful edges.",
    imagery:
      "Frame a clear screen against an environment that explains the task. Make the device edge a transition into practical content.",
    creativeRange:
      "A navigation app can connect landscape and route detail. A field recorder can connect a venue with its waveform.",
    family: "scene",
    palette: "Carbon Frost",
    composition: "Anchor one credible device or product view between a broad scene and a text column.",
    execution:
      "Let the device overlap the transition. Continue its selected item as a record below and avoid duplicating the whole device frame."
  },
  "Color Block Stack": {
    identity: "An argument built in planes of colour",
    typeDirection:
      "Use wide letters as part of the largest plane. Reduce weight sharply where the reader starts comparing details.",
    imagery:
      "Cut one recognisable silhouette across two fields. Carry the chosen colour into a later example with the same meaning.",
    creativeRange:
      "A menu can separate courses by colour. A comparison can reserve a change of colour for the decisive difference.",
    family: "poster",
    palette: "Bold Tangerine",
    composition: "Stack decisive solid fields with different typographic weights.",
    execution:
      "Assign one job to each colour plane. Let the most important plane occupy more space and share one alignment through every break."
  },
  "Dark Centered Platform": {
    identity: "A working surface held in a dark surround",
    typeDirection:
      "Give the active object or answer the clearest contrast. Keep technical labels short and verify their actual colour on the dark fill.",
    imagery:
      "Let a narrow streak or material change explain a source of light near the perimeter. Use an opaque centre for the product.",
    creativeRange:
      "A sequencer can revolve around a selected phrase. A studio site can open on one finished scene with controls below.",
    family: "atmosphere",
    palette: "Deep Space Neon",
    composition: "Put a complete working product at the centre of a low-light field.",
    execution:
      "Show a meaningful selection and result on an opaque, precise surface. Keep colour variation around the perimeter."
  },
  "Editorial Landscape Stack": {
    identity: "Reporting that connects a place to its people",
    typeDirection:
      "Pair a compact serif opening with a steady reading column. Keep place and time annotations close to their source.",
    imagery:
      "Choose an establishing image with a visible landmark. Repeat its position in a detail captured nearer the ground.",
    creativeRange:
      "A field dispatch can uncover a resident's story. A travel essay can trace one route down the page.",
    family: "editorial",
    palette: "Forest Sage",
    composition: "Let a landscape establish the setting before editorial columns take over.",
    execution:
      "Use a place name, a narrative line and a fine location index on aligned edges. Follow the wide scene with a detail at human scale."
  },
  "Editorial Scientific": {
    identity: "A specimen and a question worth examining",
    typeDirection:
      "Use a precise headline and generous explanatory text. Give figures just enough coded type to distinguish measurements.",
    imagery:
      "Frame specimens at known relative scales. Mark the observed difference with a thin leader, an actual unit and a source.",
    creativeRange:
      "A field guide can compare adjacent species. A lab notebook can place the same specimen before and after treatment.",
    family: "editorial",
    palette: "Fern Journal",
    composition: "Pair a specimen with small measurements and a considered reading column.",
    execution:
      "Use a scale bar and exact figure labels. Let one comparison isolate an observable feature and leave annotation space."
  },
  "Elegant Bento 2": {
    identity: "A softly organised collection with one centrepiece",
    typeDirection:
      "Use an expressive rounded title once. Keep prices, counts and secondary controls calmer and more widely separated.",
    imagery:
      "Put the largest item in a tailored crop. Smaller wells can carry texture, a different angle or a real alternative.",
    creativeRange:
      "A gift box can reveal individual contents. A booking page can use the same hierarchy for a room and its amenities.",
    family: "tactile",
    palette: "Lavender Mist",
    composition: "Use one prominent curved panel and smaller tonal insets around a shared subject.",
    execution:
      "Give the primary panel a much stronger silhouette. Use the secondary views to explain the same choice."
  },
  "Elegant Couture 4": {
    identity: "Luxury conveyed through proportion and restraint",
    typeDirection:
      "Give small capitals space to breathe and check hairlines against the background. Use simple text for sizes and fulfilment.",
    imagery:
      "Light an edge of fabric or the outline of a product so the rest recedes. Reserve a clear line for the collection name.",
    creativeRange:
      "A runway programme can organise looks by walk order. A collection page can dwell on drape and construction.",
    family: "editorial",
    palette: "Deep Space Neon",
    composition: "Let wide-set capitals and a fine line articulate one deep continuous field.",
    execution:
      "Keep one display line large, add restrained catalogue details at the edge, and keep the purchase or booking action clear."
  },
  "Elegant Editorial 1": {
    identity: "A publication with a confident editorial hierarchy",
    typeDirection:
      "Distinguish a deep serif masthead from small editorial metadata and a generous lead paragraph.",
    imagery:
      "Let a square plate meet a rule or column edge. Keep the caption attached when the article narrows.",
    creativeRange:
      "A magazine can open with a portrait and byline. A reading list can open with its featured title and excerpt.",
    family: "editorial",
    palette: "Minimal Ink",
    composition: "Give a strong publication title and masthead rule authority over a square sheet.",
    execution:
      "Use a broad lead column against a narrow contents strip. Make the byline and date a shared horizontal anchor."
  },
  "Elegant Serene 3": {
    identity: "A deliberate pause around a single form",
    typeDirection:
      "Keep embellished type to a short name. Use a quiet, open reading face for all supporting details.",
    imagery:
      "Let a balanced arrangement of light and shadow reveal the shape. Remove incidental objects that compete with its outline.",
    creativeRange:
      "A blossom can define a seasonal invitation. A sculptural vessel can define a product detail with provenance.",
    family: "editorial",
    palette: "Warm Linen",
    composition: "Give a single sculptural subject ceremonial space and a graceful title.",
    execution:
      "Introduce asymmetry with one curved edge, align the details precisely, and leave ordinary controls plain."
  },
  "Gradient Aurora 1": {
    identity: "A narrow source of light giving the field direction",
    typeDirection:
      "Set dark and light weights far enough apart to read in silhouette. Break the main line before the light reaches its peak.",
    imagery:
      "Treat the luminous strip as a horizon or reflection. Use an uninterrupted solid area for functional controls.",
    creativeRange:
      "Use a low arc to mark an event opening or let the light follow a measured signal through the next section.",
    family: "atmosphere",
    palette: "Violet Void",
    composition: "Place a bold declaration against a narrow band of light in a dark field.",
    execution:
      "Keep the most luminous area away from letters. Align the falloff with the main control or chart horizon."
  },
  "Gradient Bubble 2": {
    identity: "A bright cluster with a clear focal volume",
    typeDirection:
      "Follow the round silhouette with one substantial line, then make the body text relaxed and ordinary.",
    imagery:
      "Vary the size and overlap of a few volumes. Keep their light reflections consistent and allow one quiet edge for controls.",
    creativeRange:
      "A children's activity can show collected items. A visualisation can give each volume a measured area and a direct label.",
    family: "atmosphere",
    palette: "Lavender Mist",
    composition: "Frame a soft geometric subject with a slow colour transition at its edge.",
    execution:
      "Build one opaque cluster of circles at distinctly different scales. Keep gestures and labels on a stable solid plane."
  },
  "Gradient Editorial 5": {
    identity: "A typographic argument punctuated by chromatic emphasis",
    typeDirection:
      "Use the expression face for a pivotal word or phrase. Keep the reading measure stable before and after it.",
    imagery:
      "Choose a transition sampled from the subject and let it move along a baseline or a single crop. Preserve the letter counters.",
    creativeRange:
      "A review can emphasise a short verdict. A report can align the highlighted phrase with its supporting figure.",
    family: "editorial",
    palette: "Twilight Garden",
    composition: "Interrupt a disciplined editorial column with one chromatic phrase.",
    execution:
      "Contrast the scale and spacing of that phrase with the reading text. Complete the argument in a ruled evidence section."
  },
  "Gradient Halftone 3": {
    identity: "Ink density conveying a change of tone",
    typeDirection:
      "Set strong type against a calm band. Leave a clear margin where dots would close small counters.",
    imagery:
      "Use a controlled screen frequency, a consistent dot angle and a defined subject edge. Inspect the texture at export size.",
    creativeRange:
      "A gig poster can turn a portrait into two inks. A process diagram can vary the dots with the measured density.",
    family: "poster",
    palette: "Tangerine Orbit",
    composition: "Contrast firm lettering with an ordered two-ink texture.",
    execution:
      "Draw a small controlled dot field as a single bounded graphic. Let its density express real variation and keep small text on a solid colour."
  },
  "Gradient Haze 4": {
    identity: "A soft transition into a crisp working surface",
    typeDirection:
      "Let a rounded, weighty statement float in the open area and align ordinary copy to the inset below.",
    imagery:
      "Anchor the haze to the page edge and let the material clear as content becomes detailed. Check contrast across the transition.",
    creativeRange:
      "A weather report can resolve mist into local conditions. A journal can lead from a cover atmosphere into a reading column.",
    family: "atmosphere",
    palette: "Violet Bloom",
    composition: "Transition from a luminous opening to a clear sheet with a generous top curve.",
    execution:
      "Dissolve the wash before the form fields. Let the top edge define the change from introduction to action."
  },
  "Gradient Prompt Stack": {
    identity: "An invitation to make something and see the result",
    typeDirection:
      "Separate the question from the editable answer through weight and scale. Keep examples in the same rhythm as typed input.",
    imagery:
      "Let a colour field trace the active input area and repeat it sparingly in the result. Preserve a solid reading surface.",
    creativeRange:
      "A translator can show parallel phrases. A creative tool can show a short prompt and its first generated variation.",
    family: "atmosphere",
    palette: "Prismatic White",
    composition: "Focus a restrained wash of colour around a useful prompt or composer.",
    execution:
      "Show a realistic input and the result it changes. Keep the edit area opaque and put the send control in its natural reading path."
  },
  "Illustrated Ribbon Stack": {
    identity: "A guided journey through a changing scene",
    typeDirection:
      "Use a flexible display face that follows the turns. Keep stops and dates level and easy to compare.",
    imagery:
      "Direct a sequence of drawings or closely related photographs around a single continuous route. Let the ribbon pass behind a landmark.",
    creativeRange:
      "A walking tour can mark real stops. A lesson can let the same character pass through progressively harder tasks.",
    family: "playful",
    palette: "Solar Warmth",
    composition: "Thread a curved route through a sequence of expressive scenes.",
    execution:
      "Make the route change at real milestones. Use one silhouette across steps and put controls on a consistent baseline."
  },
  "Illustrated Warm": {
    identity: "An everyday gesture with a visible effect",
    typeDirection:
      "Give the invitation a smiling serif and the directions a plain voice. Avoid decorative copy on functional controls.",
    imagery:
      "Use one repeatable character or object with clear hand positions and a shared light source. Reserve small marks for a meaningful success.",
    creativeRange:
      "A seedling can visibly grow after watering. A lending app can show the book passing to a neighbour.",
    family: "playful",
    palette: "Warm Linen",
    composition: "Use an expressive gesture to communicate an action and its consequence.",
    execution:
      "Show a friendly object moving from unselected to collected or in progress to complete. Keep the gesture secondary to the choice."
  },
  "Inline Friendly": {
    identity: "A conversation that includes a picture",
    typeDirection:
      "Keep the sentence readable across an inline object. Use brief handwriting as a personal aside, with ordinary labels in the body face.",
    imagery:
      "Crop a face, gesture or object close to its outline. Scale it to the neighbouring letters and check the line at narrow widths.",
    creativeRange:
      "A group introduction can insert a portrait. A shop can put a particular product where the words name it.",
    family: "playful",
    palette: "Bold Tangerine",
    composition: "Break a direct conversational line with one human-scale gesture.",
    execution:
      "Replace a single word with an unmistakable object or underline it with a hand-shaped curve. Leave surrounding type unadorned."
  },
  "Minimalistic Atrium 5": {
    identity: "A gallery floor flanked by precise information",
    typeDirection:
      "Use firm open forms in the title and stable figures at the foot. Let the object interrupt the line of sight.",
    imagery:
      "Keep one expansive display plane with a visible contact point or horizon. Tie each detail below to a feature above.",
    creativeRange:
      "An exhibition can place a single work above its catalogue entry. A product view can reveal the selected finish above its specs.",
    family: "grid",
    palette: "Warm Concrete",
    composition: "Open a broad work area between a precise header and a line-based ledger.",
    execution:
      "Align the physical or geometric subject above the column that records its measurement. Keep edges clean and remove extra containers."
  },
  "Minimalistic Hairline 3": {
    identity: "A quiet reading surface organised by fine structure",
    typeDirection:
      "Prefer a moderate headline weight at a generous size. Use heavier text selectively for small labels that require emphasis.",
    imagery:
      "Place the rule on a crisp edge and keep neighbouring fragments on one baseline. Remove repeated edges around related items.",
    creativeRange:
      "An index can pair names with a restrained date column. A gallery can suspend a large work between two caption rules.",
    family: "grid",
    palette: "Minimal Ink",
    composition: "Use hairlines to hold together large, quiet typography and small facts.",
    execution:
      "Establish an uninterrupted rule and one long reading edge. Group with whitespace instead of nested frames."
  },
  "Minimalistic Monolith 6": {
    identity: "A human explanation on the same sheet as machine readings",
    typeDirection:
      "Set the finding in a heavy natural-width face. Use lighter prose beneath it. Keep machine annotations brief and aligned with what they describe.",
    imagery:
      "Construct an isometric assembly or a measured trace from the actual parts. Place units on its axes. Give a value prominence when it changes a decision.",
    creativeRange:
      "A catalogue can expose the mechanism behind one specification. A runtime trace can expand a single event beside its consequence.",
    family: "technical",
    palette: "Minimal Ink",
    composition: "Build a continuous technical sheet with a second voice for machine data.",
    execution:
      "Pair a strong human-readable finding with a narrow stream of identifiers. Align log times to one shared axis."
  },
  "Minimalistic Mosaic 4": {
    identity: "A coherent picture assembled from unequal pieces",
    typeDirection:
      "Make the display type carry across the widest tile. Keep secondary captions on a shared baseline.",
    imagery:
      "Divide one scene into tightly joined crops or compare separate views with a common scale. Watch seams where points of interest meet.",
    creativeRange:
      "A studio feature can combine a room and its fixtures. A research board can combine overview, sample and annotation.",
    family: "grid",
    palette: "Carbon Frost",
    composition: "Set unequal neighbouring planes into a narrow continuous grid.",
    execution:
      "Let one area span most of the row and make the smaller blocks support the same finding. Keep gutters quieter than labels."
  },
  "Minimalistic Panel 2": {
    identity: "One focused task on an open ground",
    typeDirection:
      "Use a short, sturdy title with a quieter action label. Put technical context in a small annotation beside the thing it qualifies.",
    imagery:
      "Use the boundary of the work area to explain scope. Let a zoomed object or editable record occupy the available space.",
    creativeRange:
      "A crop editor can give the subject room to move. A billing page can lay out a single itemised invoice.",
    family: "tactile",
    palette: "Onyx Peach",
    composition: "Use a generous working panel, bold heading and compact contextual details.",
    execution:
      "Set a single clear workspace against a soft ground. Keep supporting controls close and align metadata on its outer edge."
  },
  "Minimalistic Swiss 7": {
    identity: "A measured asymmetry built on type and space",
    typeDirection:
      "Pair tightly aligned heavy titles with open body copy. Use the narrow column for orientation and the wide one for detail.",
    imagery:
      "Cut a single photograph to the grid or use an exact geometric study. Let white space express the importance of the chosen point.",
    creativeRange:
      "A timetable can exaggerate one departure. A gallery page can push a single sculpture across an otherwise strict column.",
    family: "grid",
    palette: "Bold Tangerine",
    composition: "Use asymmetric columns, square corners and generous deliberate intervals.",
    execution:
      "Pick a strong vertical cut such as 3:7. Align the title and working evidence across it. Use a single accent to signal action."
  },
  "Modular Bento Showcase": {
    identity: "One product observed at different levels of detail",
    typeDirection:
      "Use expressive titles for the lead object and a restrained sans for small comparisons. Align similar labels across modules.",
    imagery:
      "Frame the product, its working detail and its finished result in different proportions. Repeat a visual feature to connect them.",
    creativeRange:
      "A camera comparison can reveal body, lens and sample. A workspace tour can move from overview to one edited item.",
    family: "grid",
    palette: "Prismatic White",
    composition: "Demonstrate a complex product with modules of unequal scale.",
    execution:
      "Give each region a concrete example of a capability. Use a large operating view plus evidence, avoiding repeated icon-heading-copy boxes."
  },
  "Monumental Editorial": {
    identity: "Letterforms sharing a silhouette with the subject",
    typeDirection:
      "Condense a few important words until the headline has a distinctive shape. Keep each word recoverable through an overlap.",
    imagery:
      "Choose a portrait, interior or object with an edge that meets the type deliberately. Inspect the occlusion at real size.",
    creativeRange:
      "A profile can set a name behind a shoulder. A hotel can use a doorway as the opening inside a title.",
    family: "poster",
    palette: "Minimal Ink",
    composition: "Make monumental lettering meet the silhouette of the subject.",
    execution:
      "Break a display line along a distinctive contour. Check the edge for near collisions and keep the smaller reading text intact."
  },
  "Narrative Illustrated": {
    identity: "A story whose scenes reveal a task",
    typeDirection:
      "Use the display face to mark a turn in the story. Let captions read like a person describing what happens next.",
    imagery:
      "Establish the cast, location and light first. Change one event at a time and preserve identifying details from scene to scene.",
    creativeRange:
      "A map can show the same guide at every landmark. A training sequence can show the consequence of each choice.",
    family: "playful",
    palette: "Forest Sage",
    composition: "Let one scene unfold through specific people, locations and activities.",
    execution:
      "Carry an identifiable object from a wide view into the selected detail. Use the sequence to reveal a practical next action."
  },
  "Optical Glass": {
    identity: "Depth communicated by what a lens reveals",
    typeDirection:
      "Use clear strokes and a steady reading weight. Keep important labels out of the brightest reflections.",
    imagery:
      "Place the lens over actual contrasting content. Check refraction, a small edge highlight and a legible undistorted region.",
    creativeRange:
      "A magnifier can reveal a print texture. A layered map can reveal what lies beneath the selected region.",
    family: "atmosphere",
    palette: "Carbon Frost",
    composition: "Set a translucent edge around a sharply defined object or operation.",
    execution:
      "Layer translucent fills and a fine bright rim only where an overlap explains depth. Keep reading panels opaque enough for small labels."
  },
  Playful: {
    identity: "An oversized object that rewards action",
    typeDirection:
      "Save the widest, heaviest type for short phrases. Keep the next step quick to read even beside a flamboyant form.",
    imagery:
      "Show a soft material under one bright highlight and give it a recognisable change of shape in the next state.",
    creativeRange:
      "A stamp can land on a collected achievement. A toy can visibly assemble as its parts are chosen.",
    family: "playful",
    palette: "Rose Charcoal",
    composition: "Pair one inflated, glossy focal shape with matter-of-fact controls.",
    execution:
      "Use a highlight, a deliberate overlap and a strong silhouette once. Keep tap targets predictable and navigation still."
  },
  "Post Internet Archive": {
    identity: "An unruly collection with a dependable index",
    typeDirection:
      "Use tall compact display type for the archive and a screen-like face for short record codes only.",
    imagery:
      "Preserve the distinctive aspect ratios and dates of real fragments. Use a shared edge or scale to expose their relationship.",
    creativeRange:
      "A digital exhibition can juxtapose saved pages. A music catalogue can organise sleeves by release and surface a selected recording.",
    family: "poster",
    palette: "Minimal Ink",
    composition: "Make a collection of dated fragments readable under a huge index.",
    execution:
      "Vary the scale of authentic records and place a compact filter strip on the common grid. Preserve authorship, date and source order."
  },
  "Prismatic Cinema": {
    identity: "A single subject seen through changing light",
    typeDirection:
      "Give expressive serif letters a quiet backdrop and place credits on a stable horizontal edge.",
    imagery:
      "Split the outer frame into refracted views at a consistent angle. Protect an undistorted focal feature that identifies the subject.",
    creativeRange:
      "Use the facets to suggest movement in a film title or show changes of finish in a material study.",
    family: "scene",
    palette: "Violet Void",
    composition: "Refract one view into narrow spectral sections while preserving a clear focal area.",
    execution:
      "Break the outer edges into tinted facets. Keep the centre undistorted and connect the story to one detail in the next view."
  },
  "Product Data Grid": {
    identity: "A choice made directly against the product",
    typeDirection:
      "Pair a forceful condensed identifier with aligned technical values and plain units. Avoid repeating the name in every row.",
    imagery:
      "Light variants consistently at the same scale. Match leaders or columns to the part each specification describes.",
    creativeRange:
      "A parts catalogue can align compatible sizes. A comparison can show an option changing the silhouette and the price.",
    family: "grid",
    palette: "Carbon Frost",
    composition: "Let a product and its data line up on the same identifying axis.",
    execution:
      "Place a dimension, option or active record alongside its consequence. Keep units and values aligned across variants."
  },
  "Product Demo": {
    identity: "A working example that proves the claim",
    typeDirection:
      "Give the outcome priority through size and a clear change in weight. Leave commands and literal values in their own reading rhythm.",
    imagery:
      "Draw a real product state in editable layers. Show the input, intermediate change and result using the same example.",
    creativeRange:
      "A filter can isolate a specific record. A design tool can turn a selected source into a visibly edited object.",
    family: "grid",
    palette: "Electric Cobalt",
    composition: "Use an actual working sequence as the main visual argument.",
    execution:
      "Open on a meaningful intermediate state. Put the next action within reach and carry its result to a second, visibly changed state."
  },
  "Saturated Code Bridge": {
    identity: "A strong colour leading into an exact example",
    typeDirection:
      "Use one bold statement, keep syntax legible and limit pixel lettering to very short labels.",
    imagery:
      "Let a real command, pixel drawing or rendered output cross the colour boundary. Make the example reproducible down to its punctuation.",
    creativeRange:
      "A package can turn an import statement into a result. A graphics library can pair a parameter change with its output.",
    family: "poster",
    palette: "Electric Cobalt",
    composition: "Bridge a saturated title field and a precise technical work surface.",
    execution:
      "Overlap the edge with one real example. Echo the same value in the input, output and annotation, with restrained mono text."
  },
  "Soft Bento": {
    identity: "A grouped surface with a clear place to start",
    typeDirection:
      "Use broad friendly headings and quiet small labels. Keep values aligned when several controls share a row.",
    imagery:
      "Nest curves consistently with their padding. Use smaller views to show the effect of the primary action on the same object.",
    creativeRange:
      "A planning view can place one day's agenda beside its route. A shop can connect a chosen finish with its delivery options.",
    family: "tactile",
    palette: "Lavender Cream",
    composition: "Organise an inviting group of soft surfaces around one dominant activity.",
    execution:
      "Use one broad active view and subordinate supporting panels. Match corner curves and align records across boundaries."
  },
  "Spatial Plus": {
    identity: "A field of reference points around a single subject",
    typeDirection:
      "Let the largest text align to a meaningful intersection. Make small coordinates subordinate to the image.",
    imagery:
      "Position registration marks using actual image bounds and points of interest. Keep one long uninterrupted sightline.",
    creativeRange:
      "A portrait series can align eyes across a spread. A landscape survey can reveal the same point in different seasons.",
    family: "editorial",
    palette: "Minimal Ink",
    composition: "Use a repeated registration mark to locate evidence on an open canvas.",
    execution:
      "Put the small mark on actual alignment intersections. Offset one large title and let the subject occupy the remaining space."
  },
  "Split Inverse Showcase": {
    identity: "A comparison held across one tonal break",
    typeDirection:
      "Set the principal statement and the selected result on compatible baselines. Recheck small strokes on the inverse field.",
    imagery:
      "Allow a subject or line of evidence to extend across the break. Reassign text and control colours on each side.",
    creativeRange:
      "A photo tool can compare exposure states. A developer guide can place a proposed input next to an exact response.",
    family: "grid",
    palette: "Deep Space Neon",
    composition: "Split the promise and its demonstration into light and dark regions.",
    execution:
      "Share a baseline or object across the transition. Invert foreground roles with the surface and let the working side occupy more width."
  },
  "Swiss Type Atlas": {
    identity: "An indexed field of typographic evidence",
    typeDirection:
      "Use a heavy entry title and a plain reading column. Give identifiers and measured values an aligned mono rail.",
    imagery:
      "Show several views at a common scale before enlarging one significant feature. Use the margin to identify its source.",
    creativeRange:
      "A type specimen can align glyphs by baseline. A city atlas can align the same journey at several scales.",
    family: "grid",
    palette: "Tangerine Orbit",
    composition: "Make typographic scale carry a precise atlas of evidence.",
    execution:
      "Use a narrow index, large measured states and a shared baseline. Allow one deliberate exception at the most informative feature."
  },
  "Technical Blueprint 2": {
    identity: "An engineering drawing with one inspectable answer",
    typeDirection:
      "Let a tall instrument numeral lead where the result is consequential. Put compact unit labels on a common baseline.",
    imagery:
      "Project reference lines from real geometry. Keep an outer dimension clear of moving parts and compute tick positions from a shared origin.",
    creativeRange:
      "A calibration chart can expose a deviation. A fabrication sheet can enlarge the joint that sets a tolerance.",
    family: "technical",
    palette: "Electric Cobalt",
    composition: "Draw a single-ink instrument sheet around one large operating figure.",
    execution:
      "Use fine local axes, mono units and an oversized answer. Give tick intervals a mathematical relationship to the range."
  },
  "Technical Console 1": {
    identity: "A control tied directly to the object it affects",
    typeDirection:
      "Set the channel name in a practical display face and separate stable labels from changing readings.",
    imagery:
      "Draw the signal or selected object first, then align the actuator and its feedback to the same coordinate. Keep the inactive state visible.",
    creativeRange:
      "A sound desk can connect a cue to its waveform. A fleet console can connect an alert to the exact machine.",
    family: "technical",
    palette: "Carbon Frost",
    composition: "Connect a selected object, an adjustable quantity and its current reading.",
    execution:
      "Place the control and reading next to the affected object on the same axis. Spend signal colour on this relationship only."
  },
  "Technical Dispatch 3": {
    identity: "Records whose order tells the story",
    typeDirection:
      "Use fixed-width type for the compact event stream. Separate subject, time and outcome through weight and indents.",
    imagery:
      "Draw a continuous time spine with markers for actual gaps. Let an expanded event retain its position among nearby records.",
    creativeRange:
      "An incident review can expose response time. A logistics board can show a package handing off between depots.",
    family: "technical",
    palette: "Minimal Ink",
    composition: "Align documentary records and authoritative readouts along a time spine.",
    execution:
      "Use a mono time column, concise verb, source and outcome. Expand one event in context and align its details with the sequence."
  },
  "Technical Phosphor 4": {
    identity: "One decisive trace on a dark instrument",
    typeDirection:
      "Use the display face for a short channel identifier, a quiet mono for ticks and explicit units on changing values.",
    imagery:
      "Derive the trace from samples and keep the cursor on its point. Give the signal enough contrast to read at thumbnail size.",
    creativeRange:
      "A scope can isolate a pulse. A monitoring view can align a threshold breach with its cause on a shared time axis.",
    family: "technical",
    palette: "Terminal Green",
    composition: "Use a high-contrast instrument face with a narrow luminous signal.",
    execution:
      "Promote the selected trace against an inverse ground. Keep labels legible, the grid faint and the status explicit without glow."
  },
  "Technical Terminal 5": {
    identity: "A command surface with an observable outcome",
    typeDirection:
      "Let the command and its response form one compact block. Use an ordinary sans for help and recovery.",
    imagery:
      "Keep crisp edges around active panes. Restrict highlighting to the cursor, a changed line or an actionable failure.",
    creativeRange:
      "A build log can expand the failed step. A query tool can place the returned record directly below its expression.",
    family: "technical",
    palette: "Deep Space Neon",
    composition: "Organise a terminal into opaque square work areas split by precise seams.",
    execution:
      "Use a compact command strip, a single main area and time-stamped feedback. Accent the cursor or active run only."
  },
  "Visual Cinematic 1": {
    identity: "A world introduced in one expansive view",
    typeDirection:
      "Give the opening line enough weight for the image. Move credits and practical details onto quiet regions.",
    imagery:
      "Plan the lens, time of day and foreground before cropping. Pull the viewer closer to one feature in the following section.",
    creativeRange:
      "A feature story can return to the location through a portrait. An expedition can narrow from a horizon to the day's route.",
    family: "scene",
    palette: "Deep Space Neon",
    composition: "Use an uninterrupted setting and broad title with small, widely spaced cues.",
    execution:
      "Show the complete situation before a closer detail. Reserve a low-detail region for the title and anchor navigation to one edge."
  },
  "Visual Editorial 2": {
    identity: "A sequence of pictures paced like a printed feature",
    typeDirection:
      "Give the display serif space at the page edge. Keep captions consistent as image scale changes.",
    imagery:
      "Use a margin or plate edge as a recurring registration point. Let one image break the pattern where the story turns.",
    creativeRange:
      "A museum can alternate installation views and fine details. A recipe can move from ingredients to a single cut surface.",
    family: "editorial",
    palette: "Heritage Warmth",
    composition: "Arrange a generous gallery of mounted specimens with expressive titles.",
    execution:
      "Use a consistent caption rail, catalogue number and a single enlarged feature that breaks the ordinary plate size."
  },
  "Visual Soft 3": {
    identity: "A friendly invitation framed by gentle contours",
    typeDirection:
      "Keep open letterforms generous at the title and legible in controls. Use weight to establish hierarchy before adding colour.",
    imagery:
      "Pair a carefully inset photograph or drawing with a broad curved edge. Leave the active subject unobstructed by controls.",
    creativeRange:
      "A care service can show a recognisable next visit. A learning screen can pair a single illustrated prompt with its answer.",
    family: "tactile",
    palette: "Lavender Cream",
    composition: "Set inset subjects and large rounded controls within a friendly rhythm.",
    execution:
      "Use a comfortable reading width, broad breathing space around the subject and one evident next action within thumb reach."
  },
  "Warm Precision": {
    identity: "An exact claim made tangible",
    typeDirection:
      "Try a large regular-weight phrase above the evidence. Give measurements equal spacing and specify the unit once per group.",
    imagery:
      "Use a close crop in natural light showing grain, thickness or finish. Align the annotation to the feature it measures.",
    creativeRange:
      "A furniture maker can demonstrate a joint. A tasting guide can connect a specific process to the resulting texture.",
    family: "editorial",
    palette: "Warm Concrete",
    composition: "Place a verifiable claim beside a close material or measurement detail.",
    execution:
      "Make a scale, sample or comparison inspectable and support it with a concise source. Reserve warm tones for the physical subject."
  },
  "Zigzag Bold Split": {
    identity: "An alternating rhythm that advances the story",
    typeDirection:
      "Use narrow heavy headings with deliberate line endings and a quieter reading face. Preserve an easy top-to-bottom path on phones.",
    imagery:
      "Choose images with directional gestures. Reverse the focal side when the point of view changes and let a detail link adjacent passages.",
    creativeRange:
      "A training guide can alternate coach and participant. A tour can alternate the destination with what someone does there.",
    family: "poster",
    palette: "Tangerine Orbit",
    composition: "Alternate the leading side of an emphatic title and its evidence.",
    execution:
      "Keep the vertical rhythm and gutters steady as the subject changes sides. End the zigzag on an unambiguous decision."
  }
} satisfies Record<keyof typeof presets, Direction>;

// A small set of contrasting compositions fits alongside the full list of
// lookup keys. Round-robin choices keep a second surface in the brief visible.
const suggestions: Record<Topic, (keyof typeof directions)[]> = {
  "new-design": ["Product Demo", "Editorial Scientific", "Technical Console 1", "Narrative Illustrated"],
  "web-app": ["Technical Console 1", "Minimalistic Atrium 5", "Product Data Grid", "Ceramic Console"],
  "mobile-app": ["Visual Soft 3", "Minimalistic Panel 2", "Illustrated Warm", "Product Demo"],
  "design-system": ["Minimalistic Swiss 7", "Swiss Type Atlas", "Product Data Grid", "Ceramic Console"],
  components: ["Ceramic Console", "Minimalistic Panel 2", "Technical Console 1", "Inline Friendly"],
  table: ["Technical Dispatch 3", "Product Data Grid", "Minimalistic Hairline 3", "Post Internet Archive"],
  charts: ["Technical Phosphor 4", "Technical Blueprint 2", "Editorial Scientific", "Warm Precision"],
  "landing-page": ["Product Demo", "Cinematic Alternating", "Artisan Editorial", "Split Inverse Showcase"],
  composition: ["Annotated Lookbook", "Aerial Gravitas", "Spatial Plus", "Monumental Editorial"],
  logo: ["Calligraphic Atelier", "Minimalistic Swiss 7", "Playful", "Spatial Plus"],
  slides: ["Brutalist Poster 4", "Annotated Lookbook", "Zigzag Bold Split", "Swiss Type Atlas"],
  responsive: ["Minimalistic Panel 2", "Product Demo", "Centered Serif List", "Visual Soft 3"]
};

function shortlist(topics: Topic[] = ["new-design"]) {
  const choices = topics.map((topic) => suggestions[topic]);
  const names = new Set(choices[0].flatMap((_, i) => choices.map((list) => list[i])));
  return [...names].slice(0, 4).map((name) => ({ name, composition: directions[name].composition }));
}

const defaultGuides: Record<Direction["family"], Topic[]> = {
  technical: ["web-app", "charts"],
  grid: ["web-app"],
  tactile: ["components"],
  editorial: ["composition"],
  poster: ["composition"],
  scene: ["composition"],
  atmosphere: ["composition"],
  playful: ["composition"]
};

function lookup<T extends string>(catalog: Record<T, unknown>, name: string): T | undefined {
  const key = name.trim().toLowerCase();
  for (const candidate in catalog)
    if (Object.hasOwn(catalog, candidate) && candidate.toLowerCase() === key) return candidate;
}

function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, factor, index) => {
    const value = parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    return sum + factor * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
}

// Some secondary surfaces are dark even in an otherwise light palette.
function readable(background: string, preferred?: string) {
  const bg = luminance(background) + 0.05;
  if (preferred) {
    const fg = luminance(preferred) + 0.05;
    if (Math.max(bg, fg) / Math.min(bg, fg) >= 4.5) return preferred;
  }
  return bg * bg >= 1.05 * 0.05 ? "#000000" : "#FFFFFF";
}

function colors(name: keyof typeof palettes) {
  const [surface, subtle, inverse, ink, secondary, inverseInk, accent, border] = palettes[name];
  const extra = accents[name];
  const muted = readable(surface, secondary) === secondary ? secondary : ink;
  // The inverse surface can be the accent itself. Find a field on which
  // the selected trace and the associated reading both stay legible.
  const stage = [inverse, surface].find((bg) => readable(bg, accent) === accent) ?? readable(accent);
  return {
    name,
    surface,
    subtle,
    inverse,
    ink,
    muted,
    onSubtle: readable(subtle, ink),
    onInverse: readable(inverse, inverseInk),
    stage,
    onStage: readable(stage, stage === surface ? ink : inverseInk),
    accent,
    ...(extra
      ? { accentSecondary: extra[0], ...(extra.length > 1 ? { accentTertiary: extra[1] } : {}) }
      : {}),
    onAccent: readable(accent),
    border
  };
}

type Role = keyof StylePreset["fonts"];
type Face = StylePreset["fonts"]["body"];

function typeSpec([fontFamily, fontWeight]: Face, fontSize: number, leading: number) {
  return { fontFamily, fontWeight, fontSize, lineHeight: Math.ceil(fontSize * leading) };
}

function styleOptions(preset: StylePreset, params: Record<string, string> = {}) {
  const choices = {
    colorPalette: Object.keys(palettes),
    ...(preset.radii.length ? { roundness: ["Basic Roundness"] } : {}),
    ...(preset.depth ? { elevation: Object.keys(elevations).filter((k) => k !== "Flat") } : {}),
    ...(preset.imagery ? { decorativeImagery: preset.imagery } : {}),
    fontRoles: Object.keys(preset.fonts),
    fonts: styleFonts
  };
  const selected: Record<string, string> = {};
  const ignored: string[] = [];
  const fonts = { ...preset.fonts };
  let palette: keyof typeof palettes | undefined;
  let elevation: keyof typeof elevations | undefined;
  let imagery: keyof typeof imageDirections | undefined;
  for (const [key, raw] of Object.entries(params)) {
    const value = raw.trim().toLowerCase();
    if (key === "colorPalette") {
      palette = lookup(palettes, value);
      if (palette) continue;
    } else if (key === "elevation" && preset.depth) {
      const depth = lookup(elevations, value);
      if (depth && depth !== "Flat") {
        elevation = depth;
        selected.elevation = depth;
        continue;
      }
    } else if (key === "decorativeImagery") {
      imagery = choices.decorativeImagery?.find((v) => v.toLowerCase() === value);
      if (imagery) {
        selected[key] = imagery;
        continue;
      }
    } else if (key === "roundness") {
      const option = choices.roundness?.find((v) => v.toLowerCase() === value);
      if (option) {
        selected[key] = option;
        continue;
      }
    } else if (Object.hasOwn(fonts, key)) {
      const role = key as Role;
      const family = styleFonts.find((v) => v.toLowerCase() === value);
      if (family) {
        const weight = fonts[role]?.[1] ?? 400;
        fonts[role] = [family, weight];
        selected[role] = family;
        continue;
      }
    }
    if (ignored.length < 8) ignored.push(key.slice(0, 50));
  }
  return {
    choices,
    palette,
    elevation,
    fonts,
    selected,
    ignored,
    imagery,
    radii: preset.radii,
    depth: preset.depth
  };
}

export function prototypeStyle(request: {
  style?: string;
  topics?: Topic[];
  palette?: string;
  params?: Record<string, string>;
}) {
  const { style, topics } = request;
  if (!style) {
    const styles = Object.entries(directions).map(([name, entry]) => ({
      name,
      composition: entry.composition
    }));
    return {
      styles,
      recommendations: shortlist(topics?.length ? topics : undefined),
      palettes: Object.keys(palettes),
      elevations: Object.keys(elevations),
      ...(topics?.length ? { guides: designGuides([...new Set<Topic>(["new-design", ...topics])]) } : {}),
      next: "Use design_style({name, palette, topics}) for a visual direction."
    };
  }
  const name = lookup(directions, style);
  if (!name) throw new Error(`Unknown style "${style}". Call design_style({}) to list directions.`);
  const entry = directions[name];
  const palette = request.palette === undefined ? entry.palette : lookup(palettes, request.palette);
  if (!palette) throw new Error(`Unknown palette. Choose from ${Object.keys(palettes).join(", ")}.`);
  const scale = families[entry.family];
  const options = styleOptions(presets[name], request.params);
  const depth = options.depth && options.depth !== "none" ? options.depth : undefined;
  const elevation =
    options.elevation ?? (depth ? (scale.elevation === "Flat" ? "Gentle Lift" : scale.elevation) : "Flat");
  const explicit = topics?.filter((t) => t !== "new-design") ?? [];
  const guides = designGuides(["new-design", ...(explicit.length ? explicit : defaultGuides[entry.family])]);
  const mobile = topics?.includes("mobile-app");
  const compact = entry.family === "technical";
  const reading =
    mobile || topics?.some((t) => t === "landing-page" || t === "composition") ? 17 : compact ? 15 : 16;
  const display = mobile ? Math.min(40, scale.display) : Math.max(scale.display, reading * 3);
  const {
    headings,
    body,
    captions = options.fonts.body,
    data = options.fonts.body,
    expression
  } = options.fonts;
  const heading = (size: number) => typeSpec(headings, size, 1.1);
  return {
    name,
    family: entry.family,
    identity: entry.identity,
    composition: entry.composition,
    execution: entry.execution,
    typeDirection: entry.typeDirection,
    imagery: options.imagery ? imageDirections[options.imagery] : entry.imagery,
    creativeRange: entry.creativeRange,
    treatment: treatments[entry.family],
    designQuality: {
      hierarchy:
        "Give the subject enough space to inspect. At a distance the first impression should still belong to this particular subject. Check type, annotations and the selected action close up.",
      platform:
        "Choose the opening for the audience and medium. Let a later view develop the main idea through a closer study, decision or changed state. Recompose for other widths.",
      editing:
        "Keep supplied facts, assets and brand choices. Put type, controls and accurate diagrams on editable layers. Plan related images with coherent light, viewpoint and crop.",
      colorRelationships:
        "Treat these swatches as optional. Sample the subject or use brand colours. Check text on every actual fill, including selection, images and gradients. Keep colour roles stable when a region inverts."
    },
    guides,
    options: options.choices,
    params: { colorPalette: options.palette ?? palette, ...options.selected },
    ...(options.ignored.length ? { ignoredParams: options.ignored } : {}),
    colors: colors(options.palette ?? palette),
    typography: {
      heading: heading(display),
      section: heading(Math.round(display * 0.62)),
      body: typeSpec(body, reading, 1.5),
      caption: typeSpec(captions, 13, 1.4),
      label: typeSpec(body, 14, 1.4),
      readout: typeSpec(
        compact && !options.selected.data ? ["IBM Plex Mono", 600] : data,
        mobile ? 28 : 36,
        1.2
      ),
      data: typeSpec(data, compact ? 14 : 16, 1.45),
      ...(expression ? { expression: typeSpec(expression, display, 1.1) } : {})
    },
    fontLoading:
      "Inter, IBM Plex Mono, Space Grotesk and Chakra Petch are bundled. For another face use LoadFont(family,'google',weight) online before measuring or supply a local font file. Verify weights and fallback, especially for mixed scripts.",
    spacing: {
      within: 8,
      group: compact ? 12 : 16,
      section: mobile ? 20 : scale.gap,
      edge: mobile ? 20 : scale.gap * 1.5
    },
    ...(options.radii.length ? { radii: options.radii } : {}),
    radius: options.radii.find((v) => v === scale.radius) ?? options.radii.at(0) ?? scale.radius,
    elevation,
    shadow: elevations[elevation],
    ...(elevation !== "Flat" ? { shadowLayers: shadowLayers[elevation][depth ?? "sm"] } : {}),
    library: scale.library,
    usage:
      "Compose freely. Sizes, spacing and colours are adjustable starting points. Match the content and medium. Pair ink with surface, onInverse with inverse, onAccent with accent and onStage with stage. Use lineHeightPx for pixel values. Query design_help for individual drawing examples."
  };
}
