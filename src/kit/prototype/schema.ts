import { unsplashImagePattern } from "./stock.js";
import { designFormat } from "./reference.js";
import { backgroundSampler, objectSampler } from "./surface.js";
import { Type, type Static } from "typebox";

const strict = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$" });
const name = Type.String({ minLength: 1, maxLength: 100 });
// Embedded keys are portable document paths. They are never resolved against the host.
const assetStem =
  "^(?=.{1,128}$)(?:[a-zA-Z0-9_\u3400-\u9fff-][a-zA-Z0-9_. \u3400-\u9fff-]*/)*[a-zA-Z0-9_\u3400-\u9fff-][a-zA-Z0-9_. \u3400-\u9fff-]*[.]";
export const assetPattern = assetStem + "(?:glsl|frag|js|mjs|json|svg|txt)$";
export const maxAssetBytes = 1024 * 1024;
export const maxCoordinate = 1_000_000;
const point = Type.Number({ minimum: -maxCoordinate, maximum: maxCoordinate });
const length = Type.Number({ exclusiveMinimum: 0, maximum: 16384 });
const paint = Type.String({ pattern: "^#(?:[a-fA-F0-9]{3}|[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$" });
export const iconLibraries = [
  "Material Symbols Rounded",
  "Material Symbols Outlined",
  "Material Symbols Sharp",
  "lucide",
  "feather",
  "phosphor"
] as const;
export type IconLibrary = (typeof iconLibraries)[number];
const library = Type.Enum(iconLibraries, { type: "string" });
const iconName = Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" });
const names = Type.Array(iconName, { minItems: 1 });
export const iconCatalog = Type.Object(
  { material: names, lucide: names, feather: names, phosphor: names },
  strict
);
export type IconCatalog = Static<typeof iconCatalog>;
const optional = Type.Optional;
const spacing = Type.Number({ minimum: 0, maximum: 8192 });
const padding = Type.Union(
  [
    spacing,
    Type.Object(
      {
        top: optional(spacing),
        right: optional(spacing),
        bottom: optional(spacing),
        left: optional(spacing)
      },
      strict
    )
  ],
  { description: "Pixels on all sides, or individual sides (omitted sides are zero)." }
);
const layout = Type.Object(
  {
    direction: Type.Union([Type.Literal("row"), Type.Literal("column")]),
    columns: optional(Type.Integer({ minimum: 1, maximum: 100 })),
    gap: optional(Type.Number({ minimum: -8192, maximum: 8192 })),
    padding: optional(padding),
    justify: optional(
      Type.Union(
        [
          Type.Literal("start"),
          Type.Literal("center"),
          Type.Literal("end"),
          Type.Literal("space-between"),
          Type.Literal("space-around"),
          Type.Literal("space-evenly")
        ],
        { description: "Main axis, default start." }
      )
    ),
    align: optional(
      Type.Union(
        [
          Type.Literal("start"),
          Type.Literal("center"),
          Type.Literal("end"),
          Type.Literal("stretch"),
          Type.Literal("baseline")
        ],
        { description: "Cross axis, default start." }
      )
    ),
    wrap: optional(Type.Boolean())
  },
  {
    ...strict,
    description: "Boards and frames only. Children flow in layer order. Put layout before layers."
  }
);
const mode = Type.Union([Type.Literal("fixed"), Type.Literal("hug"), Type.Literal("fill")], {
  description: "Fixed uses pixels. Hug fits content. Fill shares remaining space in a layout."
});
const offset = Type.Number({ minimum: -1024, maximum: 1024 });
const alpha = Type.Number({ minimum: 0, maximum: 1 });
const radius = Type.Number({ minimum: 0, maximum: 8192 });
const lengthRatio = Type.Number({ exclusiveMinimum: 0, maximum: 128 });
const angle = Type.Number({ minimum: -360, maximum: 360 });
const strength = Type.Number({ minimum: 0, maximum: 512 });
const lineWidth = Type.Number({ minimum: 0, maximum: 200 });
const boxTuple = Type.Tuple([point, point, length, length]);
const layerPaint = {
  enabled: optional(Type.Boolean()),
  opacity: optional(alpha),
  blendMode: optional(
    Type.Enum([
      "normal",
      "multiply",
      "screen",
      "darken",
      "lighten",
      "light",
      "difference",
      "overlay",
      "softLight",
      "hardLight",
      "colorBurn",
      "colorDodge",
      "exclusion",
      "hue",
      "saturation",
      "color",
      "luminosity",
      "linearDodge",
      "linearBurn"
    ])
  )
};
const uv = Type.Tuple([alpha, alpha]);
const handle = optional(Type.Tuple([offset, offset]));
const vertex = Type.Union([
  uv,
  Type.Object(
    { position: uv, leftHandle: handle, rightHandle: handle, topHandle: handle, bottomHandle: handle },
    strict
  )
]);
const gridSize = Type.Integer({ minimum: 2, maximum: 16 });
// The renderer only accepts resolved image keys and local compositor sources.
// External paths are prepared in the task's image pipeline before validation.
const shader = Type.Object(
  {
    type: Type.Literal("shader"),
    url: Type.String({ pattern: assetStem + "(?:glsl|frag)$" }),
    fragment: Type.String({ minLength: 1, maxLength: 8192 }),
    uniforms: optional(
      Type.Record(
        Type.String({ pattern: "^[a-zA-Z_][a-zA-Z0-9_]{0,63}$" }),
        Type.Union([
          point,
          Type.Boolean(),
          paint,
          Type.String({
            pattern: `^(?:${objectSampler}|${backgroundSampler}|[a-zA-Z0-9][a-zA-Z0-9_-]{0,127})$`
          }),
          Type.Array(point, { minItems: 2, maxItems: 4 })
        ]),
        strict
      )
    ),
    ...layerPaint
  },
  strict
);
const brush = Type.Union([
  Type.Object(
    {
      type: Type.Literal("mesh_gradient"),
      columns: gridSize,
      rows: gridSize,
      colors: Type.Array(paint, { minItems: 4, maxItems: 256 }),
      points: optional(Type.Array(vertex, { minItems: 4, maxItems: 256 })),
      ...layerPaint
    },
    strict
  ),
  shader,
  Type.Object({ type: Type.Literal("color"), color: paint, ...layerPaint }, strict),
  Type.Object(
    {
      type: Type.Literal("gradient"),
      gradientType: optional(Type.Enum(["linear", "radial", "angular"])),
      rotation: optional(angle),
      colors: Type.Array(Type.Object({ color: paint, position: alpha }, strict), {
        minItems: 2,
        maxItems: 64
      }),
      center: optional(Type.Object({ x: optional(offset), y: optional(offset) }, strict)),
      size: optional(Type.Object({ width: optional(lengthRatio), height: optional(lengthRatio) }, strict)),
      ...layerPaint
    },
    strict
  ),
  Type.Object(
    {
      type: Type.Literal("image"),
      url: Type.String({ minLength: 1, maxLength: 8192 }),
      mode: optional(Type.Enum(["cover", "contain", "stretch"])),
      transform: optional(Type.Tuple([offset, offset, offset, offset, offset, offset])),
      ...layerPaint
    },
    strict
  )
]);
const composite = Type.Array(brush, { maxItems: 24 });
const enable = { enabled: optional(Type.Boolean()) };
const effect = Type.Union([
  shader,
  Type.Object(
    { type: Type.Enum(["blur", "background_blur"]), radius: optional(strength), ...enable },
    strict
  ),
  Type.Object(
    {
      type: Type.Literal("shadow"),
      shadowType: optional(Type.Enum(["inner", "outer"])),
      offset: optional(Type.Object({ x: offset, y: offset }, strict)),
      blur: optional(strength),
      spread: optional(offset),
      color: optional(paint),
      blendMode: layerPaint.blendMode,
      ...enable
    },
    strict
  ),
  Type.Object(
    {
      type: Type.Literal("glass"),
      blur: optional(strength),
      depth: optional(strength),
      refraction: optional(strength),
      tint: optional(paint),
      ...enable
    },
    strict
  )
]);
const pathGeometry = Type.String({
  maxLength: 48000,
  pattern: "^[Mm][MmLlHhVvCcSsQqTtAaZzEe0-9.,+ \\-\\r\\n\\t]+$"
});
const graphics = {
  paints: optional(composite),
  strokePaints: optional(composite),
  corners: optional(Type.Tuple([radius, radius, radius, radius])),
  effects: optional(Type.Array(effect, { maxItems: 16 })),
  strokeAlignment: optional(Type.Enum(["inner", "center", "outer"])),
  strokeDash: optional(Type.Array(lineWidth, { maxItems: 48 })),
  strokeLinecap: optional(Type.Enum(["butt", "round", "square"])),
  strokeLinejoin: optional(Type.Enum(["miter", "round", "bevel"])),
  edges: optional(
    Type.Object(
      {
        top: optional(lineWidth),
        right: optional(lineWidth),
        bottom: optional(lineWidth),
        left: optional(lineWidth)
      },
      strict
    )
  ),
  mask: optional(
    Type.Union([
      Type.Literal("ellipse"),
      Type.Object(
        {
          geometry: pathGeometry,
          viewBox: optional(boxTuple),
          fillRule: optional(Type.Enum(["nonzero", "evenodd"]))
        },
        strict
      )
    ])
  )
};
export const fontAssets = Type.Array(
  Type.Object(
    {
      family: Type.String({ pattern: "^[A-Za-z0-9 ._-]{1,64}$" }),
      face: Type.String({ pattern: "^FC-[0-9a-f]{32}$" }),
      weight: Type.Integer({ minimum: 100, maximum: 900 }),
      data: Type.String({
        pattern: "^data:font/(woff2|ttf|otf);base64,[A-Za-z0-9+/]+=*$",
        maxLength: 5600000
      }),
      advances: Type.Record(
        Type.String({ pattern: "^[0-9]{1,7}$" }),
        Type.Number({ minimum: 0, maximum: 100 }),
        { maxProperties: 8192 }
      )
    },
    strict
  ),
  { maxItems: 8 }
);
export const mediaSchema = Type.Record(
  Type.String({ minLength: 1, maxLength: 128 }),
  Type.Union([
    Type.String({ maxLength: 8388608, pattern: "^data:image/(?:png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$" }),
    Type.String({ maxLength: 2048, pattern: unsplashImagePattern.source })
  ])
);
const effects = {
  shadow: optional(
    Type.Union([
      Type.Boolean(),
      Type.Object(
        {
          x: offset,
          y: offset,
          blur: Type.Number({ minimum: 0, maximum: 512 }),
          spread: optional(offset),
          color: paint
        },
        strict
      )
    ])
  ),
  gradient: optional(
    Type.Object(
      {
        angle: Type.Number({ minimum: -360, maximum: 360, description: "Degrees, 0 points up, 90 right." }),
        stops: Type.Array(
          Type.Object({ offset: Type.Number({ minimum: 0, maximum: 1 }), color: paint }, strict),
          { minItems: 2, maxItems: 12, description: "Increasing offsets. Replaces the solid background." }
        )
      },
      strict
    )
  )
};
const outline = {
  stroke: optional(paint),
  strokeWidth: optional(Type.Number({ minimum: 0, maximum: 200 }))
};
// Check the four resolved fields separately when the other fields match
// an already validated streamed layer.
export const boundsSchema = Type.Object({ x: point, y: point, width: length, height: length });
// Only the names and public editing paths used by the layer inspector.
// The viewer never decodes authoring data or evaluates a design script.
const designInfo = Type.Object(
  {
    path: optional(Type.String({ maxLength: 2048 })),
    component: optional(name),
    pageY: optional(point),
    note: optional(Type.Boolean()),
    reusable: optional(Type.Boolean()),
    variant: optional(Type.String({ maxLength: 512 })),
    theme: optional(Type.String({ maxLength: 512 })),
    credits: optional(
      Type.Array(
        Type.Object(
          { text: Type.String({ maxLength: 640 }), href: optional(Type.String({ maxLength: 8192 })) },
          strict
        ),
        { maxItems: 16 }
      )
    ),
    variables: optional(Type.String({ maxLength: 512 }))
  },
  strict
);
const box = {
  flipX: optional(Type.Boolean()),
  flipY: optional(Type.Boolean()),
  hidden: optional(Type.Boolean()),
  browserUrl: optional(Type.String({ minLength: 8, maxLength: 2048, pattern: "^https?://" })),
  browserFrame: optional(
    Type.Object(
      {
        zoom: optional(Type.Number({ exclusiveMinimum: 0 })),
        scrollX: optional(Type.Number({ minimum: 0, maximum: 1_000_000 })),
        scrollY: optional(Type.Number({ minimum: 0, maximum: 1_000_000 }))
      },
      strict
    )
  ),
  designInfo: optional(designInfo),
  ...outline,
  ...graphics,
  ...effects,
  layout: optional(layout),
  id,
  ...boundsSchema.properties,
  fill: optional(paint),
  radius: optional(Type.Number({ minimum: 0, maximum: 8192 }))
};
const fontFamily = Type.Enum(["sans", "text", "mono", "serif"], { type: "string" });
const style = {
  rotation: optional(Type.Number({ minimum: -360, maximum: 360 })),
  margin: optional(padding),
  fontFamily: optional(fontFamily),
  face: optional(Type.String({ pattern: "^[A-Za-z0-9 ._\\-\u3400-\u9FFF]{1,80}$" })),
  fontStyle: optional(Type.Enum(["normal", "italic"])),
  underline: optional(Type.Boolean()),
  strikethrough: optional(Type.Boolean()),
  textAlignVertical: optional(Type.Enum(["top", "middle", "bottom"])),
  name: optional(name),
  text: optional(Type.String({ maxLength: 8000 })),
  color: optional(paint),
  fontSize: optional(Type.Number({ minimum: 4, maximum: 500 })),
  fontWeight: optional(Type.Integer({ minimum: 100, maximum: 900 })),
  align: optional(
    Type.Union([Type.Literal("left"), Type.Literal("center"), Type.Literal("right"), Type.Literal("justify")])
  ),
  opacity: optional(Type.Number({ minimum: 0, maximum: 1 })),
  clip: optional(
    Type.Boolean({
      description: "Frames only. Defaults to false with layout and true without it. Boards always clip."
    })
  ),
  widthMode: optional(mode),
  heightMode: optional(mode),
  position: optional(
    Type.Union([Type.Literal("flow"), Type.Literal("absolute")], {
      description: "Absolute requires x and y and stays out of the parent layout."
    })
  ),
  padding: optional(padding),
  lineHeight: optional(
    Type.Number({
      minimum: 1,
      maximum: 1024,
      description:
        "Pixels per line. Use newlines or a constrained width and heightMode hug for multiline text."
    })
  ),
  letterSpacing: optional(Type.Number({ minimum: -10, maximum: 100, description: "Pixels per character." })),
  checked: optional(Type.Boolean()),
  group: optional(id),
  toggle: optional(Type.String({ ...id, description: "Toggle another layer on the same board." })),
  focusBoard: optional(Type.String({ ...id, description: "Focus this board on activation." })),
  enabledBy: optional(
    Type.String({ ...id, description: "Enable when this control, or radio group, is checked." })
  ),
  icon: optional(iconName),
  iconPosition: optional(Type.Enum(["left", "right"])),
  activeFill: optional(paint),
  activeColor: optional(paint),
  activeIcon: optional(iconName),
  anchorTo: optional(id),
  placement: optional(Type.Enum(["top", "bottom", "left", "right"])),
  offset: optional(offset),
  alternate: optional(id),
  library: optional(library),
  weight: optional(
    Type.Number({ minimum: 100, maximum: 700, description: "Material Symbols stroke weight, default 200." })
  ),
  path: optional(pathGeometry),
  fitPath: optional(Type.Boolean()),
  viewBox: optional(boxTuple),
  fillRule: optional(Type.Enum(["nonzero", "evenodd"])),
  innerRadius: optional(alpha),
  startAngle: optional(angle),
  sweepAngle: optional(angle),
  polygonCount: optional(Type.Integer({ minimum: 3, maximum: 1024 }))
};
export const layerSchema = Type.Object(
  {
    ...box,
    ...style,
    type: Type.Union(
      [
        "frame",
        "rect",
        "ellipse",
        "text",
        "icon",
        "path",
        "polygon",
        "button",
        "input",
        "checkbox",
        "radio",
        "switch"
      ].map((k) => Type.Literal(k))
    ),
    parent: optional(
      Type.String({ ...id, description: "Earlier frame id. Coordinates are relative to its top-left." })
    )
  },
  strict
);
// A tool call can omit geometry computed by the layout engine. A saved
// document must always contain a complete numeric box for every layer.
const optionalBox = {
  x: optional(point),
  y: optional(point),
  width: optional(length),
  height: optional(length)
};
export const inputLayerSchema = Type.Object({ ...layerSchema.properties, ...optionalBox }, strict);
export type InputLayer = Static<typeof inputLayerSchema>;
const layerLimit = { maxItems: 1500 };
const boardLimit = { minItems: 1, maxItems: 100 };
export const boardSchema = Type.Object(
  {
    ...box,
    name,
    standalone: optional(Type.Boolean()),
    pageId: optional(id),
    pageName: optional(name),
    reflow: optional(Type.Boolean()),
    x: optional(point),
    y: optional(point),
    layers: Type.Array(layerSchema, layerLimit)
  },
  strict
);
const boards = Type.Array(boardSchema, boardLimit);
const title = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: '^[^/\\\\:*?"<>|#%\\u0000-\\u001F\\u007F]+$'
});
export const documentSchema = Type.Object(
  {
    format: Type.Literal(designFormat),
    id: Type.String({ pattern: "^[a-f0-9]{20}$" }),
    title,
    // Offline viewers use the numeric boards only. The editor can restore the
    // authored dimensions, shared components and bindings from this payload.
    media: optional(mediaSchema),
    fonts: optional(fontAssets),
    authoring: optional(
      Type.Object(
        {
          codec: Type.Literal("gzip-base64"),
          source: Type.String({ maxLength: 1048576, pattern: "^[a-zA-Z0-9+/]+=*$" })
        },
        strict
      )
    ),
    boards
  },
  strict
);
// When promoting a live scene, validate the envelope before testing each
// layer against either its exact validated predecessor or the layer schema.
export const envelopeSchema = Type.Object(
  {
    ...documentSchema.properties,
    boards: Type.Array(
      Type.Object({ ...boardSchema.properties, layers: Type.Array(Type.Unknown(), layerLimit) }, strict),
      boardLimit
    )
  },
  strict
);
export type PrototypeDocument = Static<typeof documentSchema>;
export type Board = PrototypeDocument["boards"][number];
export type Layer = Board["layers"][number];
