import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import { extract } from "tar";

// v0.10.8 release assets and SHA256SUMS, checked before unpacking (including cached archives).
const version = "0.10.8";
const assets = {
  "darwin-arm64": [
    "darwin-aarch64.tar.gz",
    "10726e5ff6c75bfad63089ad52e3768f79edf0dda1507a989497ce78aeaad41d"
  ],
  "darwin-x64": ["darwin-x86_64.tar.gz", "24fcd884e2c8482cd3bc27bba11b731601fb165069df2e0ab86991f61a332079"],
  "linux-arm64": ["linux-aarch64.tar.gz", "104048bec1c883aabb33b96f9b0d710314e55ba75404599be9d49ee651d48215"],
  "linux-x64": ["linux-x86_64.tar.gz", "c7a7c274956175d2a299183607760569afd9fd5a3abd284d883bc7963b01d28b"],
  "win32-x64": ["windows-x86_64.zip", "a98802405543062a6d577daef548270006f7cd918797890497bff3441b729fe6"]
};

export async function prepareOmnisession(root = process.cwd()) {
  const platform = process.platform + "-" + process.arch;
  const asset = assets[platform];
  if (!asset) throw new Error("OmniSession 未提供此平台的安装包 " + platform);
  const [file, expected] = asset;
  const cache = join(root, ".tmp", "omnisession", version);
  const archive = join(cache, "omni-" + file);
  const target = join(root, "dist", "src", "omnisession-bin");
  const sha = (data) => createHash("sha256").update(data).digest("hex");
  let bytes = await readFile(archive).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!bytes || sha(bytes) !== expected) {
    const release = "https://github.com/bvolpato/omnisession/releases/download/v" + version;
    const response = await fetch(release + "/omni-" + file, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error("OmniSession 下载失败 HTTP " + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
    if (sha(bytes) !== expected) throw new Error("OmniSession 安装包校验失败");
    await mkdir(cache, { recursive: true });
    const temporary = archive + "." + process.pid;
    await writeFile(temporary, bytes);
    await rename(temporary, archive);
  }
  await mkdir(target, { recursive: true });
  if (platform === "win32-x64") {
    const zip = await JSZip.loadAsync(bytes);
    for (const name of ["omni.exe", "LICENSE"])
      await writeFile(join(target, name), await zip.file(name).async("nodebuffer"));
  } else {
    await extract({ cwd: target, file: archive, strict: true }, ["omni", "LICENSE"]);
    await chmod(join(target, "omni"), 0o755);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await prepareOmnisession();
}
