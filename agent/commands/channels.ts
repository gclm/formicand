import { setTimeout as delay } from "node:timers/promises";
import type { Channels } from "../channels/hub.js";
import type { GitHub } from "../channels/github.js";
import type { CommandContext } from "./context.js";
import { UsageError } from "./usage.js";

type List = (ReturnType<Channels["list"]>[number] | ReturnType<GitHub["status"]>)[];
export async function channelsCommand(ctx: CommandContext, args: string[]) {
  const [action, id] = args;
  const list = await ctx.request<List>("/channels");
  const print = (item: List[number]) => {
    ctx.print(`${item.name} (${item.id}) · ${item.status}`);
    if (!("fields" in item)) return;
    if (item.conversation)
      ctx.print(
        `  待发 ${String(item.pending)} · 待核对 ${String(item.unknown)} · 失败 ${String(item.failed)}`
      );
    if (item.code) ctx.print(`  请在十分钟内用本人私聊发送：${item.code}`);
  };
  if (!args.length) return list.forEach(print);
  const item = list.find((p) => p.id === id);
  if (!item || args.length !== 2) throw new UsageError("channels");
  if (!("fields" in item))
    throw new UsageError("channels", "请在「设置 → Queen → 通道」或 Queen 窗口的「通道」中管理 GitHub");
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
  if (id !== "weixin") return next.filter((p) => p.id === id).forEach(print);
  let shown = "";
  for (;;) {
    await delay(1000);
    const state = (await ctx.request<List>("/channels")).find((p) => p.id === id);
    if (!state?.session || state.conversation || !("fields" in state)) return;
    if (state.qr && state.qr.terminal !== shown) {
      shown = state.qr.terminal;
      ctx.print(shown);
    }
    if (state.pin) {
      const pin = await ctx.secret("微信验证码：");
      await ctx.request(path, "POST", { session: state.session, pin });
    } else if (state.code && state.status === "等待私聊验证") return print(state);
    else if (state.status.includes("连接失败")) return print(state);
  }
}
