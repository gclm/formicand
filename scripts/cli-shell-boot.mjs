import { realpathSync } from "node:fs";
import { channel } from "node:diagnostics_channel";
import { pathToFileURL } from "node:url";
import { installCliSourceHooks, preflightCliShell } from "./cli-shell-compatibility.mjs";
import { reportCliStartupError } from "./cli-startup-error.mjs";

// An ordinary entry keeps the hook local, without inheritable preload flags.
try {
  const executable = process.argv[2];
  const entryURL = pathToFileURL(realpathSync(executable)).href;
  installCliSourceHooks(preflightCliShell().targets);
  process.argv = [process.execPath, executable, ...process.argv.slice(3)];
  // The heap limit already applies here. Code that hands process.execArgv to a Worker would be refused:
  // Node accepts no V8 flags there.
  process.execArgv = [];
  // Pi redirects extension stdout to stderr in RPC mode. The resident host
  // also consumes native tool activity and quota reports as JSON lines.
  if (process.env.FORMICAND_MAIN_LOCAL && process.env.FORMICAND_MAIN_RESIDENT === "1") {
    const output = process.stdout.write.bind(process.stdout);
    channel("formicand.main.local").subscribe((event) => output(JSON.stringify(event) + "\n"));
  }
  await import(entryURL);
} catch (error) {
  reportCliStartupError(error);
  process.exitCode = 1;
}
