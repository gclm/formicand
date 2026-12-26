import { join } from "node:path";

/** Legacy clients, the CLI and existing data always belong to this conversation. */
export const MAIN_CONVERSATION = "main";

/** Only ids issued by the catalog can name directories on disk. */
export function conversationHome(home: string, id = MAIN_CONVERSATION): string {
  if (id === MAIN_CONVERSATION) return home;
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw new Error("对话标识无效");
  return join(home, "conversations", id);
}

export function conversationPrefix(id = MAIN_CONVERSATION): string {
  return id === MAIN_CONVERSATION ? "" : `/conversations/${id}`;
}
