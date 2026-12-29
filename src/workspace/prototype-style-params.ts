// Option keys follow the local design tool's style picker. These are family
// names, not bundled resources. Resolve an actual face before measuring text.
export const styleFonts = [
  "Anton",
  "Funnel Sans",
  "Geist",
  "Geist Mono",
  "IBM Plex Mono",
  "Inter",
  "Newsreader",
  "Playfair Display",
  "Archivo",
  "Archivo Black",
  "Ballet",
  "Barlow Condensed",
  "Big Shoulders",
  "Bodoni Moda",
  "Bricolage Grotesque",
  "Caveat",
  "Chakra Petch",
  "Cormorant Garamond",
  "Cormorant Infant",
  "DM Sans",
  "Dela Gothic One",
  "Fahkwang",
  "Familjen Grotesk",
  "Fragment Mono",
  "Fraunces",
  "Gwendolyn",
  "Hanken Grotesk",
  "Instrument Sans",
  "Instrument Serif",
  "Italiana",
  "Karla",
  "Manrope",
  "Martian Mono",
  "Oswald",
  "Outfit",
  "Public Sans",
  "Red Hat Display",
  "Schibsted Grotesk",
  "Silkscreen",
  "Space Grotesk",
  "Syne",
  "Unbounded",
  "VT323",
  "Alata",
  "Azeret Mono",
  "Berkshire Swash",
  "Bodoni Moda SC",
  "Bungee",
  "Caprasimo",
  "Chivo",
  "Darker Grotesque",
  "Geologica",
  "Goldman",
  "Golos Text",
  "Hubot Sans",
  "IBM Plex Sans",
  "Inconsolata",
  "Mona Sans",
  "Orbitron",
  "Petrona",
  "Rajdhani",
  "Rubik Mono One",
  "Saira",
  "Share Tech Mono",
  "Sofia Sans",
  "Sometype Mono",
  "Space Mono",
  "Tenor Sans",
  "Titillium Web",
  "Urbanist",
  "Winky Sans",
  "Wix Madefor Text",
  "Zilla Slab"
] as const;

export const imageDirections = {
  "Aerial Photography":
    "Look nearly straight down. Choose one boundary that makes scale immediately visible. Leave a quiet area in the same terrain for the headline.",
  "Architectural Hand Illustrations":
    "Use a measured line drawing in limited inks. Preserve a small irregularity in the hatching. Set a human figure or door in the scene for scale.",
  "Atmospheric Landscape Photography":
    "Separate distant planes with haze. Let the lightest opening point towards the subject. Keep the title clear of busy foreground detail.",
  "Candid Lifestyle Photography":
    "Catch a real gesture halfway through an activity. Include the object and its setting. Direct the crop along the person's line of sight.",
  "Cartographic Grid Overlay":
    "Align sparse grid lines to the map. Add a scale reference and attach actual labels to relevant positions. Keep the route and key readable.",
  "Cinematic Grain Photography":
    "Light the subject from one side and keep shadows legible. Confine grain to the photograph. Leave the lettering clean.",
  "Confetti Sparkle Marks":
    "Concentrate a few small marks around the moment of delight. Vary their size with distance from the event. Leave reading lanes empty.",
  "Editorial Portrait Photography":
    "Keep eye level and light direction consistent across portraits. Let the subject's gaze lead into open space for the headline.",
  "Fluid Ribbon Gradients":
    "Run a single band through two planes. Shade the bend to indicate which segment comes forward. Keep its crossings clear of body copy.",
  "Hospitality Interior Photography":
    "Keep verticals upright. Choose a viewpoint that makes the path through the space clear. Carry one recognisable furnishing into a detail view.",
  "Landscape Photography":
    "Establish a foreground landmark and a clear horizon. Choose a crop that keeps the place identifiable at both wide and narrow sizes.",
  "Lifestyle Workspace Photography":
    "Show tools in use with a trace of work in progress. Keep one material or colour recognisable across wide views and detail photographs.",
  "Neon Streak Overlay":
    "Let one streak follow an actual direction of travel. Keep the bright core narrow and limit spill around text and important contours.",
  "Ornamental Brand Icon":
    "Derive a small emblem from the subject. Use simple, purposeful counters and repeat only at structural pauses.",
  "Painterly Scene Illustration":
    "Establish large colour masses first. Reserve visible brush detail for the point of action and simplify the ground behind type.",
  "Pixel Art Accent":
    "Draw the accent at a small native size with a limited palette. Enlarge by whole multiples. Keep it clear of text strokes.",
  "Pixel Grid Illustration":
    "Choose one module and build the subject in clusters aligned to it. Preserve the outline when reducing the number of cells.",
  "Prismatic Cell Overlay":
    "Break a local reflection into facets with a shared light source. Keep the subject's main silhouette intact across refractions.",
  "Product Still Photography":
    "Show the actual finish with controlled side light. Leave an honest contact shadow. Keep the angle consistent across product variations.",
  "Storybook Character Illustrations":
    "Keep character proportions, costume and brushwork consistent. Let the pose make the purpose of each scene legible without captions.",
  "Technical Construction Overlay":
    "Align dimension lines with real edges. Show one relevant measurement and leave air around the drawing for editable annotations."
} as const;

type Face = readonly [(typeof styleFonts)[number], number];
export interface StylePreset {
  fonts: {
    headings: Face;
    body: Face;
    captions?: Face;
    data?: Face;
    expression?: Face;
  };
  radii: readonly number[];
  depth?: "none" | "sm" | "md" | "lg";
  imagery?: readonly (keyof typeof imageDirections)[];
}

export const presets = {
  "Aerial Gravitas": {
    fonts: {
      headings: ["Anton", 400],
      body: ["Hanken Grotesk", 400],
      captions: ["Instrument Serif", 400],
      data: ["Fragment Mono", 400]
    },
    radii: [0, 4],
    depth: "md",
    imagery: ["Aerial Photography", "Cartographic Grid Overlay", "Landscape Photography"]
  },
  "Anchored Ribbon Grid": {
    fonts: { headings: ["Syne", 800], body: ["Manrope", 400], captions: ["Manrope", 600] },
    radii: [4, 8],
    depth: "sm",
    imagery: ["Fluid Ribbon Gradients"]
  },
  "Annotated Lookbook": {
    fonts: { headings: ["Big Shoulders", 800], body: ["Instrument Sans", 400], captions: ["Caveat", 600] },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Artisan Editorial": {
    fonts: { headings: ["Fraunces", 650], body: ["Karla", 400], captions: ["Karla", 600] },
    radii: [0, 4],
    imagery: ["Architectural Hand Illustrations", "Lifestyle Workspace Photography", "Ornamental Brand Icon"]
  },
  "Blueprint Technical": {
    fonts: {
      headings: ["Space Grotesk", 700],
      body: ["Instrument Sans", 400],
      captions: ["IBM Plex Mono", 500],
      data: ["IBM Plex Mono", 600]
    },
    radii: [0],
    depth: "none",
    imagery: ["Technical Construction Overlay"]
  },
  "Brutalist Console 3": {
    fonts: {
      headings: ["Big Shoulders", 900],
      body: ["Chivo", 400],
      captions: ["Sometype Mono", 500],
      data: ["Big Shoulders", 800]
    },
    radii: [0, 4, 8]
  },
  "Brutalist Editorial 1": {
    fonts: {
      headings: ["Archivo Black", 400],
      body: ["Chivo", 400],
      captions: ["Space Mono", 400],
      data: ["Archivo Black", 400]
    },
    radii: [0, 4, 8]
  },
  "Brutalist Lattice 5": {
    fonts: {
      headings: ["Bungee", 400],
      body: ["Archivo", 400],
      captions: ["Martian Mono", 400],
      data: ["Bungee", 400]
    },
    radii: [0, 4, 8]
  },
  "Brutalist Poster 4": {
    fonts: {
      headings: ["Rubik Mono One", 400],
      body: ["IBM Plex Sans", 400],
      captions: ["Azeret Mono", 500],
      data: ["Rubik Mono One", 400]
    },
    radii: [0, 4, 8]
  },
  "Brutalist Spine 2": {
    fonts: {
      headings: ["Zilla Slab", 700],
      body: ["Karla", 400],
      captions: ["Inconsolata", 500],
      data: ["Zilla Slab", 700]
    },
    radii: [0, 4, 8]
  },
  "Calligraphic Atelier": {
    fonts: { headings: ["Italiana", 400], body: ["Archivo", 400], captions: ["Ballet", 400] },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Centered Device Cascade": {
    imagery: [],
    fonts: { headings: ["Manrope", 800], body: ["Instrument Sans", 400], captions: ["Instrument Sans", 600] },
    radii: [4, 12, 9999],
    depth: "lg"
  },
  "Centered Serif List": {
    fonts: {
      headings: ["Cormorant Infant", 600],
      body: ["Instrument Sans", 400],
      captions: ["Instrument Sans", 500]
    },
    radii: [0, 9999],
    depth: "none",
    imagery: ["Prismatic Cell Overlay"]
  },
  "Ceramic Console": {
    fonts: {
      headings: ["Familjen Grotesk", 700],
      body: ["Familjen Grotesk", 400],
      data: ["Martian Mono", 600]
    },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Cinematic Alternating": {
    fonts: { headings: ["Oswald", 600], body: ["Hanken Grotesk", 400], captions: ["Hanken Grotesk", 600] },
    radii: [0, 8, 12, 9999],
    depth: "lg",
    imagery: ["Atmospheric Landscape Photography"]
  },
  "Cinematic Device Column": {
    fonts: { headings: ["Barlow Condensed", 700], body: ["Instrument Sans", 400] },
    radii: [4, 12],
    depth: "lg",
    imagery: ["Atmospheric Landscape Photography"]
  },
  "Color Block Stack": {
    imagery: [],
    fonts: {
      headings: ["Archivo Black", 400],
      body: ["DM Sans", 400],
      captions: ["DM Sans", 600],
      data: ["DM Sans", 700]
    },
    radii: [4, 9999],
    depth: "none"
  },
  "Dark Centered Platform": {
    fonts: {
      headings: ["Chakra Petch", 600],
      body: ["Instrument Sans", 400],
      captions: ["Fragment Mono", 400]
    },
    radii: [4, 8],
    depth: "lg",
    imagery: ["Neon Streak Overlay"]
  },
  "Editorial Landscape Stack": {
    fonts: {
      headings: ["Instrument Serif", 400],
      body: ["Hanken Grotesk", 400],
      captions: ["Fragment Mono", 400],
      data: ["Fragment Mono", 400]
    },
    radii: [0, 4],
    depth: "none",
    imagery: ["Landscape Photography"]
  },
  "Editorial Scientific": {
    fonts: { headings: ["Space Grotesk", 700], body: ["Newsreader", 400], captions: ["IBM Plex Mono", 500] },
    radii: [0, 6, 9999],
    depth: "lg",
    imagery: ["Landscape Photography", "Technical Construction Overlay"]
  },
  "Elegant Bento 2": {
    fonts: {
      headings: ["Caprasimo", 400],
      body: ["Urbanist", 400],
      captions: ["Urbanist", 600],
      data: ["Urbanist", 700]
    },
    radii: [0, 4, 8]
  },
  "Elegant Couture 4": {
    fonts: {
      headings: ["Bodoni Moda SC", 600],
      body: ["Archivo", 400],
      captions: ["Archivo", 500],
      data: ["Bodoni Moda SC", 600]
    },
    radii: [0, 4, 8]
  },
  "Elegant Editorial 1": {
    fonts: {
      headings: ["Petrona", 800],
      body: ["Alata", 400],
      captions: ["Alata", 400],
      data: ["Petrona", 800]
    },
    radii: [0, 4, 8]
  },
  "Elegant Serene 3": {
    fonts: {
      headings: ["Berkshire Swash", 400],
      body: ["Tenor Sans", 400],
      captions: ["Tenor Sans", 400],
      data: ["Tenor Sans", 400]
    },
    radii: [0, 4, 8]
  },
  "Gradient Aurora 1": {
    fonts: {
      headings: ["Darker Grotesque", 800],
      body: ["Darker Grotesque", 500],
      captions: ["Darker Grotesque", 600],
      data: ["Darker Grotesque", 700]
    },
    radii: [0, 4, 8]
  },
  "Gradient Bubble 2": {
    fonts: {
      headings: ["Outfit", 800],
      body: ["Manrope", 400],
      captions: ["Manrope", 600],
      data: ["Outfit", 700]
    },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Gradient Editorial 5": {
    fonts: {
      headings: ["Bricolage Grotesque", 750],
      body: ["Wix Madefor Text", 400],
      captions: ["Wix Madefor Text", 600],
      data: ["Bricolage Grotesque", 650],
      expression: ["Bodoni Moda", 500]
    },
    radii: [0, 4, 8]
  },
  "Gradient Halftone 3": {
    fonts: {
      headings: ["Mona Sans", 900],
      body: ["Mona Sans", 400],
      captions: ["Mona Sans", 600],
      data: ["Mona Sans", 800]
    },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Gradient Haze 4": {
    fonts: {
      headings: ["Red Hat Display", 900],
      body: ["Red Hat Display", 400],
      captions: ["Red Hat Display", 600],
      data: ["Red Hat Display", 800]
    },
    radii: [0, 4, 8]
  },
  "Gradient Prompt Stack": {
    imagery: [],
    fonts: {
      headings: ["Syne", 800],
      body: ["Instrument Sans", 400],
      captions: ["Instrument Sans", 500],
      data: ["Instrument Sans", 600]
    },
    radii: [4, 8],
    depth: "sm"
  },
  "Illustrated Ribbon Stack": {
    fonts: { headings: ["Bricolage Grotesque", 800], body: ["Outfit", 400] },
    radii: [0, 9999],
    depth: "none",
    imagery: ["Candid Lifestyle Photography", "Storybook Character Illustrations"]
  },
  "Illustrated Warm": {
    fonts: { headings: ["Fraunces", 700], body: ["Karla", 400], captions: ["Karla", 500] },
    radii: [0, 6, 8, 12, 9999],
    depth: "lg",
    imagery: ["Confetti Sparkle Marks", "Storybook Character Illustrations"]
  },
  "Inline Friendly": {
    fonts: { headings: ["Dela Gothic One", 400], body: ["Karla", 400], captions: ["Caveat", 600] },
    radii: [6, 8, 12, 9999],
    depth: "sm"
  },
  "Minimalistic Atrium 5": {
    fonts: {
      headings: ["Saira", 800],
      body: ["Golos Text", 400],
      captions: ["Golos Text", 600],
      data: ["Saira", 700]
    },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Minimalistic Hairline 3": {
    fonts: {
      headings: ["Geologica", 500],
      body: ["Geologica", 400],
      captions: ["Geologica", 700],
      data: ["Geologica", 500]
    },
    radii: [0, 4, 8]
  },
  "Minimalistic Monolith 6": {
    fonts: {
      headings: ["Chivo", 900],
      body: ["Chivo", 400],
      captions: ["Martian Mono", 500],
      data: ["Chivo", 800]
    },
    radii: [0, 4, 8]
  },
  "Minimalistic Mosaic 4": {
    fonts: {
      headings: ["Hubot Sans", 900],
      body: ["Instrument Sans", 400],
      captions: ["Instrument Sans", 600],
      data: ["Hubot Sans", 800]
    },
    radii: [0, 4, 8]
  },
  "Minimalistic Panel 2": {
    fonts: {
      headings: ["Familjen Grotesk", 700],
      body: ["Familjen Grotesk", 400],
      captions: ["Azeret Mono", 500],
      data: ["Familjen Grotesk", 700]
    },
    radii: [0, 4, 8]
  },
  "Minimalistic Swiss 7": {
    fonts: {
      headings: ["Schibsted Grotesk", 900],
      body: ["Public Sans", 400],
      captions: ["Public Sans", 600],
      data: ["Schibsted Grotesk", 800]
    },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Modular Bento Showcase": {
    fonts: { headings: ["Fraunces", 750], body: ["Instrument Sans", 400], captions: ["IBM Plex Mono", 500] },
    radii: [4, 8],
    depth: "sm",
    imagery: ["Cinematic Grain Photography"]
  },
  "Monumental Editorial": {
    fonts: {
      headings: ["Big Shoulders", 900],
      body: ["Instrument Sans", 400],
      captions: ["Instrument Sans", 600]
    },
    radii: [0],
    imagery: [
      "Editorial Portrait Photography",
      "Hospitality Interior Photography",
      "Product Still Photography"
    ]
  },
  "Narrative Illustrated": {
    fonts: { headings: ["Fraunces", 650], body: ["Karla", 400] },
    radii: [8],
    depth: "md",
    imagery: ["Painterly Scene Illustration", "Pixel Art Accent"]
  },
  "Optical Glass": {
    fonts: { headings: ["Red Hat Display", 700], body: ["Instrument Sans", 400] },
    radii: [0, 4, 8],
    depth: "md"
  },
  Playful: {
    fonts: { headings: ["Unbounded", 800], body: ["Outfit", 400], captions: ["Outfit", 500] },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Post Internet Archive": {
    fonts: { headings: ["Anton", 400], body: ["Public Sans", 400], captions: ["VT323", 400] },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Prismatic Cinema": {
    fonts: { headings: ["Cormorant Garamond", 700], body: ["Instrument Sans", 400] },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Product Data Grid": {
    fonts: {
      headings: ["Barlow Condensed", 700],
      body: ["Hanken Grotesk", 400],
      captions: ["IBM Plex Mono", 500],
      data: ["IBM Plex Mono", 600]
    },
    radii: [0],
    depth: "none",
    imagery: ["Product Still Photography"]
  },
  "Product Demo": {
    fonts: {
      headings: ["Space Grotesk", 700],
      body: ["Manrope", 400],
      captions: ["IBM Plex Mono", 500],
      data: ["IBM Plex Mono", 600]
    },
    radii: [0, 8, 12, 24, 9999],
    depth: "lg"
  },
  "Saturated Code Bridge": {
    fonts: {
      headings: ["Space Grotesk", 700],
      body: ["Instrument Sans", 400],
      captions: ["Silkscreen", 400],
      data: ["IBM Plex Mono", 600]
    },
    radii: [4, 8, 9999],
    depth: "md",
    imagery: ["Pixel Grid Illustration"]
  },
  "Soft Bento": {
    fonts: {
      headings: ["Bricolage Grotesque", 750],
      body: ["DM Sans", 400],
      captions: ["IBM Plex Mono", 500],
      data: ["IBM Plex Mono", 600]
    },
    radii: [8, 12, 16, 9999],
    depth: "sm"
  },
  "Spatial Plus": {
    fonts: { headings: ["Syne", 700], body: ["Instrument Sans", 400], captions: ["Instrument Sans", 600] },
    radii: [0, 12, 16],
    depth: "md",
    imagery: ["Editorial Portrait Photography", "Landscape Photography"]
  },
  "Split Inverse Showcase": {
    imagery: [],
    fonts: { headings: ["Space Grotesk", 700], body: ["Manrope", 400], captions: ["Fragment Mono", 400] },
    radii: [6, 8, 9999],
    depth: "sm"
  },
  "Swiss Type Atlas": {
    fonts: { headings: ["Schibsted Grotesk", 800], body: ["Public Sans", 400], data: ["Martian Mono", 600] },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Technical Blueprint 2": {
    fonts: {
      headings: ["Rajdhani", 700],
      body: ["Share Tech Mono", 400],
      captions: ["Share Tech Mono", 400],
      data: ["Rajdhani", 700]
    },
    radii: [0, 4, 8]
  },
  "Technical Console 1": {
    fonts: {
      headings: ["Titillium Web", 700],
      body: ["Titillium Web", 400],
      captions: ["IBM Plex Mono", 500],
      data: ["Titillium Web", 600]
    },
    radii: [0, 4, 8]
  },
  "Technical Dispatch 3": {
    fonts: {
      headings: ["Martian Mono", 700],
      body: ["Martian Mono", 400],
      captions: ["Martian Mono", 500],
      data: ["Martian Mono", 600]
    },
    radii: [0, 4, 8]
  },
  "Technical Phosphor 4": {
    fonts: {
      headings: ["Orbitron", 800],
      body: ["Fragment Mono", 400],
      captions: ["Fragment Mono", 400],
      data: ["Orbitron", 700]
    },
    radii: [0, 4, 8]
  },
  "Technical Terminal 5": {
    fonts: {
      headings: ["Goldman", 700],
      body: ["IBM Plex Sans", 400],
      captions: ["Azeret Mono", 500],
      data: ["Goldman", 700]
    },
    radii: [0, 4, 8]
  },
  "Visual Cinematic 1": {
    fonts: {
      headings: ["Sofia Sans", 900],
      body: ["Sofia Sans", 400],
      captions: ["Sofia Sans", 600],
      data: ["Sofia Sans", 800]
    },
    radii: [0, 4, 8]
  },
  "Visual Editorial 2": {
    fonts: {
      headings: ["Cormorant Infant", 700],
      body: ["Karla", 400],
      captions: ["Karla", 600],
      data: ["Karla", 500]
    },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Visual Soft 3": {
    fonts: {
      headings: ["Winky Sans", 700],
      body: ["Winky Sans", 400],
      captions: ["Winky Sans", 500],
      data: ["Winky Sans", 600]
    },
    radii: [0, 4, 8],
    depth: "md"
  },
  "Warm Precision": { fonts: { headings: ["Instrument Sans", 400], body: ["DM Sans", 400] }, radii: [] },
  "Zigzag Bold Split": {
    fonts: {
      headings: ["Big Shoulders", 800],
      body: ["Instrument Sans", 400],
      captions: ["Instrument Sans", 600]
    },
    radii: [4, 6],
    depth: "sm",
    imagery: ["Candid Lifestyle Photography"]
  }
} as const satisfies Record<string, StylePreset>;
