import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { createSidebarFolds } from "../ui/motion.js";
import { createMenu } from "../ui/menu.js";
import { reconcileMarkup } from "../ui/reconcile.js";
import { openRenameDialog } from "../ui/rename-dialog.js";
import { agentOffers } from "./personal-agent-client.js";

const MAIN = "main";
const channels = {
  feishu: "飞书",
  weixin: "微信 Bot",
  qqbot: "QQBot",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  github: "GitHub"
};

/** The selection is window-local, even when several desktops share this Queen. */
export function createQueenConversations({ sidebar, topbar, client, onSelect, paint, showToast }) {
  let current;
  const openChannels = new Set();
  // Until the owner toggles the directory, it follows the Queen view.
  let directoryOpen;
  let entries = [];
  let shown;
  const { captureFold, playFold, closingFolds, cancelFolds } = createSidebarFolds({ afterClose: paint });
  let revision = 0;
  let legacySignal, bindings, reading;

  function channelOf(item) {
    const id = bindings ? bindings.get(item.id) : item.channel;
    return Object.hasOwn(channels, id) ? id : undefined;
  }

  function visible(item) {
    return item.id === MAIN || Boolean(channelOf(item));
  }

  function name(item) {
    return item.id === MAIN ? ui("主对话") : item.title || ui(channels[channelOf(item)] ?? "对话");
  }

  function refreshSelection() {
    if (current && !entries.some((item) => item.id === current && visible(item))) choose(MAIN);
    else paint();
  }

  // Older Queens expose the same conversation ids in channel settings, but
  // their conversation stream only contains titles and activity.
  function setBindings(items) {
    if (!legacySignal) return;
    reading = undefined;
    const next = new Map(
      items.filter((item) => item.conversation).map((item) => [item.conversation, item.id])
    );
    if (bindings?.size === next.size && [...next].every(([id, channel]) => bindings.get(id) === channel))
      return;
    bindings = next;
    refreshSelection();
  }

  async function refreshBindings() {
    if (!legacySignal || legacySignal.aborted || reading || entries.length < 2) return;
    const signal = AbortSignal.any([legacySignal, AbortSignal.timeout(6000)]);
    reading = signal;
    try {
      const items = await client.request("/channels", { signal });
      if (reading === signal && !signal.aborted) setBindings(items);
    } catch (error) {
      if (reading === signal && !legacySignal.aborted) {
        console.warn("Queen 通道绑定读取失败", error);
        if (!bindings) setBindings([]);
      }
    } finally {
      if (reading === signal) reading = undefined;
    }
  }

  // A collapsed sidebar leaves just the avatar. The title bar keeps the same controls available.
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "pa-topic-trigger";
  trigger.hidden = true;
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", "pa-topic-menu");
  topbar.after(trigger);
  const panel = document.createElement("div");
  panel.id = "pa-topic-menu";
  panel.className = "pa-topic-menu";
  panel.hidden = true;
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", ui("切换对话"));
  document.body.append(panel);
  const menu = createMenu(trigger, panel, {
    closeOnSelect: false,
    onOpen() {
      const rect = trigger.getBoundingClientRect();
      panel.style.top = rect.bottom + 8 + "px";
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8)) + "px";
      queueMicrotask(() => {
        if (!panel.hidden) panel.querySelector("[aria-current], .pa-topic-channel.is-selected")?.focus();
      });
      window.addEventListener("resize", close);
    },
    onClose() {
      window.removeEventListener("resize", close);
    }
  });
  function close() {
    menu.close();
  }

  async function connect(status, signal) {
    const enabled = agentOffers(status, "conversations");
    const list = enabled ? (await client.request("/conversations", { signal })).conversations : [];
    if (signal.aborted) return;
    reading = undefined;
    legacySignal =
      enabled && agentOffers(status, "channels") && !agentOffers(status, "conversation-channels")
        ? signal
        : undefined;
    if (!legacySignal) bindings = undefined;
    updateEntries(list);
    current = enabled
      ? (entries.find((item) => item.id === current && visible(item))?.id ?? MAIN)
      : undefined;
    client.bindConversation?.(current);
    if (!bindings) void refreshBindings();
  }

  function choose(id) {
    close();
    if (id === current) return;
    revision++;
    current = id;
    client.bindConversation(id);
    onSelect();
  }

  function updateEntries(list) {
    // A different window can archive the current topic. Reveal it once without taking over the selection.
    const wasArchived = entries.some((item) => item.id === current && item.archived);
    entries = list;
    if (!entries.some((item) => item.archived && visible(item))) openChannels.delete("archived");
    const selected = entries.find((item) => item.id === current && visible(item));
    if (selected && selected.id !== MAIN && wasArchived !== selected.archived)
      openChannels.add(selected.archived ? "archived" : channelOf(selected));
  }

  function receive(list) {
    const added = list.length > entries.length;
    updateEntries(list);
    if (added) void refreshBindings();
    refreshSelection();
  }

  function pending() {
    return entries.reduce(
      (sum, item) => sum + (item.id === current || !visible(item) ? 0 : (item.pending ?? 0)),
      0
    );
  }

  function activity(item) {
    return item.pending
      ? `<span class="pa-topic-mark conversation-question" role="img" aria-label="${ui("需要处理")}"></span>`
      : item.busy
        ? `<formicand-spinner class="pa-activity conversation-activity" data-state="running" role="img" aria-label="${ui("运行中")}"></formicand-spinner>`
        : "";
  }

  function row(item, compact, active) {
    const label = esc(name(item));
    const id = esc(item.id);
    const action = (key, title, glyph) =>
      `<button type="button" class="pa-topic-action" data-pa-topic-action="${key}" aria-label="${esc(title)}" title="${esc(title)}">${icon(glyph)}</button>`;
    const controls =
      item.id === MAIN
        ? ""
        : action("rename", ui("重命名会话"), "pencil") +
          (item.archived
            ? action("restore", ui("恢复会话"), "rotate-ccw")
            : action("archive", ui("归档会话"), "archive"));
    const indent = compact ? "" : '<span class="conversation-indent" aria-hidden="true"></span>';
    return `<div class="pa-topic-row${compact ? "" : " conversation-row"}" data-view-key="pa-topic-${id}" data-pa-topic="${id}">${indent}<button type="button" class="pa-topic-select${compact ? "" : " conversation-item"}" title="${label}"${active === item.id ? ' aria-current="page"' : ""}><span>${label}</span>${activity(item)}</button>${controls}</div>`;
  }

  function channelRow(id, items, compact, active) {
    const archived = id === "archived";
    const open = openChannels.has(id);
    const selected = !open && items.some((item) => item.id === active);
    const status = open
      ? ""
      : activity({ pending: items.some((item) => item.pending), busy: items.some((item) => item.busy) });
    const header = archived
      ? `<button type="button" class="pa-topic-archived" data-pa-topic-archived aria-expanded="${open}">${ui("已归档会话")}<span>${items.length}</span></button>`
      : `<button type="button" class="pa-topic-channel${compact ? "" : " project-row"}${selected ? " is-selected" : ""}" data-pa-channel="${id}" aria-expanded="${open}"><span data-channel-logo="${id}" aria-hidden="true"></span><span class="pa-channel-label">${esc(ui(channels[id]))}</span>${status}</button>`;
    // Live status updates must not restore the outgoing rows' space during a fold.
    const closing = closingFolds.has(id) ? ' data-ui-owned="closing"' : "";
    const rows = open || closing ? items.map((item) => row(item, compact, active)).join("") : "";
    return `<div class="pa-topic-group" data-view-key="pa-channel-${id}"><div${compact || archived ? "" : ' class="project-heading"'}>${header}</div><div class="pa-topic-list" data-pa-list="${id}"${closing}>${rows}</div></div>`;
  }

  function markup(opened) {
    const selected = entries.find((item) => item.id === current);
    const available = entries.filter((item) => item.id !== MAIN && visible(item));
    trigger.hidden = !opened || !selected || !available.length;
    if (trigger.hidden) {
      shown = undefined;
      close();
      panel.replaceChildren();
    }
    if (!selected || !available.length) return { toggle: "", directory: "" };
    const active = opened ? current : undefined;
    const groups = Map.groupBy(available, (item) => (item.archived ? "archived" : channelOf(item)));
    const selection = current + ":" + channelOf(selected);
    if (opened && shown !== selection) {
      shown = selection;
      if (current !== MAIN && visible(selected))
        openChannels.add(selected.archived ? "archived" : channelOf(selected));
      // Only scroll on selection, never on a progress update.
      queueMicrotask(() =>
        sidebar.querySelector(".pa-topic-select[aria-current]")?.scrollIntoView({ block: "nearest" })
      );
    }
    const ids = [...Object.keys(channels), "archived"].filter((id) => groups.has(id));
    const sections = (compact) => ids.map((id) => channelRow(id, groups.get(id), compact, active)).join("");
    if (opened) {
      reconcileMarkup(trigger, `<span>${esc(name(selected))}</span>${icon("chevron-down")}`);
      trigger.title = ui("切换对话");
      const main = entries.find((item) => item.id === MAIN);
      reconcileMarkup(
        panel,
        `<div class="pa-topics">${main ? row(main, true, active) : ""}${sections(true)}</div>`
      );
    }
    const expanded = directoryOpen ?? opened;
    const label = esc(expanded ? ui("收起 Queen 通道") : ui("展开 Queen 通道"));
    const closing = closingFolds.has("channels") ? ' data-ui-owned="closing"' : "";
    return {
      toggle: `<button class="project-settings" type="button" data-pa-channels-toggle aria-controls="pa-channel-list" aria-expanded="${expanded}" aria-label="${label}" title="${label}">${icon(expanded ? "chevron-down" : "chevron-right")}</button>`,
      directory: `<div class="pa-topics" id="pa-channel-list" data-pa-list="channels"${closing}>${expanded || closing ? sections(false) : ""}</div>`,
      autoOpen: expanded && directoryOpen === undefined
    };
  }

  async function change(item, body) {
    const mine = revision;
    const { conversation } = await client.request("/conversations/" + encodeURIComponent(item.id), {
      method: "PUT",
      body
    });
    if (mine !== revision) return;
    updateEntries(entries.map((entry) => (entry.id === item.id ? { ...entry, ...conversation } : entry)));
    if (body.archived === false) openChannels.add(channelOf(item));
    if (body.archived && current === item.id) {
      openChannels.delete("archived");
      choose(MAIN);
    } else paint();
  }

  function click(event) {
    const heading = event.target.closest(
      "[data-pa-channels-toggle], [data-pa-channel], [data-pa-topic-archived]"
    );
    if (heading) {
      const id = heading.hasAttribute("data-pa-channels-toggle")
        ? "channels"
        : (heading.dataset.paChannel ?? "archived");
      const root = event.currentTarget;
      const findTarget = () => root.querySelector(`[data-pa-list="${id}"]`);
      const sheet = root === sidebar ? sidebar.nextElementSibling : null;
      const below = sheet?.offsetHeight ? sheet : sheet?.querySelector("[data-sidebar-scroll]");
      const snapshot = captureFold(id, findTarget(), below);
      const collapsed = heading.getAttribute("aria-expanded") === "true";
      if (id === "channels") directoryOpen = !collapsed;
      else if (collapsed) openChannels.delete(id);
      else openChannels.add(id);
      if (collapsed && snapshot) closingFolds.add(id);
      else closingFolds.delete(id);
      paint();
      if (snapshot) playFold({ ...snapshot, collapsed, findTarget });
      return;
    }
    const action = event.target.closest("[data-pa-topic-action]")?.dataset.paTopicAction;
    const parent = event.target.closest("[data-pa-topic]");
    if (!parent) return;
    const item = entries.find((entry) => entry.id === parent.dataset.paTopic);
    if (!item) return;
    if (!action) return choose(item.id);
    close();
    const mine = revision;
    if (action === "rename") {
      openRenameDialog({
        title: ui("重命名会话"),
        label: ui("会话名称"),
        value: name(item),
        maxLength: 80,
        missing: ui("请输入会话名称"),
        save: async (title) => {
          if (mine !== revision) throw new Error(ui("对话已切换，请重新选择"));
          await change(item, { title });
        }
      });
    } else
      void change(item, { archived: action === "archive" }).catch((error) => {
        if (mine === revision) showToast(error.message);
      });
  }
  sidebar.addEventListener("click", click);
  panel.addEventListener("click", click);
  return {
    connect,
    receive,
    refreshBindings,
    setBindings,
    markup,
    busy: () => entries.some((item) => visible(item) && item.busy),
    mainBusy: () => entries.some((item) => item.id === MAIN && item.busy),
    pending,
    selected: () => current,
    isMain: () => !current || current === MAIN,
    openMain: () => {
      if (current) choose(MAIN);
    },
    archived: (id) => entries.some((entry) => entry.id === id && entry.archived),
    options: () => entries.filter(visible).map((item) => ({ id: item.id, name: name(item) })),
    open: (id) => {
      if (entries.some((item) => item.id === id)) choose(id);
    },
    leave() {
      revision++;
      cancelFolds();
      close();
    },
    reset() {
      revision++;
      cancelFolds();
      close();
      legacySignal = bindings = reading = undefined;
      openChannels.clear();
      directoryOpen = undefined;
      shown = undefined;
      current = undefined;
      entries = [];
      trigger.hidden = true;
      panel.replaceChildren();
      client.bindConversation?.(undefined);
    }
  };
}
