import { build } from "esbuild";
import { Code } from "typebox/compile";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const schema = fileURLToPath(new URL("../src/kit/prototype/schema.ts", import.meta.url));

// TypeBox's interpreter rebuilds the field-name pattern for every layer.
// Bundle the repository schema directly so standalone web builds and watch
// mode never read stale dist files. Only static code ships to the renderer.
export async function layerValidator() {
  const result = await build({
    entryPoints: [schema],
    write: false,
    platform: "node",
    format: "esm",
    bundle: true,
    metafile: true
  });
  const source = Buffer.from(result.outputFiles[0].contents).toString("base64");
  const { layerSchema } = await import("data:text/javascript;base64," + source);
  const { Code: code, External } = Code(layerSchema);
  // Code() keeps regular expressions as external bindings. Fail the build
  // if a future schema needs a different kind of binding.
  const variables = External.variables.map((value) => {
    if (!(value instanceof RegExp)) throw new Error("Unexpected prototype schema binding");
    return value.toString();
  });
  return {
    contents: `${code}
SetExternal({ variables: [${variables.join(",")}] });
export { Check as checkLayer };`,
    watchFiles: Object.keys(result.metafile.inputs)
      .filter((file) => !file.includes("node_modules/"))
      .map((file) => resolve(file))
  };
}
