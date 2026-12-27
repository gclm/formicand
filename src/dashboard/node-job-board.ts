import { readFile } from "node:fs/promises";
import { atomicWriteDurable } from "../storage/atomic-file.js";

/** The place in line and the new conversation's id when a job opens its own. */
export const requestOf = (id: string) => `queen-${id}`;

/** What this computer keeps of a job a paired Queen sent. */
export interface JobRecord {
  projectId: string;
  title: string;
  at: string;
  /** External work owns a fresh conversation and can never enter the resident pool. */
  external?: true;
  /** The conversation that took it up; none while it is in line. */
  taskId?: string;
  /** The reply it ended with and what it was for, once that conversation has gone on with another job. */
  ended?: { messageId: string; at: string; goal?: string };
  /** Content already present when this job actually acquired its resident or resumed. */
  outputBase?: { at: string; taskId: string; files: string[]; messageId?: string; priorReply?: string };
  /** Taken out of line before it began. */
  dropped?: true;
  /** The id of what was last said in it, by which Queen knows that it arrived. */
  said?: string;
}

/** A conversation that takes up one new job after another, and the job it took last. */
export interface Resident {
  projectId: string;
  taskId: string;
  jobId: string;
}

export interface JobBoard {
  jobs: Map<string, JobRecord>;
  residents: Resident[];
}

const strings = <T extends string>(
  value: unknown,
  ...fields: T[]
): value is Record<T, string> & Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  fields.every((field) => typeof (value as Record<string, unknown>)[field] === "string");

function validBase(base: unknown) {
  return (
    base === undefined ||
    (strings(base, "at", "taskId") &&
      Number.isFinite(Date.parse(base.at)) &&
      (base.priorReply === undefined || typeof base.priorReply === "string") &&
      (base.messageId === undefined || typeof base.messageId === "string") &&
      Array.isArray(base.files) &&
      base.files.every((file) => typeof file === "string"))
  );
}

async function read(path: string): Promise<JobBoard> {
  let saved: string;
  try {
    saved = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { jobs: new Map(), residents: [] };
    throw error;
  }
  const { version, jobs, residents } = JSON.parse(saved) as Record<string, unknown>;
  if (
    version !== 1 ||
    typeof jobs !== "object" ||
    !jobs ||
    !Object.values(jobs).every(
      (job: unknown) =>
        strings(job, "projectId", "title", "at") &&
        (job.external === undefined || job.external === true) &&
        validBase(job.outputBase) &&
        (job.ended === undefined || strings(job.ended, "messageId", "at"))
    ) ||
    !Array.isArray(residents) ||
    !residents.every((resident) => strings(resident, "projectId", "taskId", "jobId"))
  )
    throw new Error(`Queen 派来的活的记录损坏：${path}（原文件已保留）`);
  const records = new Map(Object.entries(jobs as Record<string, JobRecord>));
  for (const [id, record] of records) {
    if (!record.external) continue;
    const taskId = requestOf(id);
    if (
      record.ended ||
      (record.taskId !== undefined && record.taskId !== taskId) ||
      residents.some((resident: Resident) => resident.jobId === id || resident.taskId === taskId)
    )
      throw new Error(`外部工作与常驻会话的记录冲突：${path}（原文件已保留）`);
  }
  return { jobs: records, residents };
}

/**
 * Which conversation each job is in, and which conversations take new ones.
 * One backend owns the file, so it is read once.
 */
export function createJobBoard(path: string) {
  let loaded: Promise<JobBoard> | undefined;
  let last: Promise<unknown> = Promise.resolve();

  async function board(): Promise<JobBoard> {
    loaded ??= read(path);
    try {
      return await loaded;
    } catch (error) {
      loaded = undefined;
      throw error;
    }
  }

  async function write(next: JobBoard): Promise<void> {
    const { residents } = next;
    const saved = { version: 1, jobs: Object.fromEntries(next.jobs), residents };
    await atomicWriteDurable(path, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
    loaded = Promise.resolve(structuredClone(next));
  }

  return {
    async job(id: string): Promise<JobRecord | undefined> {
      return (await board()).jobs.get(id);
    },

    /**
     * Change the board, one action at a time. It is saved when the action ends,
     * and before that with `save`; an action that fails leaves it as it was.
     */
    change<T>(action: (board: JobBoard, save: () => Promise<void>) => Promise<T>): Promise<T> {
      const run = async () => {
        const before = await board();
        const next = structuredClone(before);
        const written = { early: false };
        const save = () => {
          written.early = true;
          return write(next);
        };
        try {
          const result = await action(next, save);
          await write(next);
          return result;
        } catch (error) {
          if (written.early) await write(before);
          throw error;
        }
      };
      const change = last.then(run, run);
      last = change;
      return change;
    }
  };
}
