import { captureBindings } from "./design-bindings.js";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { checkData, DesignError, object, type Problem } from "./design-document.js";
import type { DesignEditor } from "./design-editor.js";

export const QuickJS = await newQuickJSWASMModuleFromVariant(variant);
const maxTraffic = 12 * 1024 * 1024;
export const maxScriptBytes = 96 * 1024;

// This function is installed as source in a fresh guest. No closure, evaluator,
// promise, path, browser object or Node handle crosses the JSON bridge.
function installDesignApi(
  source: string,
  refs: Record<string, unknown>,
  helpers: Record<string, string>,
  root: string,
  bridge: (op: string, json: string, line: number) => string
) {
  type Item = Record<string, unknown>;
  type Context = Item & { node: Item; depth: number; skipChildren: () => void };
  type Visitor = (node: Item, context: Context) => unknown;
  const scope = globalThis as typeof globalThis & Record<string, unknown>;
  const stringify = JSON.stringify,
    parse = JSON.parse;
  const location = (stack: string | undefined) => {
    const frames = [...(stack ?? "").matchAll(/(?:<input>|design\.js):(\d+)/g)];
    return Number(frames.at(-1)?.[1] ?? 0);
  };
  const helperRef = "\u0000helper";
  const names = new Map<unknown, string>();
  const call = (op: string, ...args: unknown[]) => {
    const body = stringify(args, (_key, value) => {
      if (typeof value === "number" && !Number.isFinite(value)) throw Error("Use a finite number.");
      if (op === "bindings" && typeof value === "function") {
        let name = names.get(value);
        if (!name) {
          const methods = args[2] as Record<string, string>;
          const fn = restored.get(value) ?? functionSource.call(value);
          if (fn.includes("[native code]")) throw Error("Use plain functions in a saved collection.");
          name = "__fn" + names.size;
          while (Object.hasOwn(methods, name) || Object.hasOwn(scope, name)) name += "_";
          methods[name] =
            /^[a-zA-Z_$][\w$]*\s*\(/.test(fn) && !/^function\b/.test(fn) ? "function " + fn : fn;
          names.set(value, name);
        }
        return { [helperRef]: name };
      }
      if (typeof value === "function" || typeof value === "symbol") throw Error("Use plain design data.");
      return value;
    });
    return parse(bridge(op, body, location(new Error().stack)));
  };
  delete scope.__designBridge;
  const restored = new Map<unknown, string>();
  const functionSource = Function.prototype.toString;
  const evaluate = eval;
  const bind = (final = false) => {
    const current: Record<string, unknown> = Object.create(null);
    const skipped: string[] = [];
    const functions: Record<string, string> = Object.create(null);
    for (const key of Object.keys(scope)) {
      if (original.has(key) || key === "page" || key === "__proto__") continue;
      const value: unknown = Object.getOwnPropertyDescriptor(scope, key)?.value;
      if (final && typeof value === "function") {
        const code = restored.get(value) ?? functionSource.call(value);
        if (!code.includes("[native code]")) {
          functions[key] = code;
          names.set(value, key);
        } else skipped.push(key);
        continue;
      }
      if (typeof value === "string" && value.length <= 128) current[key] = value;
      else if (final && value !== undefined && typeof value !== "symbol") {
        try {
          const encoded: unknown = stringify(value);
          if (typeof encoded === "string" && encoded.length <= 24576) current[key] = value;
          else skipped.push(key);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          skipped.push(key);
        }
      }
    }
    call("bindings", current, final, functions, final ? [...original] : [], skipped);
  };
  // Keep text readable through the input shorthand without duplicating long
  // strings in Print or creating conflicts when a queried node is replaced.
  function readable(node: Item) {
    if (node.content !== undefined && node.text === undefined)
      Object.defineProperty(node, "text", {
        get() {
          return node.content;
        },
        set(value) {
          node.content = value;
        },
        configurable: true
      });
    if (Array.isArray(node.children)) for (const child of node.children) readable(child);
    return node;
  }
  function get(id: unknown = root, visitor?: Visitor | Item, options?: Item) {
    if (typeof id === "function") {
      options = visitor as Item;
      visitor = id as Visitor;
      id = "$document";
    }
    bind();
    if (typeof visitor !== "function") return readable(call("Get", id, visitor ?? {}, false) as Item);
    const { result, parent } = call("Get", id, options ?? {}, true) as {
      result: Context[];
      parent?: Context;
    };
    const ancestors: Context[] = [];
    const selected: unknown[] = [];
    let skip = Infinity;
    for (const item of result) {
      if (item.depth > skip) continue;
      skip = Infinity;
      const ctx: Context = {
        ...item,
        page: item.page ?? root,
        parentCtx: item.depth ? ancestors[item.depth - 1] : parent,
        skipChildren() {
          skip = item.depth;
        }
      };
      ancestors[item.depth] = ctx;
      const value = visitor(readable(item.node), ctx);
      if (value !== undefined) selected.push(value);
    }
    return selected;
  }
  for (const name of [
    "Insert",
    "Update",
    "Copy",
    "Replace",
    "Move",
    "Delete",
    "Print",
    "CheckLayout",
    "Bounds",
    "Children",
    "Names",
    "Assets",
    "LoadFont",
    "WriteAsset",
    "ReadAsset",
    "EditAsset",
    "ScreenshotWeb",
    "ImportWeb",
    "RefreshBrowser",
    "CompareWeb",
    "ConvertToLayers",
    "Generate",
    "Libraries",
    "Import",
    "Link",
    "Unlink",
    "Pages",
    "Selection",
    "SetVariables",
    "GetVariables",
    "Title",
    "Export",
    "TakeScreenshot",
    "FindEmptySpace",
    "Play"
  ])
    scope[name] = (...args: unknown[]) => call(name, ...args);
  scope.Get = get;
  scope.Problems = (id = root) =>
    get(id, (node, ctx) => (ctx.problems ? { id: node.id, problems: ctx.problems } : undefined), {
      resolveInstances: true
    });
  scope.page = root;
  Object.defineProperty(scope, "document", { value: "$document" });
  // Lexical bindings are visible only inside this evaluation. An appended
  // expression captures just its top level, never locals of loops or blocks.
  scope.__designCollect = (items: Item) => {
    for (const [key, value] of Object.entries(items)) {
      if (!original.has(key) && key !== "__proto__") scope[key] = value;
    }
  };
  const original = new Set(Object.getOwnPropertyNames(scope));
  // Restore a helper lazily only when a script calls it. Never execute code
  // from the document while loading it or while inspecting the canvas.
  for (const [key, code] of Object.entries(helpers)) {
    if (key in scope) continue;
    let fn: unknown;
    const invoke = (...values: unknown[]) => {
      fn ??= evaluate("(" + code + "\n)");
      if (typeof fn !== "function") throw Error("Redefine drawing helper " + key + ".");
      return Reflect.apply(fn, undefined, values) as unknown;
    };
    restored.set(invoke, code);
    scope[key] = invoke;
  }
  // Nested data may reference a named helper. Restore only wrappers
  // installed here, entirely in the guest. No source in an object is run.
  function restore(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(restore);
    if (value === null || typeof value !== "object") return value;
    const items = Object.entries(value);
    if (items.length === 1 && items[0][0] === helperRef) {
      const key: unknown = items[0][1];
      if (typeof key === "string" && restored.has(scope[key])) return scope[key];
    }
    return Object.fromEntries(items.map(([key, item]) => [key, restore(item)]));
  }
  for (const [key, value] of Object.entries(refs)) if (!(key in scope)) scope[key] = restore(value);
  try {
    const completion = evaluate(source);
    if (completion instanceof Promise) throw new Error("Use synchronous design operations.");
    bind(true);
    return "";
  } catch (error) {
    const failure = error as Error | undefined;
    return stringify({
      line: Number(/(?:<input>|design\.js):(\d+)/.exec(failure?.stack ?? "")?.[1] ?? 0),
      column: Number(/(?:<input>|design\.js):\d+:(\d+)/.exec(failure?.stack ?? "")?.[1] ?? 0),
      name: String(failure?.name ?? "Error").slice(0, 48),
      message: String(failure?.message ?? error).slice(0, 320)
    });
  }
}

// Offer a concrete edit only for a simple mistake. Syntax suggestions are
// compiled in the guest without executing the modified script.
function diagnose(problem: Problem, name: unknown, source: string, parses: (code: string) => boolean) {
  const lines = source.split("\n");
  const row = lines[(problem.line ?? 0) - 1] ?? "";
  if (name === "SyntaxError" && problem.line && problem.column) {
    const at = problem.column - 1;
    const token = row.charAt(at);
    if (token && "}]),;".includes(token)) {
      const start = Math.max(0, at - 48);
      const find = row.slice(start, at + 17);
      const replace = row.slice(start, at) + row.slice(at + 1, at + 17);
      lines[problem.line - 1] = row.slice(0, at) + row.slice(at + 1);
      if (parses(lines.join("\n"))) {
        problem.hint = "Removing this " + token + " passes the syntax check. Apply the edit to retry.";
        problem.edit = { find, replace };
      }
    }
  } else if (name === "TypeError" && problem.message.includes("undefined")) {
    const get = /\b(Get\(\s*[\w'".@-]+\s*(?:,\s*\{[^{}()]{0,120}\})?\s*\))\s*\[\s*0\s*\]/;
    const mistake = get.exec(row) ?? get.exec(source);
    const last = /\b([a-zA-Z_]\w{0,63})\.children\[\s*\1\.children\.length\s*-\s*1\s*\]/.exec(row);
    if (last) {
      problem.hint =
        "Insert returns a string ID. Use Children(id) for child IDs, Get(id) for data and Update(id, patch) to change a node.";
      problem.edit = { find: last[0], replace: "Children(" + last[1] + ").at(-1)" };
    } else if (mistake) {
      problem.hint =
        "Get(id, options) returns one node. Use .children[0] for the first child or Bounds(id) for measured positions.";
      problem.edit = { find: mistake[0], replace: mistake[1] };
    } else if (row.includes(".children")) {
      problem.hint =
        "Insert returns a string ID. Use Children(id) for child IDs or Get(id).children for node data.";
    }
  } else if (name === "ReferenceError") {
    const key = /^'([A-Za-z_]\w{0,63})' is not defined/.exec(problem.message)?.[1];
    const ref =
      key &&
      [
        ...row.matchAll(/\b(focusBoard|toggle|alternate|anchorTo|enabledBy)\s*:\s*([A-Za-z_]\w{0,63})\b/g)
      ].find((m) => m[2] === key);
    if (ref) {
      problem.hint =
        "Use a quoted @name for a later target. Bind the name in a subsequent Insert to finish linking.";
      problem.edit = { find: ref[0], replace: ref[1] + ":'@" + key + "'" };
    } else problem.hint = "Check design_context for saved IDs and helpers. For a later link use '@name'.";
  }
  return problem;
}

export function runDesignScript(editor: DesignEditor, source: string, signal?: AbortSignal) {
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(48 * 1024 * 1024);
  runtime.setMaxStackSize(128 * 1024);
  const deadline = performance.now() + 3500;
  const interrupted = () => !!signal?.aborted || performance.now() >= deadline;
  runtime.setInterruptHandler(interrupted);
  editor.interrupted = interrupted;
  const vm = runtime.newContext();
  let failure: DesignError | undefined;
  const bindings = () => JSON.stringify({ ...editor.globals, ...editor.source.refs });
  const previousBindings = bindings();
  const previousHelpers = JSON.stringify(editor.helpers);
  let calls = 0,
    traffic = 0;
  try {
    vm.newFunction("__designBridge", (name, body, location) => {
      let op = "",
        line = 0;
      try {
        if (failure) throw failure;
        if (++calls > 12000 || interrupted()) throw new Error("Batch exceeded its time or operation budget.");
        if (vm.typeof(name) !== "string" || vm.typeof(body) !== "string" || vm.typeof(location) !== "number")
          throw new Error("Invalid design operation.");
        op = vm.getString(name).slice(0, 40);
        line = vm.getNumber(location);
        const json = vm.getString(body);
        traffic += Buffer.byteLength(json);
        // Asset operations carry a full text file plus JSON escaping and edit metadata.
        const limit =
          op === "WriteAsset" || op === "EditAsset"
            ? 2 * 1024 * 1024 + 4096
            : op === "bindings"
              ? 2 * 1024 * 1024
              : 256 * 1024;
        if (traffic > maxTraffic || json.length > limit) throw new Error("Design operation too large.");
        const args: unknown = JSON.parse(json);
        if (!Array.isArray(args)) throw new Error("Expected operation arguments.");
        checkData(args);
        const result = JSON.stringify(editor.run(op, args, line) ?? null);
        traffic += Buffer.byteLength(result);
        if (traffic > maxTraffic) throw new Error("Query fewer nodes at a time.");
        return vm.newString(result);
      } catch (error) {
        const problems: Problem[] =
          error instanceof DesignError
            ? error.problems
            : [
                {
                  phase: "operation",
                  code: "invalid_operation",
                  message: error instanceof Error ? error.message : String(error)
                }
              ];
        failure ??= new DesignError(problems.map((p) => ({ op, line, ...p })));
        return { error: vm.newError({ name: "DesignError", message: failure.message.slice(0, 320) }) };
      }
    }).consume((h) => vm.setProp(vm.global, "__designBridge", h));
    // Literal JS encoded as data. The indirect eval lives wholly inside QuickJS.
    const sdk =
      "(" +
      installDesignApi.toString() +
      ")(" +
      JSON.stringify(captureBindings(source)) +
      "," +
      previousBindings +
      "," +
      previousHelpers +
      "," +
      JSON.stringify(editor.page) +
      ",globalThis.__designBridge)";
    const result = vm.evalCode(sdk, "design-sdk.js", { type: "global" });
    if (result.error) {
      result.error.dispose();
      signal?.throwIfAborted();
      throw (
        failure ??
        new DesignError([
          {
            phase: "script",
            code: "resource_limit",
            message: "Script exceeded the time, stack or memory limit. Split the last batch."
          }
        ])
      );
    }
    const error = result.value.consume((h) => (vm.typeof(h) === "string" ? vm.getString(h) : "invalid"));
    if (failure) throw failure;
    if (error) {
      const parsed: unknown = JSON.parse(error);
      if (object(parsed) && typeof parsed.message === "string") {
        const problem = diagnose(
          {
            phase: "script",
            code: parsed.name === "SyntaxError" ? "syntax" : "script_error",
            message: parsed.message,
            line: typeof parsed.line === "number" ? parsed.line : undefined,
            column: typeof parsed.column === "number" && parsed.column > 0 ? parsed.column : undefined
          },
          parsed.name,
          source,
          (code) => {
            const attempt = vm.evalCode(code, "design.js", { type: "global", compileOnly: true });
            const ok = !attempt.error;
            attempt.dispose();
            return ok;
          }
        );
        throw new DesignError([problem]);
      }
      throw new Error("Invalid design script result.");
    }
    if (runtime.hasPendingJob())
      throw new Error("Design scripts are synchronous. Remove async functions and promises.");
    if (
      calls === 1 &&
      !editor.notices.size &&
      previousBindings === bindings() &&
      previousHelpers === JSON.stringify(editor.helpers)
    )
      throw new DesignError([
        {
          phase: "input",
          code: "empty_batch",
          message:
            "No design operation ran. Send actual JavaScript, e.g. Print(Get(page)), or use the editId and edits from a failed batch."
        }
      ]);
    signal?.throwIfAborted();
  } finally {
    editor.interrupted = undefined;
    vm.dispose();
    runtime.dispose();
  }
}
