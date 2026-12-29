import { parse, parseExpressionAt, type AnyNode, type Pattern } from "acorn";
import { object, type Props } from "./design-document.js";

// Only delete a redundant key when both properties belong to the same
// literal. Never remove a call, getter or expression with side effects.
export function redundantProperty(source: string, key: string, keep: string) {
  const pending: unknown[] = [];
  try {
    pending.push(parse(source, { ecmaVersion: "latest" }));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
    return;
  }
  let find: string | undefined;
  function name(node: AnyNode) {
    if (node.type !== "Property" || node.computed || node.kind !== "init") return;
    if (node.key.type === "Identifier") return node.key.name;
    if (node.key.type === "Literal") return node.key.value;
  }
  while (pending.length) {
    const value = pending.pop();
    if (!object(value) || typeof value.type !== "string") continue;
    const node = value as unknown as AnyNode;
    if (node.type === "ObjectExpression" && node.properties.some((prop) => name(prop) === keep)) {
      for (const prop of node.properties) {
        if (prop.type !== "Property" || name(prop) !== key) continue;
        if (find || prop.value.type !== "Literal") return;
        const separator = /^\s*,/.exec(source.slice(prop.end))?.[0] ?? "";
        find = source.slice(prop.start, prop.end) + separator;
      }
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) pending.push(...child);
      else if (object(child)) pending.push(child);
    }
  }
  if (find) return { find, replace: "" };
}

function declare(names: Set<string>, pattern: Pattern) {
  switch (pattern.type) {
    case "Identifier":
      names.add(pattern.name);
      break;
    case "ArrayPattern":
      for (const part of pattern.elements) if (part) declare(names, part);
      break;
    case "ObjectPattern":
      for (const p of pattern.properties) declare(names, p.type === "RestElement" ? p.argument : p.value);
      break;
    case "RestElement":
      declare(names, pattern.argument);
      break;
    case "AssignmentPattern":
      declare(names, pattern.left);
      break;
  }
}

// Only capture declarations that are visible at the end of this evaluation.
// Appending a new line also preserves the guest's original source locations.
export function captureBindings(source: string) {
  const names = new Set<string>();
  try {
    const program = parse(source, { ecmaVersion: "latest", sourceType: "script" });
    for (const item of program.body) {
      if (item.type === "VariableDeclaration") for (const v of item.declarations) declare(names, v.id);
      if (item.type === "FunctionDeclaration") declare(names, item.id);
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
    return source;
  }
  if (!names.size) return source;
  return source + "\n;globalThis.__designCollect({" + [...names].join(",") + "})";
}

// After a long call is compacted the model still needs the parameter order.
// Show only binding names, never default expressions or function bodies.
function argumentName(param: Pattern): string {
  switch (param.type) {
    case "Identifier":
      return param.name;
    case "AssignmentPattern":
      return argumentName(param.left);
    case "RestElement":
      return "..." + argumentName(param.argument);
    case "ObjectPattern":
      return "{…}";
    case "ArrayPattern":
      return "[…]";
    default:
      return "…";
  }
}

export function helperSignatures(helpers: Record<string, string>) {
  let remaining = 1024;
  return Object.keys(helpers)
    .filter((key) => !key.startsWith("__fn"))
    .map((key) => {
      if (!remaining) return key;
      try {
        const fn = parseExpressionAt(helpers[key], 0, { ecmaVersion: "latest" });
        if (fn.type !== "FunctionExpression" && fn.type !== "ArrowFunctionExpression") return key;
        const params = "(" + fn.params.map(argumentName).join(",") + ")";
        if (params.length > 96 || params.length > remaining) return key;
        remaining -= params.length;
        return key + params;
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
        return key;
      }
    });
}

// A helper's source can refer to guest globals or its own parameters, but
// Function.toString cannot capture a factory's private variables. Look for
// unresolved names before promising that a helper will work next time.
function freeNames(code: string) {
  const local = new Set(["arguments"]);
  const used = new Set<string>();
  function visit(node: AnyNode) {
    switch (node.type) {
      case "Identifier":
        used.add(node.name);
        return;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.id) declare(local, node.id);
        for (const p of node.params) declare(local, p);
        break;
      case "VariableDeclarator":
        declare(local, node.id);
        break;
      case "CatchClause":
        if (node.param) declare(local, node.param);
        break;
      case "MemberExpression":
        visit(node.object);
        if (node.computed) visit(node.property);
        return;
      case "Property":
        if (node.computed) visit(node.key);
        visit(node.value);
        return;
    }
    for (const child of Object.values(node) as unknown[]) {
      for (const item of Array.isArray(child) ? child : [child]) {
        if (object(item) && typeof item.type === "string") visit(item as unknown as AnyNode);
      }
    }
  }
  try {
    visit(parse("(" + code + "\n)", { ecmaVersion: "latest" }));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
    return ["<unavailable>"];
  }
  return [...used].filter((name) => !local.has(name));
}

function limit<T>(values: Record<string, T>, count: number, bytes: number, omitted: Set<string>) {
  const result: Record<string, T> = {};
  const sizes = Object.entries(values).map(([key, value]) => ({
    key,
    value,
    bytes: Buffer.byteLength(JSON.stringify({ [key]: value }))
  }));
  for (const item of sizes.sort((a, b) => a.bytes - b.bytes)) {
    if (!count || item.bytes > bytes) {
      omitted.add(item.key);
      continue;
    }
    result[item.key] = item.value;
    count--;
    bytes -= item.bytes;
  }
  return result;
}

export function sessionBindings(
  values: Props,
  functions: Record<string, string>,
  refs: Record<string, string>,
  available: unknown,
  skipped: unknown,
  notices: Set<string>
) {
  const strings = (input: unknown): string[] =>
    Array.isArray(input) ? input.filter((v) => typeof v === "string") : [];
  const omitted = new Set(strings(skipped));
  const globals = limit(values, 128, 24576, omitted);
  const helpers = limit(functions, 64, 32768, omitted);
  const known = new Set([
    ...strings(available),
    ...Object.keys(refs),
    ...Object.keys(globals),
    ...Object.keys(helpers)
  ]);
  const dependencies = Object.entries(helpers).map(([key, code]) => ({ key, needs: freeNames(code) }));
  // Collections of functions are serialized as named guest references.
  for (const [key, item] of Object.entries(globals)) {
    const needs = [...JSON.stringify(item).matchAll(/"\\u0000helper":"([\w$]+)"/g)].map((m) => m[1]);
    if (needs.length) dependencies.push({ key, needs });
  }
  let changed;
  do {
    changed = false;
    for (const { key, needs } of dependencies) {
      if (!known.has(key) || needs.every((name) => known.has(name))) continue;
      delete helpers[key];
      delete globals[key];
      omitted.add(key);
      known.delete(key);
      changed = true;
    }
  } while (changed);
  if (omitted.size)
    notices.add(
      "Not kept for the next batch (closure or large temporary value): " +
        [...omitted].slice(0, 16).join(", ") +
        ". Pass captured values as parameters or use top-level constants."
    );
  return { globals, helpers };
}
