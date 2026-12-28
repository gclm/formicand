import { z } from "zod";
import { RequestInputError } from "../../src/kit/request-input-error.js";
import { MAX_MESSAGE_FILES } from "../brain/uploads.js";
import { collectFiles, discardDeliveries } from "../work-files.js";
import { fileRecord } from "../work-records.js";

/** Only versioned bytes can enter an outbox. No local path is resolved at send time. */
export const attachmentRecord = z.object({
  archive: z.uuid(),
  file: fileRecord,
  original: z.boolean()
});
export type Attachment = z.infer<typeof attachmentRecord>;
export type Selection = { paths: string[]; attachments: Attachment[] };
const files = z
  .array(
    z
      .strictObject({
        path: z.string().min(1).max(1024).optional(),
        quoted: z.literal(true).optional(),
        mode: z.enum(["original", "auto", "local"]).default("auto")
      })
      .refine((item) => Boolean(item.path) !== Boolean(item.quoted))
  )
  .max(MAX_MESSAGE_FILES);

export async function prepareSelection(
  home: string,
  conversation: string,
  raw: unknown,
  quoted?: Attachment
): Promise<Selection> {
  const parsed = files.safeParse(raw);
  if (!parsed.success) throw new RequestInputError("请指定工作目录中的成品，或引用当前消息对应的附件");
  const paths: string[] = [];
  const attachments: Attachment[] = [];
  try {
    for (const item of parsed.data) {
      if (item.quoted) {
        if (!quoted || item.mode === "local") throw new RequestInputError("没有可用的引用附件");
        attachments.push({ ...quoted, original: item.mode === "original" });
      } else if (item.path && !paths.includes(item.path)) {
        paths.push(item.path);
        const [file] = await collectFiles(home, conversation, [item.path]);
        if (item.mode === "local") await discardDeliveries(home, conversation, [file]);
        else attachments.push({ archive: conversation, file, original: item.mode === "original" });
      }
    }
    return { paths, attachments };
  } catch (error) {
    await discardSelection(home, conversation, { paths, attachments }, quoted);
    throw error;
  }
}

export async function discardSelection(
  home: string,
  conversation: string,
  selection: Selection,
  quoted?: Attachment
) {
  const created = selection.attachments.filter(
    (a) => a.archive === conversation && a.file.id !== quoted?.file.id
  );
  await discardDeliveries(
    home,
    conversation,
    created.map((a) => a.file)
  );
}
