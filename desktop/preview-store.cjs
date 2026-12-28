const { createHash, randomBytes } = require("node:crypto");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const { join } = require("node:path");
const { homedir } = require("node:os");

const day = 86400000;
const maxEntry = 64 * 1024 * 1024;
const digest = (value) => createHash("sha256").update(value).digest("hex");

// Outside the workspace, profile backups and the backend's disk usage totals.
function previewFolder(profile) {
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches")
      : process.platform === "win32"
        ? process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local")
        : process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "formicand-previews-" + digest(profile));
}

// A single desktop owns the profile. Serialize disk operations, never network
// reads. The directory is the index; mtime records the last verified hit.
function createPreviewStore(folder, { limit = 1024 ** 3, ttl = 30 * day, count = 8192 } = {}) {
  const entries = new Map();
  let bytes = 0,
    mediaBytes = 0,
    loaded = false,
    pairing = 0,
    epoch = 0;
  let queue = Promise.resolve();
  function run(action) {
    const task = queue.then(async () => {
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      if (!(await fs.lstat(folder)).isDirectory()) throw new Error("Invalid preview directory");
      if (!loaded) {
        entries.clear();
        bytes = 0;
        mediaBytes = 0;
        for (const name of await fs.readdir(folder)) {
          const path = join(folder, name);
          if (/^[a-f0-9]{64}\.tmp$/.test(name)) {
            await fs.unlink(path);
          } else if (/^[lrm]-[a-f0-9]{64}$/.test(name)) {
            const stat = await fs.lstat(path);
            if (!stat.isFile() || stat.size > maxEntry + 1024 || stat.size < 130 || stat.nlink !== 1) {
              await fs.unlink(path);
              continue;
            }
            entries.set(name, { size: stat.size, at: stat.mtimeMs });
            bytes += stat.size;
            if (name.startsWith("m-")) mediaBytes += stat.size;
          }
        }
        await trim();
        loaded = true;
      }
      return action();
    });
    queue = task.then(
      () => undefined,
      () => {
        loaded = false;
      }
    );
    return task;
  }
  async function drop(key) {
    const item = entries.get(key);
    if (!item) return;
    await fs.rm(join(folder, key), { force: true });
    bytes -= item.size;
    if (key.startsWith("m-")) mediaBytes -= item.size;
    entries.delete(key);
  }
  async function trim() {
    const target = bytes > limit ? limit * 0.8 : limit;
    const cutoff = Date.now() - ttl;
    const ordered = [...entries].sort((a, b) => a[1].at - b[1].at);
    // Leave room for text and thumbnails even after a long video.
    const mediaTarget = mediaBytes > limit / 4 ? limit / 5 : limit / 4;
    for (const [key] of ordered) {
      if (mediaBytes <= mediaTarget) break;
      if (key.startsWith("m-")) await drop(key);
    }
    for (const [key, item] of ordered) {
      if (item.at >= cutoff && bytes <= target && entries.size <= count) break;
      await drop(key);
    }
  }
  function begin(identity, remote, media = false) {
    const key = (media ? "m-" : remote ? "r-" : "l-") + digest(identity);
    const started = epoch,
      pair = pairing;
    return {
      current: () => started === epoch,
      paired: () => pair === pairing,
      drop: () => run(() => started === epoch && drop(key)),
      // Only a validator crosses the network. Do not hold a large body in
      // memory while authorization or a slow remote read is outstanding.
      version: () =>
        run(async () => {
          const item = entries.get(key);
          if (!item || started !== epoch) return;
          if (item.at < Date.now() - ttl) return drop(key);
          if (item.version) return item.version;
          const handle = await fs.open(join(folder, key), constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            const header = Buffer.alloc(64);
            await handle.read(header, 0, 64, 64);
            const version = header.toString("utf8");
            if (/^[a-f0-9]{64}$/.test(version)) return version;
          } finally {
            await handle.close();
          }
          return drop(key);
        }),
      read: () =>
        run(async () => {
          const item = entries.get(key);
          if (!item || started !== epoch) return;
          if (item.at < Date.now() - ttl) return drop(key);
          const path = join(folder, key);
          const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
          let data;
          try {
            const stat = await handle.stat();
            if (stat.isFile() && stat.size === item.size && stat.nlink === 1) data = await handle.readFile();
          } finally {
            await handle.close();
          }
          if (!data) return drop(key);
          const check = createHash("sha256").update(key).update(data.subarray(64)).digest("hex");
          const end = data.indexOf(10, 128);
          const version = data.toString("utf8", 64, 128);
          const type = data.toString("utf8", 128, end);
          if (
            data.toString("utf8", 0, 64) !== check ||
            end < 129 ||
            end > 640 ||
            !/^[a-f0-9]{64}$/.test(version) ||
            !/^[ -~]+$/.test(type)
          )
            return drop(key);
          return { version, type, body: data.subarray(end + 1) };
        }),
      touch: () =>
        run(async () => {
          const item = entries.get(key);
          if (!item || started !== epoch) return;
          const now = new Date();
          const flags = process.platform === "win32" ? constants.O_RDWR : constants.O_RDONLY;
          const handle = await fs.open(join(folder, key), flags | constants.O_NOFOLLOW);
          try {
            await handle.utimes(now, now);
          } finally {
            await handle.close();
          }
          item.at = now.getTime();
        }),
      write: (version, type, body) =>
        run(async () => {
          if (
            started !== epoch ||
            body.length > maxEntry ||
            !/^[a-f0-9]{64}$/.test(version) ||
            !/^[ -~]{1,512}$/.test(type)
          )
            return;
          const header = version + type + "\n";
          const check = createHash("sha256").update(key).update(header).update(body).digest("hex");
          const size = check.length + header.length + body.length;
          if (size > limit) return;
          const temp = join(folder, randomBytes(32).toString("hex") + ".tmp");
          try {
            await fs.writeFile(temp, Buffer.concat([Buffer.from(check + header), body]), {
              mode: 0o600,
              flag: "wx"
            });
            await fs.rename(temp, join(folder, key));
          } finally {
            await fs.rm(temp, { force: true });
          }
          const delta = size - (entries.get(key)?.size ?? 0);
          bytes += delta;
          if (media) mediaBytes += delta;
          entries.set(key, { size, version, at: Date.now() });
          if (mediaBytes > limit / 4 || bytes > limit || entries.size > count) await trim();
        })
    };
  }
  return {
    begin,
    usage: () =>
      run(async () => {
        await trim();
        return { bytes };
      }),
    clear(remoteOnly = false) {
      epoch++;
      if (remoteOnly) pairing++;
      return run(async () => {
        for (const key of entries.keys()) if (!remoteOnly || !key.startsWith("l-")) await drop(key);
        return { bytes };
      });
    }
  };
}

module.exports = { createPreviewStore, previewFolder, maxEntry };
