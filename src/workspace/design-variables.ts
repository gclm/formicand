import { Check } from "typebox/value";
import { inputLayerSchema } from "../kit/prototype/schema.js";
import { sameValue } from "../kit/prototype/scene.js";
import { DesignError, object, record, type NodeEntry, type Props } from "./design-document.js";

export type Theme = Record<string, string>;
type Value = string | number | boolean;
type Definition = { type: string; choices: { value: Value; theme: Theme }[] };
const fallback: Record<string, Value> = { number: 0, boolean: false, string: "", color: "#000000" };
// Prices and prose such as "$49 / month" stay literal. A declared token
// can still have spaces or start with a digit.
const variable = /^\\$[\\p{L}_][\\p{L}\\p{N}._/-]{0,126}$/u;
const key = /^[^$:\s][^:\n]{0,126}$/;

export function themeOf(data: unknown): Theme {
  if (data === undefined) return {};
  const result: Theme = {};
  for (const [axis, label] of Object.entries(record(data, "theme"))) {
    if (!key.test(axis) || typeof label !== "string" || !label.trim() || label.length > 128)
      throw new Error("Use a theme such as {mode:'dark',density:'compact'}.");
    result[axis] = label;
  }
  return result;
}

export function setVariables(current: Props, changes: Props, replace: unknown) {
  if (replace !== undefined && typeof replace !== "boolean")
    throw new Error("SetVariables takes an optional replace boolean.");
  const next = replace ? {} : { ...current };
  for (const [name, definition] of Object.entries(changes)) {
    if (definition === null) {
      delete next[name];
      continue;
    }
    const previous = next[name];
    if (!object(definition)) {
      next[name] = {
        type: typeof definition === "string" && definition.startsWith("#") ? "color" : typeof definition,
        value: definition
      };
    } else if (
      Array.isArray(definition.value) &&
      object(previous) &&
      previous.type === definition.type &&
      Array.isArray(previous.value)
    ) {
      // Updating a swatch in one mode leaves other modes and their default order intact.
      const entries: unknown[] = [...previous.value];
      for (const entry of definition.value) {
        const theme = themeOf(record(entry, name).theme);
        const index = entries.findIndex((candidate) =>
          sameValue(theme, themeOf(record(candidate, name).theme))
        );
        if (index < 0) entries.push(entry);
        else entries[index] = entry;
      }
      next[name] = { ...definition, value: entries };
    } else next[name] = definition;
  }
  new Variables(next);
  return next;
}

export class Variables {
  readonly themes: Record<string, string[]> = {};
  readonly defaults: Theme = {};
  private definitions = new Map<string, Definition>();
  readonly inherited = new Map<string, Theme>();
  readonly tokens = new Map<string, Set<string>>();
  private isToken(value: string) {
    return variable.test(value) || (value.startsWith("$") && Object.hasOwn(this.data, value.slice(1)));
  }
  constructor(private data: Props) {
    for (const [name, def] of Object.entries(data)) {
      if (
        !key.test(name) ||
        !object(def) ||
        typeof def.type !== "string" ||
        !Object.hasOwn(fallback, def.type) ||
        Object.keys(def).some((k) => k !== "type" && k !== "value")
      )
        throw new Error("Invalid variable " + name + ". Use {accent:{type:'color',value:'#AA492B'}}.");
      const type = def.type;
      const values: unknown[] = Array.isArray(def.value) ? def.value : [{ value: def.value }];
      if (!values.length || values.length > 256) throw new Error("Use 1–256 values for $" + name + ".");
      const choices: Definition["choices"] = [];
      for (const item of values) {
        const entry = record(item, name);
        const { value } = entry;
        const ref = typeof value === "string" && this.isToken(value);
        if (
          (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
          (!ref &&
            (type === "color" ? !Check(inputLayerSchema.properties.color, value) : typeof value !== type)) ||
          (typeof value === "string" && value.length > 8000) ||
          Object.keys(entry).some((k) => k !== "theme" && k !== "value")
        )
          throw new Error("Invalid " + type + " value for $" + name + ".");
        const theme = themeOf(entry.theme);
        for (const [axis, label] of Object.entries(theme)) {
          const labels = Object.hasOwn(this.themes, axis) ? this.themes[axis] : [];
          if (!labels.length) this.defaults[axis] = label;
          if (!labels.includes(label)) labels.push(label);
          this.themes[axis] = labels;
        }
        choices.push({ value, theme });
      }
      this.definitions.set(name, { type, choices });
    }
    // Check every alias, including modes that no frame currently displays.
    const checked = new Set<string>();
    const visit = (name: string, stack: string[]) => {
      if (stack.includes(name) || stack.length > 32)
        throw new Error("Cyclic or too deep variable reference $" + [...stack, name].join(" → $") + ".");
      if (checked.has(name)) return;
      const { type, choices } = this.definitions.get(name)!;
      for (const { value } of choices) {
        if (typeof value !== "string" || !this.isToken(value)) continue;
        const target = value.slice(1);
        if (this.definitions.get(target)?.type !== type)
          throw new Error("$" + name + " needs a " + type + " variable. Check " + value + ".");
        visit(target, [...stack, name]);
      }
      checked.add(name);
    };
    for (const name of this.definitions.keys()) visit(name, []);
  }

  resolve(props: Props, theme: Theme, nodeId?: string): Props {
    const token = (name: string): Value => {
      const entry = this.definitions.get(name);
      if (!entry)
        throw new Error(
          "Undefined variable $" + name + ". Use SetVariables first. Escape literal $ with $$."
        );
      let value = fallback[entry.type];
      for (const choice of entry.choices)
        if (Object.entries(choice.theme).every(([axis, label]) => theme[axis] === label))
          value = choice.value;
      return typeof value === "string" && this.isToken(value) ? token(value.slice(1)) : value;
    };
    const walk = (value: unknown): unknown => {
      if (typeof value === "string" && value.startsWith("$$")) return value.slice(1);
      if (typeof value === "string" && this.isToken(value)) {
        if (nodeId) {
          const names = this.tokens.get(nodeId) ?? new Set<string>();
          names.add(value);
          this.tokens.set(nodeId, names);
        }
        return token(value.slice(1));
      }
      if (Array.isArray(value)) return value.map(walk);
      if (!object(value)) return value;
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, k === "context" || k === "metadata" ? v : walk(v)])
      );
    };
    return record(walk(props), "resolved properties");
  }

  apply(nodes: NodeEntry[], lines: Map<string, number>) {
    const inherited = this.inherited;
    return nodes.map((node) => {
      try {
        const base = inherited.get(node.parent) ?? this.defaults;
        const theme = node.props.theme === undefined ? base : { ...base, ...themeOf(node.props.theme) };
        inherited.set(node.id, theme);
        const props = this.resolve(node.props, theme, node.id);
        if (
          ["switch", "radio", "checkbox"].includes(String(props.type)) &&
          props.activeFill === undefined &&
          this.definitions.get("accent")?.type === "color"
        )
          props.activeFill = this.resolve({ accent: "$accent" }, theme, node.id).accent;
        return { ...node, props };
      } catch (error) {
        throw new DesignError([
          {
            phase: "validation",
            code: "invalid_variable",
            line: lines.get(node.id),
            nodeId: node.id,
            message: error instanceof Error ? error.message : String(error)
          }
        ]);
      }
    });
  }
}
