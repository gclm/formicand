import { channelQueen } from "./queen-channels.mjs";

/** Exercise the common no-tools classifier, the private worker and real durable delivery paths. */
export async function groupQueen(t, network, options = {}) {
  const calls = [],
    assignments = [],
    privateMessages = [];
  const q = await channelQueen(t, network, async (body) => {
    if (body.tools?.length) {
      if (!body.tools.some((tool) => tool.function.name === "deliver_work")) {
        privateMessages.push(body);
        return { text: "仅私聊可见" };
      }
      const last = body.messages.at(-1);
      if (last.role !== "tool") {
        assignments.push(body);
        return { name: "write", arguments: { path: "note.md", content: "私人文件内容" } };
      }
      if (last.name === "write" || JSON.stringify(last).includes("Successfully wrote"))
        return {
          name: "deliver_work",
          arguments: { summary: "内部详情 /private/note.md\n群聊结论：已整理报告", files: ["note.md"] }
        };
      return { text: "已处理" };
    }
    const input = JSON.parse(body.messages.find((m) => m.role === "user").content);
    calls.push(input);
    const decision =
      (await options.decide?.(input)) ??
      (input.current.text.startsWith("请写报告")
        ? { kind: "work", target: "queen" }
        : { kind: "answer", text: "回答" + calls.length });
    return { text: JSON.stringify(decision) };
  });
  const rows = (sql, ...args) => q.database((db) => db.prepare(sql).all(...args));
  const rooms = () => rows("SELECT chat FROM channel_group ORDER BY chat").map((x) => x.chat);
  return { ...q, rows, rooms, calls, assignments, privateMessages };
}
