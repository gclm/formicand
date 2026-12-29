import { Check } from "typebox/value";
import { layerSchema, type Layer } from "./schema.js";

// The web build emits a static equivalent from the same TypeBox schema.
export function checkLayer(value: unknown): value is Layer {
  return Check(layerSchema, value);
}
