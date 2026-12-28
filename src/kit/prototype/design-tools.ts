import { Type, type Static } from "typebox";

const strict = { additionalProperties: false };
const doc = Type.Optional(
  Type.String({
    description:
      "ID from design_context. Omit for the current document. Use new only to start another design."
  })
);
const optional = Type.Optional;
export const executeParameters = Type.Object(
  {
    description: optional(Type.String({ description: "Short label for the user." })),
    doc,
    duplicate: optional(
      Type.Boolean({
        description: "Copy the selected design into a new independent document before running input."
      })
    ),
    undo: optional(Type.Boolean({ description: "Undo this session's last saved edit. Use alone." })),
    input: optional(
      Type.String({
        description:
          "Short JavaScript batch. Prefer single quotes. Split long scripts between calls. Names and helpers persist."
      })
    ),
    editId: optional(Type.String({ description: "Failed batch to patch. Omit input." })),
    edits: optional(
      Type.Array(
        Type.Object(
          {
            find: Type.String({ description: "Exact unique text after prior edits." }),
            replace: Type.String(),
            all: optional(Type.Boolean())
          },
          strict
        ),
        { minItems: 1 }
      )
    )
  },
  strict
);
export const contextParameters = Type.Object(
  {
    doc,
    editId: optional(Type.String({ description: "Read one source line of a failed batch." })),
    line: optional(Type.Integer({ minimum: 1 })),
    offset: optional(Type.Integer({ minimum: 0 }))
  },
  strict
);
export type ContextRequest = Static<typeof contextParameters>;
export const helpParameters = Type.Object(
  {
    topic: Type.String({ description: "One topic or a comma list, e.g. views,overlay,Play." }),
    query: optional(Type.String())
  },
  strict
);
export const styleParameters = Type.Object(
  {
    name: optional(Type.String()),
    palette: optional(Type.String()),
    topics: optional(Type.Array(Type.String()))
  },
  strict
);

export type ExecuteRequest = Static<typeof executeParameters>;
