import type { Channels } from "../channels/hub.js";
import type { CommandContext } from "./context.js";
import { UsageError } from "./usage.js";

type List = ReturnType<Channels["list"]>;
export async function channelsCommand(ctx: CommandContext, args: string[]) {
  const [action, id] = args;
  const list = await ctx.request<List>("/channels");
  const print = (item: List[number]) => {
    ctx.print(`${item.name} (${item.id}) · ${item.status}`);
    if (item.conversation)
      ctx.print(
        `  待发 ${String(item.pending)} · 待核对 ${String(item.unknown)} · 失败 ${String(item.failed)}`
      );
    if (item.code) ctx.print(`  请在十分钟内用本人私聊发送：${item.code}`);
  };
  if (!args.length) return list.forEach(print);
  const item = list.find((p) => p.id === id);
  if (!item || args.length !== 2) throw new UsageError("channels");
  const path = "/channels/" + item.id;
  if (action === "revoke" && item.session) {
    await ctx.request(path + "?session=" + item.session, "DELETE");
    ctx.print(item.name + "已撤销，未发回报已取消");
    return;
  }
  if (action !== "bind" || item.session) throw new UsageError("channels", "请检查当前绑定状态");
  ctx.print(item.hint);
  const body: Record<string, string> = {};
  for (const f of item.fields)
    body[f.key] = f.secret ? await ctx.secret(f.label + "：") : await ctx.prompt.line(f.label + "：");
  const next = await ctx.request<List>(path, "POST", body);
  next.filter((p) => p.id === id).forEach(print);
}
