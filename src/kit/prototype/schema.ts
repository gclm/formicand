import { Type, type Static } from "typebox";

const strict = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$" });
const name = Type.String({ minLength: 1, maxLength: 100 });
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
    gap: optional(spacing),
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
        [Type.Literal("start"), Type.Literal("center"), Type.Literal("end"), Type.Literal("stretch")],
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
const box = {
  ...outline,
  ...effects,
  layout: optional(layout),
  id,
  ...boundsSchema.properties,
  fill: optional(paint),
  radius: optional(Type.Number({ minimum: 0, maximum: 8192 }))
};
const fontFamily = Type.Enum(["sans", "text", "mono"], { type: "string" });
const style = {
  fontFamily: optional(fontFamily),
  name: optional(name),
  text: optional(Type.String({ maxLength: 8000 })),
  color: optional(paint),
  fontSize: optional(Type.Number({ minimum: 4, maximum: 500 })),
  fontWeight: optional(Type.Integer({ minimum: 100, maximum: 900 })),
  align: optional(Type.Union([Type.Literal("left"), Type.Literal("center"), Type.Literal("right")])),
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
  hidden: optional(Type.Boolean()),
  checked: optional(Type.Boolean()),
  group: optional(id),
  toggle: optional(Type.String({ ...id, description: "Toggle another layer on the same board." })),
  focusBoard: optional(Type.String({ ...id, description: "Focus this board on activation." })),
  enabledBy: optional(
    Type.String({ ...id, description: "Enable when this control, or radio group, is checked." })
  ),
  icon: optional(iconName),
  library: optional(library),
  weight: optional(
    Type.Number({ minimum: 100, maximum: 700, description: "Material Symbols stroke weight, default 200." })
  ),
  path: optional(Type.String({ maxLength: 12000, pattern: "^[Mm][MmLlHhVvCcSsQqTtAaZzEe0-9.,+ \\-]+$" }))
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
    format: Type.Literal("formicand.open-pencil/1"),
    id: Type.String({ pattern: "^[a-f0-9]{20}$" }),
    version: Type.Integer({ minimum: 1, maximum: 9999999 }),
    title,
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
export const designParameters = Type.Object(
  {
    action: Type.Union(
      ["guide", "style", "create", "inspect", "screenshot", "revise", "list", "icons"].map((k) =>
        Type.Literal(k)
      )
    ),
    topics: optional(
      Type.Array(
        Type.Enum(
          [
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
          ],
          { type: "string" }
        ),
        {
          minItems: 1,
          maxItems: 4,
          uniqueItems: true,
          description: "Load focused design guides alone or with a named style."
        }
      )
    ),
    style: optional(
      Type.String({
        minLength: 1,
        maxLength: 80,
        description:
          "Action style lists directions. Call again with a style name for composition and reusable values."
      })
    ),
    palette: optional(
      Type.String({ minLength: 1, maxLength: 64, description: "Optional palette name from style." })
    ),
    fonts: optional(
      Type.Object(
        {
          headings: optional(fontFamily),
          body: optional(fontFamily),
          data: optional(fontFamily),
          captions: optional(fontFamily)
        },
        strict
      )
    ),
    elevation: optional(
      Type.Enum(["Gentle Lift", "Sharp Depth", "Soft Cloud", "Soft Lift", "Flat"], { type: "string" })
    ),
    nodeIds: optional(
      Type.Array(id, {
        minItems: 1,
        maxItems: 4,
        uniqueItems: true,
        description:
          "For screenshot, one image per board or layer id, in order. Omit to see the whole design."
      })
    ),
    detail: optional(
      Type.Boolean({ description: "For screenshot: longest edge up to 1440 px instead of 400 px." })
    ),
    title: optional(title),
    artifactPath: optional(
      Type.String({
        maxLength: 512,
        description:
          "Task-relative path from the previous result or review. Required for inspect, screenshot and revise."
      })
    ),
    boardId: optional(Type.String({ ...id, description: "Inspect or screenshot a single board." })),
    library: optional(
      Type.Enum(iconLibraries, {
        type: "string",
        description: "Filter action icons only. For create or revise set library on each icon layer."
      })
    ),
    query: optional(
      Type.String({
        maxLength: 80,
        description: "English keywords for icons or the style index. Omit library to search all icon sets."
      })
    ),
    limit: optional(Type.Integer({ minimum: 1, maximum: 100 })),
    offset: optional(Type.Integer({ minimum: 0, maximum: 100000 })),
    boards: optional(
      Type.Array(
        Type.Object({ ...boardSchema.properties, layers: Type.Array(inputLayerSchema, layerLimit) }, strict),
        boardLimit
      )
    ),
    changes: optional(
      Type.Array(
        Type.Object(
          {
            id,
            ...optionalBox,
            layout: box.layout,
            ...effects,
            fill: box.fill,
            radius: box.radius,
            ...outline,
            ...style
          },
          strict
        ),
        {
          minItems: 1,
          maxItems: 2000,
          description:
            "Patch by id. Omitted fields stay unchanged. Supply a whole layout or gradient to replace it. Boards accept geometry, name, layout and paint."
        }
      )
    ),
    remove: optional(
      Type.Array(id, { maxItems: 500, description: "Remove these boards or layers with their children." })
    )
  },
  strict
);
export type DesignRequest = Static<typeof designParameters>;
