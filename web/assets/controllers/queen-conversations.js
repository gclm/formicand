import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { createMenu } from "../ui/menu.js";
import { reconcileMarkup } from "../ui/reconcile.js";
import { openRenameDialog } from "../ui/rename-dialog.js";

const MAIN = "main";
const name = (item) => (item.id === MAIN ? ui("主对话") : item.title || ui("新对话"));
const selectionKey = (agent) => "formicand.queen.selected:" + agent;

/** The selection is window-local, even when several desktops share this Queen. */
export function createQueenConversations({ sidebar, topbar, client, onSelect, paint, showToast }) {
  let agent, current, creating;
  let entries = [];
  let shown;
  let expanded = false;
  let revision = 0;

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
        if (!panel.hidden) panel.querySelector(".pa-topic-select[aria-current]")?.focus();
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

  function remember() {
    try {
      sessionStorage.setItem(selectionKey(agent), current);
    } catch (error) {
      console.warn("未保存 Queen 对话选择", error);
    }
  }

  async function connect(fingerprint, enabled, signal) {
    const list = enabled ? (await client.request("/conversations", { signal })).conversations : [];
    if (signal.aborted) return;
    agent = fingerprint;
    updateEntries(list);
    let wanted = current;
    if (enabled && !wanted) {
      try {
        wanted = sessionStorage.getItem(selectionKey(agent));
      } catch (error) {
        console.warn("未读取 Queen 对话选择", error);
      }
    }
    current = enabled
      ? (entries.find((item) => item.id === wanted && (!item.archived || item.id === current))?.id ?? MAIN)
      : undefined;
    client.bindConversation?.(current);
  }

  function choose(id) {
    close();
    if (id === current) return;
    revision++;
    current = id;
    remember();
    client.bindConversation(id);
    onSelect();
  }

  function updateEntries(list) {
    // A different window can archive the current topic. Reveal it once without taking over the selection.
    const wasArchived = entries.some((item) => item.id === current && item.archived);
    entries = list;
    if (!entries.some((item) => item.archived)) expanded = false;
    else if (!wasArchived && entries.some((item) => item.id === current && item.archived)) expanded = true;
  }

  function receive(list) {
    updateEntries(list);
    paint();
  }

  function pending() {
    return entries.reduce((sum, item) => sum + (item.id === current ? 0 : (item.pending ?? 0)), 0);
  }
  function busy() {
    return entries.some((item) => item.busy);
  }

  function row(item) {
    const label = esc(name(item));
    const id = esc(item.id);
    const state = item.pending
      ? `<span class="pa-topic-mark" role="img" aria-label="${ui("需要处理")}"></span>`
      : item.busy
        ? `<formicand-spinner class="pa-activity conversation-activity" data-state="running" role="img" aria-label="${ui("运行中")}"></formicand-spinner>`
        : "";
    const action = (key, title, glyph, disabled = false) =>
      `<button type="button" class="pa-topic-action" data-pa-topic-action="${key}" aria-label="${esc(title)}" title="${esc(title)}"${disabled ? " disabled" : ""}>${icon(glyph)}</button>`;
    const controls =
      item.id === MAIN
        ? action("create", ui("新建对话"), "plus", Boolean(creating))
        : action("rename", ui("重命名会话"), "pencil") +
          (item.archived
            ? action("restore", ui("恢复会话"), "rotate-ccw")
            : action("archive", ui("归档会话"), "archive"));
    return `<div class="pa-topic-row" data-view-key="pa-topic-${id}" data-pa-topic="${id}"><button type="button" class="pa-topic-select" title="${label}"${current === item.id ? ' aria-current="page"' : ""}><span>${label}</span>${state}</button>${controls}</div>`;
  }

  function markup(opened) {
    const selected = entries.find((item) => item.id === current);
    trigger.hidden = !opened || !selected;
    if (trigger.hidden) {
      shown = undefined;
      close();
      panel.replaceChildren();
      return "";
    }
    const archived = entries.filter((item) => item.archived);
    const ordinary = entries.filter((item) => !item.archived);
    const showArchived = archived.length > 0;
    if (shown !== current) {
      shown = current;
      // The sidebar is reconciled by our caller. Only scroll on selection, never on a progress update.
      queueMicrotask(() =>
        sidebar.querySelector(".pa-topic-select[aria-current]")?.scrollIntoView({ block: "nearest" })
      );
    }
    const archive = showArchived
      ? `<button type="button" class="pa-topic-archived" data-pa-topic-archived aria-expanded="${expanded}">${icon(expanded ? "chevron-down" : "chevron-right")}${ui("已归档会话")}<span>${archived.length}</span></button>${expanded ? archived.map(row).join("") : ""}`
      : "";
    const list = `<div class="pa-topics" data-view-key="pa-topics">${ordinary.map(row).join("")}${archive}</div>`;
    reconcileMarkup(trigger, `<span>${esc(name(selected))}</span>${icon("chevron-down")}`);
    trigger.title = ui("切换对话");
    reconcileMarkup(panel, list);
    return list;
  }

  async function create() {
    if (creating) return;
    const mine = revision;
    const token = {};
    creating = token;
    paint();
    try {
      const { conversation } = await client.request("/conversations", { method: "POST", body: {} });
      if (mine !== revision) return;
      if (!entries.some((item) => item.id === conversation.id)) entries = [...entries, conversation];
      choose(conversation.id);
    } catch (error) {
      if (mine === revision) showToast(error.message);
    } finally {
      if (token === creating) {
        creating = undefined;
        paint();
      }
    }
  }

  async function change(item, body) {
    const mine = revision;
    const { conversation } = await client.request("/conversations/" + encodeURIComponent(item.id), {
      method: "PUT",
      body
    });
    if (mine !== revision) return;
    entries = entries.map((entry) => (entry.id === item.id ? { ...entry, ...conversation } : entry));
    if (body.archived && current === item.id) {
      expanded = false;
      choose(MAIN);
    } else paint();
  }

  function click(event) {
    if (event.target.closest("[data-pa-topic-archived]")) {
      expanded = !expanded;
      paint();
      return;
    }
    const parent = event.target.closest("[data-pa-topic]");
    if (!parent) return;
    const item = entries.find((entry) => entry.id === parent.dataset.paTopic);
    if (!item) return;
    const action = event.target.closest("[data-pa-topic-action]")?.dataset.paTopicAction;
    if (!action) return choose(item.id);
    if (action === "create") return void create();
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
    markup,
    busy,
    pending,
    selected: () => current,
    archived: (id) => entries.some((entry) => entry.id === id && entry.archived),
    options: () => entries.map((item) => ({ id: item.id, name: name(item) })),
    open: (id) => {
      if (entries.some((item) => item.id === id)) choose(id);
    },
    leave() {
      revision++;
      close();
    },
    reset() {
      revision++;
      close();
      creating = undefined;
      agent = undefined;
      shown = undefined;
      current = undefined;
      expanded = false;
      entries = [];
      trigger.hidden = true;
      panel.replaceChildren();
      client.bindConversation?.(undefined);
    }
  };
}
