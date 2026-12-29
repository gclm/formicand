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

const elevations = {
  "Gentle Lift": { x: 0, y: 6, blur: 16, color: "#0000000d" },
  "Sharp Depth": { x: 0, y: 3, blur: 20, color: "#00000012" },
  "Soft Cloud": { x: 0, y: 4, blur: 12, color: "#0000000a" },
  "Soft Lift": { x: 0, y: 1, blur: 3, color: "#00000008" },
  Flat: false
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
}

const directions = {
  "Aerial Gravitas": {
    family: "scene",
    palette: "Forest Sage",
    composition: "Let a bird's-eye map carry the scale. Align the main title with its horizon.",
    execution: "Make a selected location expand into a close view. Reuse the same contour and scale marks."
  },
  "Anchored Ribbon Grid": {
    family: "grid",
    palette: "Prismatic White",
    composition: "Bend a continuous band around a strict column grid.",
    execution:
      "Trace an actual route between milestones. Keep the band behind the reading edge and reset the grid at each turn."
  },
  "Annotated Lookbook": {
    family: "editorial",
    palette: "Warm Concrete",
    composition: "Show the original, a marked intervention and its result in sequence.",
    execution:
      "Use a fixed image or diagram scale, a narrow annotation rail and stable figure numbers so changes are legible."
  },
  "Artisan Editorial": {
    family: "editorial",
    palette: "Heritage Warmth",
    composition: "Pair a large crafted specimen with a maker's note and close inspection.",
    execution:
      "Make the process legible through material samples, a tool profile or measured steps. Keep prices and provenance on a quiet edge."
  },
  "Blueprint Technical": {
    family: "technical",
    palette: "Electric Cobalt",
    composition: "Base the screen on a measured construction drawing with a boxed callout.",
    execution:
      "Construct a local coordinate grid, dimension marks and a single enlarged working measurement. Connect only evidence that belongs together."
  },
  "Brutalist Console 3": {
    family: "poster",
    palette: "Tangerine Orbit",
    composition: "Combine industrial station lettering with tightly aligned operating labels.",
    execution:
      "Build a heavy status strip, an open working area and a ruled command rail. Keep instructions in a readable face."
  },
  "Brutalist Editorial 1": {
    family: "poster",
    palette: "Minimal Ink",
    composition: "Make an uninterrupted news sheet with a block masthead and flush evidence.",
    execution:
      "Run a rule from headline to edge. Use small record codes and let one oversized fact break the columns."
  },
  "Brutalist Lattice 5": {
    family: "poster",
    palette: "Solar Warmth",
    composition: "Let a contrasting foundation show through a lattice of flat cells.",
    execution:
      "Set a common dark parent fill and a consistent 2 px gap. Merge cells visually where the subject needs room."
  },
  "Brutalist Poster 4": {
    family: "poster",
    palette: "Bold Tangerine",
    composition: "Give a terse numbered statement the mass of a street poster.",
    execution:
      "Use a square field, bold numbers and one short opposing line. Place practical details outside the headline rhythm."
  },
  "Brutalist Spine 2": {
    family: "poster",
    palette: "Warm Concrete",
    composition: "Organise a publication along a continuous identifying edge.",
    execution:
      "Repeat a narrow coloured spine and align the issue number with the next section. Keep the text block spacious."
  },
  "Calligraphic Atelier": {
    family: "editorial",
    palette: "Parchment Gold",
    composition: "Stage a restrained wordmark and one flowing signature.",
    execution:
      "Use an original path flourish sparingly as a divider. Keep the mark away from prices, controls and small copy."
  },
  "Centered Device Cascade": {
    family: "scene",
    palette: "Prismatic White",
    composition: "Centre the main promise above a cascade of product states.",
    execution:
      "Use one foreground board-like frame in sharp detail. The smaller supporting states should reveal a transition."
  },
  "Centered Serif List": {
    family: "editorial",
    palette: "Heritage Warmth",
    composition: "Follow a centred title with a precisely ruled index.",
    execution:
      "Set dates in a narrow column. Align titles left and actions right within a common measure. Reserve a quiet gap before the first entry."
  },
  "Ceramic Console": {
    family: "tactile",
    palette: "Warm Concrete",
    composition: "Give the workspace the feel of one cast surface with inset tracks and raised controls.",
    execution:
      "Use one light direction. Recess inactive channels with a tone step. Raise only the selected handle or active key."
  },
  "Cinematic Alternating": {
    family: "scene",
    palette: "Deep Space Neon",
    composition: "Alternate a broad establishing view with tight views of the subject.",
    execution:
      "Repeat a distinctive contour in the closer view. Move labels between a fixed pair of reading edges to maintain continuity."
  },
  "Cinematic Device Column": {
    family: "scene",
    palette: "Carbon Frost",
    composition: "Anchor one credible device or product view between a broad scene and a text column.",
    execution:
      "Let the device overlap the transition. Continue its selected item as a record below and avoid duplicating the whole device frame."
  },
  "Color Block Stack": {
    family: "poster",
    palette: "Bold Tangerine",
    composition: "Stack decisive solid fields with different typographic weights.",
    execution:
      "Assign one job to each colour plane. Let the most important plane occupy more space and share one alignment through every break."
  },
  "Dark Centered Platform": {
    family: "atmosphere",
    palette: "Deep Space Neon",
    composition: "Put a complete working product at the centre of a low-light field.",
    execution:
      "Show a meaningful selection and result on an opaque, precise surface. Keep colour variation around the perimeter."
  },
  "Editorial Landscape Stack": {
    family: "editorial",
    palette: "Forest Sage",
    composition: "Let a landscape establish the setting before editorial columns take over.",
    execution:
      "Use a place name, a narrative line and a fine location index on aligned edges. Follow the wide scene with a detail at human scale."
  },
  "Editorial Scientific": {
    family: "editorial",
    palette: "Fern Journal",
    composition: "Pair a specimen with small measurements and a considered reading column.",
    execution:
      "Use a scale bar and exact figure labels. Let one comparison isolate an observable feature and leave annotation space."
  },
  "Elegant Bento 2": {
    family: "tactile",
    palette: "Lavender Mist",
    composition: "Use one prominent curved panel and smaller tonal insets around a shared subject.",
    execution:
      "Give the primary panel a much stronger silhouette. Use the secondary views to explain the same choice."
  },
  "Elegant Couture 4": {
    family: "editorial",
    palette: "Deep Space Neon",
    composition: "Let wide-set capitals and a fine line articulate one deep continuous field.",
    execution:
      "Keep one display line large, add restrained catalogue details at the edge, and keep the purchase or booking action clear."
  },
  "Elegant Editorial 1": {
    family: "editorial",
    palette: "Minimal Ink",
    composition: "Give a strong publication title and masthead rule authority over a square sheet.",
    execution:
      "Use a broad lead column against a narrow contents strip. Make the byline and date a shared horizontal anchor."
  },
  "Elegant Serene 3": {
    family: "editorial",
    palette: "Warm Linen",
    composition: "Give a single sculptural subject ceremonial space and a graceful title.",
    execution:
      "Introduce asymmetry with one curved edge, align the details precisely, and leave ordinary controls plain."
  },
  "Gradient Aurora 1": {
    family: "atmosphere",
    palette: "Violet Void",
    composition: "Place a bold declaration against a narrow band of light in a dark field.",
    execution:
      "Keep the most luminous area away from letters. Align the falloff with the main control or chart horizon."
  },
  "Gradient Bubble 2": {
    family: "atmosphere",
    palette: "Lavender Mist",
    composition: "Frame a soft geometric subject with a slow colour transition at its edge.",
    execution:
      "Build one opaque cluster of circles at distinctly different scales. Keep gestures and labels on a stable solid plane."
  },
  "Gradient Editorial 5": {
    family: "editorial",
    palette: "Twilight Garden",
    composition: "Interrupt a disciplined editorial column with one chromatic phrase.",
    execution:
      "Contrast the scale and spacing of that phrase with the reading text. Complete the argument in a ruled evidence section."
  },
  "Gradient Halftone 3": {
    family: "poster",
    palette: "Tangerine Orbit",
    composition: "Contrast firm lettering with an ordered two-ink texture.",
    execution:
      "Draw a small controlled dot field as a single bounded graphic. Let its density express real variation and keep small text on a solid colour."
  },
  "Gradient Haze 4": {
    family: "atmosphere",
    palette: "Violet Bloom",
    composition: "Transition from a luminous opening to a clear sheet with a generous top curve.",
    execution:
      "Dissolve the wash before the form fields. Let the top edge define the change from introduction to action."
  },
  "Gradient Prompt Stack": {
    family: "atmosphere",
    palette: "Prismatic White",
    composition: "Focus a restrained wash of colour around a useful prompt or composer.",
    execution:
      "Show a realistic input and the result it changes. Keep the edit area opaque and put the send control in its natural reading path."
  },
  "Illustrated Ribbon Stack": {
    family: "playful",
    palette: "Solar Warmth",
    composition: "Thread a curved route through a sequence of expressive scenes.",
    execution:
      "Make the route change at real milestones. Use one silhouette across steps and put controls on a consistent baseline."
  },
  "Illustrated Warm": {
    family: "playful",
    palette: "Warm Linen",
    composition: "Use an expressive gesture to communicate an action and its consequence.",
    execution:
      "Show a friendly object moving from unselected to collected or in progress to complete. Keep the gesture secondary to the choice."
  },
  "Inline Friendly": {
    family: "playful",
    palette: "Bold Tangerine",
    composition: "Break a direct conversational line with one human-scale gesture.",
    execution:
      "Replace a single word with an unmistakable object or underline it with a hand-shaped curve. Leave surrounding type unadorned."
  },
  "Minimalistic Atrium 5": {
    family: "grid",
    palette: "Warm Concrete",
    composition: "Open a broad work area between a precise header and a line-based ledger.",
    execution:
      "Align the physical or geometric subject above the column that records its measurement. Keep edges clean and remove extra containers."
  },
  "Minimalistic Hairline 3": {
    family: "grid",
    palette: "Minimal Ink",
    composition: "Use hairlines to hold together large, quiet typography and small facts.",
    execution:
      "Establish an uninterrupted rule and one long reading edge. Group with whitespace instead of nested frames."
  },
  "Minimalistic Monolith 6": {
    family: "technical",
    palette: "Minimal Ink",
    composition: "Build a continuous technical sheet with a second voice for machine data.",
    execution:
      "Pair a strong human-readable finding with a narrow stream of identifiers. Align log times to one shared axis."
  },
  "Minimalistic Mosaic 4": {
    family: "grid",
    palette: "Carbon Frost",
    composition: "Set unequal neighbouring planes into a narrow continuous grid.",
    execution:
      "Let one area span most of the row and make the smaller blocks support the same finding. Keep gutters quieter than labels."
  },
  "Minimalistic Panel 2": {
    family: "tactile",
    palette: "Onyx Peach",
    composition: "Use a generous working panel, bold heading and compact contextual details.",
    execution:
      "Set a single clear workspace against a soft ground. Keep supporting controls close and align metadata on its outer edge."
  },
  "Minimalistic Swiss 7": {
    family: "grid",
    palette: "Bold Tangerine",
    composition: "Use asymmetric columns, square corners and generous deliberate intervals.",
    execution:
      "Pick a strong vertical cut such as 3:7. Align the title and working evidence across it. Use a single accent to signal action."
  },
  "Modular Bento Showcase": {
    family: "grid",
    palette: "Prismatic White",
    composition: "Demonstrate a complex product with modules of unequal scale.",
    execution:
      "Give each region a concrete example of a capability. Use a large operating view plus evidence, avoiding repeated icon-heading-copy boxes."
  },
  "Monumental Editorial": {
    family: "poster",
    palette: "Minimal Ink",
    composition: "Make monumental lettering meet the silhouette of the subject.",
    execution:
      "Break a display line along a distinctive contour. Check the edge for near collisions and keep the smaller reading text intact."
  },
  "Narrative Illustrated": {
    family: "playful",
    palette: "Forest Sage",
    composition: "Let one scene unfold through specific people, locations and activities.",
    execution:
      "Carry an identifiable object from a wide view into the selected detail. Use the sequence to reveal a practical next action."
  },
  "Optical Glass": {
    family: "atmosphere",
    palette: "Carbon Frost",
    composition: "Set a translucent edge around a sharply defined object or operation.",
    execution:
      "Layer translucent fills and a fine bright rim only where an overlap explains depth. Keep reading panels opaque enough for small labels."
  },
  Playful: {
    family: "playful",
    palette: "Rose Charcoal",
    composition: "Pair one inflated, glossy focal shape with matter-of-fact controls.",
    execution:
      "Use a highlight, a deliberate overlap and a strong silhouette once. Keep tap targets predictable and navigation still."
  },
  "Post Internet Archive": {
    family: "poster",
    palette: "Minimal Ink",
    composition: "Make a collection of dated fragments readable under a huge index.",
    execution:
      "Vary the scale of authentic records and place a compact filter strip on the common grid. Preserve authorship, date and source order."
  },
  "Prismatic Cinema": {
    family: "scene",
    palette: "Violet Void",
    composition: "Refract one view into narrow spectral sections while preserving a clear focal area.",
    execution:
      "Break the outer edges into tinted facets. Keep the centre undistorted and connect the story to one detail in the next view."
  },
  "Product Data Grid": {
    family: "grid",
    palette: "Carbon Frost",
    composition: "Let a product and its data line up on the same identifying axis.",
    execution:
      "Place a dimension, option or active record alongside its consequence. Keep units and values aligned across variants."
  },
  "Product Demo": {
    family: "grid",
    palette: "Electric Cobalt",
    composition: "Use an actual working sequence as the main visual argument.",
    execution:
      "Open on a meaningful intermediate state. Put the next action within reach and carry its result to a second, visibly changed state."
  },
  "Saturated Code Bridge": {
    family: "poster",
    palette: "Electric Cobalt",
    composition: "Bridge a saturated title field and a precise technical work surface.",
    execution:
      "Overlap the edge with one real example. Echo the same value in the input, output and annotation, with restrained mono text."
  },
  "Soft Bento": {
    family: "tactile",
    palette: "Lavender Cream",
    composition: "Organise an inviting group of soft surfaces around one dominant activity.",
    execution:
      "Use one broad active view and subordinate supporting panels. Match corner curves and align records across boundaries."
  },
  "Spatial Plus": {
    family: "editorial",
    palette: "Minimal Ink",
    composition: "Use a repeated registration mark to locate evidence on an open canvas.",
    execution:
      "Put the small mark on actual alignment intersections. Offset one large title and let the subject occupy the remaining space."
  },
  "Split Inverse Showcase": {
    family: "grid",
    palette: "Deep Space Neon",
    composition: "Split the promise and its demonstration into light and dark regions.",
    execution:
      "Share a baseline or object across the transition. Invert foreground roles with the surface and let the working side occupy more width."
  },
  "Swiss Type Atlas": {
    family: "grid",
    palette: "Tangerine Orbit",
    composition: "Make typographic scale carry a precise atlas of evidence.",
    execution:
      "Use a narrow index, large measured states and a shared baseline. Allow one deliberate exception at the most informative feature."
  },
  "Technical Blueprint 2": {
    family: "technical",
    palette: "Electric Cobalt",
    composition: "Draw a single-ink instrument sheet around one large operating figure.",
    execution:
      "Use fine local axes, mono units and an oversized answer. Give tick intervals a mathematical relationship to the range."
  },
  "Technical Console 1": {
    family: "technical",
    palette: "Carbon Frost",
    composition: "Connect a selected object, an adjustable quantity and its current reading.",
    execution:
      "Place the control and reading next to the affected object on the same axis. Spend signal colour on this relationship only."
  },
  "Technical Dispatch 3": {
    family: "technical",
    palette: "Minimal Ink",
    composition: "Align documentary records and authoritative readouts along a time spine.",
    execution:
      "Use a mono time column, concise verb, source and outcome. Expand one event in context and align its details with the sequence."
  },
  "Technical Phosphor 4": {
    family: "technical",
    palette: "Terminal Green",
    composition: "Use a high-contrast instrument face with a narrow luminous signal.",
    execution:
      "Promote the selected trace against an inverse ground. Keep labels legible, the grid faint and the status explicit without glow."
  },
  "Technical Terminal 5": {
    family: "technical",
    palette: "Deep Space Neon",
    composition: "Organise a terminal into opaque square work areas split by precise seams.",
    execution:
      "Use a compact command strip, a single main area and time-stamped feedback. Accent the cursor or active run only."
  },
  "Visual Cinematic 1": {
    family: "scene",
    palette: "Deep Space Neon",
    composition: "Use an uninterrupted setting and broad title with small, widely spaced cues.",
    execution:
      "Show the complete situation before a closer detail. Reserve a low-detail region for the title and anchor navigation to one edge."
  },
  "Visual Editorial 2": {
    family: "editorial",
    palette: "Heritage Warmth",
    composition: "Arrange a generous gallery of mounted specimens with expressive titles.",
    execution:
      "Use a consistent caption rail, catalogue number and a single enlarged feature that breaks the ordinary plate size."
  },
  "Visual Soft 3": {
    family: "tactile",
    palette: "Lavender Cream",
    composition: "Set inset subjects and large rounded controls within a friendly rhythm.",
    execution:
      "Use a comfortable reading width, broad breathing space around the subject and one evident next action within thumb reach."
  },
  "Warm Precision": {
    family: "editorial",
    palette: "Warm Concrete",
    composition: "Place a verifiable claim beside a close material or measurement detail.",
    execution:
      "Make a scale, sample or comparison inspectable and support it with a concise source. Reserve warm tones for the physical subject."
  },
  "Zigzag Bold Split": {
    family: "poster",
    palette: "Tangerine Orbit",
    composition: "Alternate the leading side of an emphatic title and its evidence.",
    execution:
      "Keep the vertical rhythm and gutters steady as the subject changes sides. End the zigzag on an unambiguous decision."
  }
} satisfies Record<string, Direction>;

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
    onAccent: readable(accent),
    border
  };
}

export function prototypeStyle(request: { style?: string; topics?: Topic[]; palette?: string }) {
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
  const elevation = scale.elevation;
  const explicit = topics?.filter((t) => t !== "new-design") ?? [];
  const guides = designGuides(["new-design", ...(explicit.length ? explicit : defaultGuides[entry.family])]);
  const mobile = topics?.includes("mobile-app");
  const display = mobile ? Math.min(36, scale.display) : scale.display;
  const voice = entry.family === "editorial" ? "text" : "Inter";
  const compact = entry.family === "technical";
  return {
    name,
    family: entry.family,
    guides,
    composition: entry.composition,
    execution: entry.execution,
    treatment: treatments[entry.family],
    colors: colors(palette),
    typography: {
      heading: {
        fontFamily: compact ? "Chakra Petch" : entry.family === "editorial" ? "serif" : "Space Grotesk",
        fontSize: display,
        lineHeight: Math.ceil(display * 1.16),
        fontWeight: entry.family === "poster" ? 800 : 600
      },
      section: { fontFamily: voice, fontSize: 20, lineHeight: 28, fontWeight: 600 },
      body: {
        fontFamily: voice,
        fontSize: mobile ? 16 : 14,
        lineHeight: mobile ? 24 : 22,
        fontWeight: 400
      },
      caption: { fontFamily: "sans", fontSize: 12, lineHeight: 18, fontWeight: 400 },
      label: { fontFamily: "sans", fontSize: mobile ? 14 : 13, lineHeight: 20, fontWeight: 500 },
      readout: {
        fontFamily: compact ? "IBM Plex Mono" : "Space Grotesk",
        fontSize: mobile ? 28 : 36,
        lineHeight: mobile ? 36 : 44,
        fontWeight: 600
      },
      data: {
        fontFamily: compact ? "IBM Plex Mono" : "Inter",
        fontSize: compact ? 14 : 16,
        lineHeight: 22,
        fontWeight: 600
      }
    },
    spacing: {
      within: 8,
      group: compact ? 12 : 16,
      section: mobile ? 20 : scale.gap,
      edge: mobile ? 20 : scale.gap * 1.5
    },
    radius: scale.radius,
    elevation,
    shadow: elevations[elevation],
    library: scale.library,
    usage:
      "Apply these values to layers, adapting to the brief and existing brand. Pair ink and muted with surface, onSubtle with subtle, onInverse with inverse and onAccent with accent. On a plot, use stage for the field, onStage for labels and accent for the selected trace. Use readout for the decision value, data for comparisons and label for controls. Recheck contrast after changing colours. Reserve shadow for genuine depth."
  };
}
