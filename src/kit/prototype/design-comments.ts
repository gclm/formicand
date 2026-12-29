import { Type, type Static } from "typebox";

const coordinate = Type.Number({ minimum: -1_000_000, maximum: 1_000_000 });
const strict = { additionalProperties: false };
const doc = Type.String({ pattern: "^[a-f0-9]{20}$" });
const common = {
  action: Type.Enum(["list", "create", "reply", "resolve", "reopen"]),
  status: Type.Optional(
    Type.Enum(["open", "resolved", "all"], {
      description: "List defaults to open. A threadId selects one thread regardless of status."
    })
  ),
  threadId: Type.Optional(Type.String({ pattern: "^c[a-f0-9]{32}$" })),
  nodeId: Type.Optional(Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$" })),
  x: Type.Optional(coordinate),
  y: Type.Optional(coordinate),
  body: Type.Optional(Type.String({ minLength: 1, maxLength: 4995 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, description: "Continue a list at nextOffset." }))
};
export const designCommentParameters = Type.Object(
  {
    doc: Type.Optional(doc),
    ...common
  },
  strict
);
export type DesignCommentRequest = Static<typeof designCommentParameters>;

// Client-only data never enters a model's request or the review prompt.
export const clientCommentParameters = Type.Object(
  {
    doc,
    ...common,
    requestId: Type.Optional(Type.String({ pattern: "^[a-f0-9-]{32,36}$" })),
    digest: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
    bounds: Type.Optional(
      Type.Object(
        {
          x: coordinate,
          y: coordinate,
          width: Type.Number({ exclusiveMinimum: 0, maximum: 16384 }),
          height: Type.Number({ exclusiveMinimum: 0, maximum: 16384 })
        },
        strict
      )
    ),
    image: Type.Optional(Type.String({ maxLength: 3 * 1024 * 1024 }))
  },
  strict
);
