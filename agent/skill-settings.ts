import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { FormatError, withZip } from "../src/kit/attachments/archive.js";
import { containsFilePath } from "../src/kit/file-path.js";
import { replaceFile } from "../src/kit/replace-file.js";
import { RequestInputError } from "../src/kit/request-input-error.js";
import { discoverSkills } from "../src/kit/skills/skill-catalog.js";
import { disabledSkills, disabledSkillsFile, skillsDirectory } from "./brain/installed.js";
import { brainPaths } from "./brain/launch.js";
import { MAIN_CONVERSATION } from "./conversation.js";

export interface ProposedSkill {
  name: string;
  description: string;
  /** Its files, relative to its folder; long lists are cut short and counted in `moreFiles`. */
  files: string[];
  moreFiles: number;
  /** Files in its `scripts/` folder, which the brain may run. */
  scripts: string[];
  /** A skill of this name is installed and would be replaced. */
  replaces: boolean;
}

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const unsafeName = (name: string) =>
  /[. ]$/.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name);
const FOLDER_FILES = 2_000;
const FOLDER_BYTES = 50 * 1024 * 1024;
const LISTED_FILES = 40;

/**
 * Every file under a folder, relative to it, without `.git`; refused past the
 * size limits or at any symbolic link, whose target could change after the
 * owner looked, or lead an installed skill into the data home.
 */
async function folderFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  let bytes = 0;
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink())
        throw new RequestInputError(`技能文件夹里不能有符号链接：${relative(root, path)}`);
      if (entry.isDirectory()) await walk(path);
      else {
        if (!entry.isFile()) throw new RequestInputError("技能文件夹中只能包含普通文件");
        files.push(relative(root, path));
        bytes += (await lstat(path)).size;
        if (files.length > FOLDER_FILES || bytes > FOLDER_BYTES)
          throw new RequestInputError(
            `文件夹太大（最多 ${String(FOLDER_FILES)} 个文件、${String(FOLDER_BYTES / 1024 / 1024)} MB）`
          );
      }
    }
  };
  await walk(root);
  return files.sort();
}

/**
 * The skills under a folder that are folders of their own: discovery also
 * reads a loose `.md` file as a skill, whose folder is its parent's, which
 * would install or remove the wrong folder.
 */
export async function folderSkills(root: string) {
  return (await discoverSkills([root])).filter((skill) => basename(skill.path) === "SKILL.md");
}

const run = promisify(execFile);
const previewLifetime = 60 * 60_000;

/** Only unpack normal files into a new private folder. withZip checks paths, links, size and CRCs. */
async function unpack(bytes: Buffer, root: string) {
  try {
    await mkdir(root, { mode: 0o700 });
    await withZip(bytes, async (zip) => {
      let total = 0;
      for (const [name, size] of zip.files) {
        total += size;
        if (zip.files.size > FOLDER_FILES || total > FOLDER_BYTES)
          throw new RequestInputError("技能压缩包解压后过大");
        if (name.split("/").some(unsafeName)) throw new RequestInputError("压缩包包含不安全的文件名");
        const file = join(root, name);
        if (!containsFilePath(root, file)) throw new RequestInputError("压缩包包含不安全的文件名");
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        await writeFile(file, await zip.read(name), { flag: "wx", mode: 0o600 });
      }
    });
  } catch (error) {
    if (error instanceof RequestInputError) throw error;
    throw new RequestInputError(
      error instanceof FormatError ? error.message : "压缩包无法解开，请确认是 zip 文件"
    );
  }
}

/** A GitHub tree URL selects a branch and folder. Other remotes use the default branch. */
async function checkout(location: string, root: string) {
  const tree = /^(https:\/\/github\.com\/[^/?#]+\/[^/?#]+)\/tree\/([^/?#]+)(?:\/([^?#]*))?$/i.exec(location);
  const url = tree?.[1] ?? location;
  if (!/^(?:(?:https?|ssh|git):\/\/|[\w.-]+@[\w.-]+:)\S+$/i.test(url) || /[\0\r\n]/.test(location))
    throw new RequestInputError("请填写有效的 Git 仓库地址");
  const branch = tree ? ["--branch", tree[2]] : [];
  try {
    await run("git", ["clone", "--depth", "1", "--quiet", ...branch, "--", url, root], {
      timeout: 120_000,
      windowsHide: true,
      env: { ...process.env, GIT_ALLOW_PROTOCOL: "git:http:https:ssh", GIT_TERMINAL_PROMPT: "0" }
    });
  } catch (error) {
    throw new RequestInputError(
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "找不到 Git，请先安装 Git 并确认它在 PATH 中"
        : "无法下载这个仓库，请检查地址和访问权限"
    );
  }
  await rm(join(root, ".git"), { recursive: true, force: true });
  const sub = join(root, tree?.[3] ?? "");
  if (!containsFilePath(root, sub)) throw new RequestInputError("仓库子目录无效");
  // Refuse links in ancestors of a selected subdirectory, too.
  await folderFiles(root);
  return sub;
}

async function revision(directory: string) {
  try {
    const stat = await lstat(directory, { bigint: true });
    return `${stat.ino}-${stat.ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

type Preview = { staged: string; skills: (ProposedSkill & { revision?: string })[]; created: number };

/** Both chat proposals and the paired settings screen install a checked copy, never the live source. */
export class QueenSkills {
  private readonly previews = new Map<string, Preview>();
  private readonly staging: string;
  constructor(private readonly home: string) {
    this.staging = join(home, "staging");
  }

  async list() {
    const disabled = await disabledSkills(this.home);
    const skills = await folderSkills(skillsDirectory(this.home));
    return {
      skills: await Promise.all(
        skills.map(async (skill) => {
          const scripts = (await folderFiles(skill.directory))
            .filter((file) => file.split(/[\\/]/)[0] === "scripts")
            .map((file) => file.slice(8));
          return {
            ...skill,
            displayPath: skill.path,
            revision: await revision(skill.directory),
            scripts,
            enabled: !disabled.has(skill.name),
            deletable: true
          };
        })
      )
    };
  }

  private async setDisabled(names: string[], disabled: boolean) {
    const current = await disabledSkills(this.home);
    let changed = false;
    for (const name of names) {
      if (current.has(name) === disabled) continue;
      if (disabled) current.add(name);
      else current.delete(name);
      changed = true;
    }
    if (changed)
      await replaceFile(disabledSkillsFile(this.home), JSON.stringify([...current]), { mode: 0o600 });
  }

  async change(name: string, action: "enabled" | "delete", enabled?: unknown, expected?: unknown) {
    const skill = (await folderSkills(skillsDirectory(this.home))).find((found) => found.name === name);
    if (!skill || (expected !== undefined && expected !== (await revision(skill.directory))))
      throw new RequestInputError("技能不存在或已变化，请刷新后重试");
    if (action === "delete") return this.remove(name);
    if (typeof enabled !== "boolean") throw new RequestInputError("请选择是否启用技能");
    await this.setDisabled([name], !enabled);
  }

  async remove(name: string) {
    const skill = (await folderSkills(skillsDirectory(this.home))).find((found) => found.name === name);
    if (skill && skill.directory !== skillsDirectory(this.home))
      await rm(skill.directory, { recursive: true, force: true });
    await this.setDisabled([name], false);
  }

  async preview(source: { kind: "folder" | "git"; location: string } | { kind: "archive"; bytes: Buffer }) {
    const id = randomUUID();
    const root = join(this.staging, id);
    const staged = join(root, "files");
    await mkdir(root, { recursive: true, mode: 0o700 });
    try {
      if (source.kind === "folder") await this.copyFolder(source.location, staged, MAIN_CONVERSATION);
      else if (source.kind === "archive") await unpack(source.bytes, staged);
      else {
        const repo = join(root, "repo");
        const chosen = await checkout(source.location, repo);
        await rename(chosen, staged);
        await rm(repo, { recursive: true, force: true });
      }
      const skills = await this.inspect(staged);
      await this.prune();
      this.previews.set(id, { staged, skills, created: Date.now() });
      return {
        stagingId: id,
        skills: skills.map(({ name, description, scripts, replaces }) => ({
          name,
          description,
          scripts,
          valid: true,
          exists: replaces
        }))
      };
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  }

  private async prune() {
    for (const [id, item] of this.previews) {
      if (Date.now() - item.created < previewLifetime && this.previews.size < 10) break;
      this.previews.delete(id);
      await rm(dirname(item.staged), { recursive: true, force: true });
    }
  }

  async installPreview(id: string, names: string[], replace: boolean) {
    const preview = this.previews.get(id);
    if (!preview || Date.now() - preview.created >= previewLifetime)
      throw new RequestInputError("预览已过期，请重新选择来源");
    const chosen = preview.skills.filter((skill) => names.includes(skill.name));
    if (!chosen.length || chosen.length !== names.length) throw new RequestInputError("所选技能不在预览里");
    for (const skill of chosen) {
      const current = await revision(join(skillsDirectory(this.home), skill.name));
      if (current !== undefined && (!replace || !skill.replaces))
        throw new RequestInputError("已存在同名技能，请重新预览");
      if (current !== skill.revision) throw new RequestInputError("同名技能已变化，请重新预览");
    }
    await this.install(preview.staged, names);
    this.previews.delete(id);
    await rm(dirname(preview.staged), { recursive: true, force: true });
    return { installed: names };
  }

  async install(staged: string, names: string[]) {
    const root = skillsDirectory(this.home);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const skills = (await folderSkills(staged)).filter((skill) => names.includes(skill.name));
    if (
      skills.length !== names.length ||
      skills.some((skill) => !SKILL_NAME.test(skill.name) || unsafeName(skill.name))
    )
      throw new RequestInputError("技能或安装位置已变化，请重新预览");
    for (const skill of skills) {
      const into = join(root, skill.name);
      const fresh = join(this.staging, randomUUID());
      const backup = join(this.staging, randomUUID());
      try {
        // Each nested skill is its own selectable item, even when the parent is selected too.
        await cp(skill.directory, fresh, {
          recursive: true,
          filter: (path) => path === skill.directory || !existsSync(join(path, "SKILL.md"))
        });
        const replacing = existsSync(into);
        if (replacing) await rename(into, backup);
        try {
          await rename(fresh, into);
        } catch (error) {
          if (replacing) await rename(backup, into);
          throw error;
        }
        if (replacing) await rm(backup, { recursive: true, force: true });
      } finally {
        await rm(fresh, { recursive: true, force: true });
      }
    }
    await this.setDisabled(names, false);
  }

  async stageSkills(id: string, folder: string, conversationId: string) {
    const root = join(this.staging, id);
    const staged = join(root, "files");
    await mkdir(root, { recursive: true, mode: 0o700 });
    try {
      await this.copyFolder(folder, staged, conversationId);
      return { kind: "install_skill" as const, folder, skills: await this.inspect(staged), staged };
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  }

  private async copyFolder(folder: string, staged: string, conversationId: string) {
    if (!isAbsolute(folder)) throw new RequestInputError("folder 须为绝对路径");
    const outsideHome = (path: string, home: string) =>
      (!containsFilePath(home, path) || containsFilePath(brainPaths(home, conversationId).work, path)) &&
      !containsFilePath(path, home);
    const refused = () => new RequestInputError("只能从大脑的工作目录或主人自己的文件夹安装技能");
    if (!outsideHome(folder, this.home)) throw refused();
    // Where the folder really is, links in its path followed, decides as well.
    const real = await realpath(folder).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new RequestInputError(`文件夹不存在：${folder}`);
      throw error;
    });
    if (!outsideHome(real, await realpath(this.home))) throw refused();
    if (!(await lstat(real)).isDirectory()) throw new RequestInputError(`不是文件夹：${folder}`);
    await folderFiles(real);
    await cp(real, staged, { recursive: true, filter: (source) => basename(source) !== ".git" });
  }

  private async inspect(staged: string) {
    // The copy is checked again: the folder may have changed while it was copied.
    await folderFiles(staged);
    const found = await folderSkills(staged);
    if (found.length === 0) throw new RequestInputError("这里没有找到技能（需要包含 SKILL.md 的文件夹）");
    const invalid = found.find((skill) => !SKILL_NAME.test(skill.name) || unsafeName(skill.name));
    if (invalid) throw new RequestInputError(`技能名称不能用作文件夹名：${invalid.name}`);
    const skills = await Promise.all(
      found.map(async (skill) => {
        const files = await folderFiles(skill.directory);
        const installed = await revision(join(skillsDirectory(this.home), skill.name));
        return {
          name: skill.name,
          description: skill.description,
          files: files.slice(0, LISTED_FILES),
          moreFiles: Math.max(0, files.length - LISTED_FILES),
          scripts: files.filter((file) => file.split(/[\\/]/)[0] === "scripts"),
          replaces: installed !== undefined,
          revision: installed
        };
      })
    );
    return skills;
  }
}
