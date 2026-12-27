import { z } from "zod";

/** Fits the link's one-MiB JSON response including base64 overhead. */
export const JOB_CHUNK = 512 * 1024;
export const JOB_FILE_BYTES = 20 * 1024 * 1024;
export const JOB_FILES = 10;
export const jobOutput = z.object({
  key: z.string().regex(/^artifact_[a-f0-9]{24}$/),
  name: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^/\\:\x00-\x1f]+$/),
  size: z.number().int().nonnegative().max(JOB_FILE_BYTES),
  sha256: z.string().regex(/^[a-f0-9]{64}$/)
});
export const jobOutputs = z.array(jobOutput).max(JOB_FILES);
export type JobOutput = z.infer<typeof jobOutput>;
