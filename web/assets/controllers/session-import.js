import { language, ui } from "../ui/language.js";
import { icon } from "../ui/icons.js";
import { escapeHtml as esc } from "../ui/html.js";
import { createSettingsModal } from "./settings-modal.js";
import { createSettingsBackend } from "./settings-backend.js";
import {
  projectCount,
  sessionCount,
  sources,
  importPanel,
  failureMarkup,
  groupMarkup,
  groupSessions,
  previewMarkup,
  waiting
} from "./session-import-view.js";

export function installSessionImport({ host, api, identity, showToast }) {
  const row = document.createElement("div");
  row.className = "profile-setting";
  row.innerHTML = ui`<span class="settings-row-copy"><span class="settings-row-icon">${icon("download")}</span><span><strong>导入会话</strong><small>从 Codex、Claude Code 和 Antigravity 按项目导入</small></span></span><button type="button" class="app-button is-secondary" data-import-open aria-label="导入会话">选择会话${icon("chevron-right")}</button>`;
  document.querySelector("#profile-settings-tools").append(row);
  row.querySelector("button").addEventListener("click", () => openImport({ host, api, identity, showToast }));
}

/** One opening, one backend. Closing stops reads and any remaining items in the batch. */
function openImport({ host, api, identity, showToast }) {
  const backend = createSettingsBackend({ identity, api });
  try {
    backend.bind();
  } catch (error) {
    showToast(ui(error.message));
    return;
  }
  const panel = document.createElement("div");
  panel.className = "settings-backdrop modal-backdrop";
  panel.hidden = true;
  panel.innerHTML = importPanel();
  document.body.append(panel);
  const $ = (selector) => panel.querySelector(selector);
  const list = $(".import-projects"),
    preview = $(".import-transcript"),
    warning = $(".import-warning");
  const search = $('input[type="search"]'),
    submit = $("[data-import]"),
    pick = $("[data-pick]");
  const controller = new AbortController();
  const { signal } = controller;
  const dialog = createSettingsModal(panel, $("[data-close]"), {
    host,
    onClose: () => {
      controller.abort();
      panel.remove();
    }
  });
  const request = (action, data, abortSignal = signal) =>
    backend.request("/api/session-import/" + action, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
      signal: abortSignal
    });
  const selected = new Set(),
    byId = new Map();
  let groups = [],
    projects = [],
    source = "",
    active,
    reading,
    busy = false;
  function warn(text) {
    warning.textContent = text;
    warning.hidden = !text;
  }
  const noDestination = (group) => group.action === "choose" && !projects.length;
  function footer() {
    const chosen = new Set();
    for (const key of selected) chosen.add(groups[byId.get(key).group]);
    const added = [...chosen].filter((group) => group.action === "create").length;
    const missing = [...chosen].some((group) => group.action === "choose" && !group.target);
    const count = selected.size;
    const status = count
      ? ui("已选") + " " + sessionCount(count) + " · " + projectCount(chosen.size)
      : projectCount(groups.length) + " · " + sessionCount(byId.size);
    $("[data-total]").innerHTML =
      esc(status) +
      (added ? `<span class="import-badge">${esc(ui("将新建") + " " + projectCount(added))}</span>` : "") +
      (missing ? `<span>${ui("请选择目标项目")}</span>` : "");
    $("[data-clear]").hidden = !count;
    submit.disabled = !count || missing || busy;
    submit.textContent = count ? ui("导入") + ` (${count})` : ui("导入");
    pick.checked = selected.has(active);
    pick.disabled = !active || byId.get(active).imported || noDestination(groups[byId.get(active).group]);
  }
  function updateGroup(group) {
    const section = list.querySelector(`[data-project="${group.id}"]`);
    if (!section) return;
    const box = section.querySelector("[data-group]");
    const available = group.visible.filter((item) => !item.imported);
    const count = available.filter((item) => selected.has(item.session)).length;
    box.disabled = !available.length || noDestination(group);
    box.checked = count > 0 && count === available.length;
    box.indeterminate = count > 0 && count < available.length;
    section.querySelector(".import-count").textContent = !available.length
      ? ui("已导入")
      : count
        ? count + " / " + available.length
        : sessionCount(available.length);
    for (const input of section.querySelectorAll("[data-session]")) {
      input.checked = selected.has(input.dataset.session);
      if (noDestination(group)) input.disabled = true;
    }
  }
  function render() {
    const query = search.value.trim().toLowerCase();
    const shown = [];
    const markup = [];
    for (const group of groups) {
      group.visible = group.items.filter(
        (item) => (!source || source === item.provider) && item.search.includes(query)
      );
      if (group.visible.length) {
        shown.push(group);
        markup.push(groupMarkup(group, projects, active, selected));
      }
    }
    list.innerHTML =
      markup.join("") ||
      `<div class="import-prompt">${groups.length ? ui("没有匹配的会话") : ui("未找到可导入的会话")}</div>`;
    for (const group of shown) updateGroup(group);
    footer();
  }
  function resetPreview() {
    reading?.abort();
    active = undefined;
    panel.classList.remove("is-previewing");
    preview.innerHTML = ui`<div class="import-prompt">${icon("folder")}选择会话以预览</div>`;
  }
  async function show(session) {
    reading?.abort();
    const current = (reading = new AbortController());
    active = session;
    for (const button of list.querySelectorAll("[data-preview]")) {
      const on = button.dataset.preview === session;
      button.setAttribute("aria-pressed", String(on));
      button.closest(".import-session").classList.toggle("is-current", on);
    }
    panel.classList.add("is-previewing");
    if ($("[data-back]").checkVisibility()) $("[data-back]").focus();
    preview.innerHTML = waiting(ui("正在读取会话…"));
    preview.scrollTop = 0;
    footer();
    try {
      const result = await request(
        "preview",
        { session, revision: byId.get(session).revision },
        AbortSignal.any([signal, current.signal])
      );
      if (!current.signal.aborted && !signal.aborted)
        preview.innerHTML = previewMarkup(byId.get(session), result);
    } catch (error) {
      if (!current.signal.aborted && !signal.aborted) preview.textContent = ui(error.message);
    }
  }

  const toggle = (session, checked) => (checked ? selected.add(session) : selected.delete(session));
  panel.addEventListener("change", (event) => {
    if (busy) return;
    const { session, group, destination } = event.target.dataset;
    if (session || event.target === pick) {
      const id = session || active;
      toggle(id, event.target.checked);
      updateGroup(groups[byId.get(id).group]);
    } else if (group !== undefined) {
      const target = groups[group];
      for (const entry of target.visible) if (!entry.imported) toggle(entry.session, event.target.checked);
      updateGroup(target);
    } else if (destination !== undefined) groups[destination].target = event.target.value;
    footer();
  });
  panel.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || busy) return;
    const data = button.dataset;
    if (data.source !== undefined) {
      source = data.source;
      for (const filter of panel.querySelectorAll("[data-source]"))
        filter.setAttribute("aria-pressed", String(filter === button));
      resetPreview();
      render();
      list.scrollTop = 0;
    } else if (data.toggle !== undefined || data.more !== undefined) {
      const group = groups[data.toggle ?? data.more];
      if (data.more !== undefined) group.limit += 60;
      else group.open = !group.open;
      render();
      list.querySelector(`[data-toggle="${group.id}"]`)?.focus({ preventScroll: true });
    } else if (data.preview) void show(data.preview);
    else if (data.back !== undefined) {
      const id = active;
      panel.classList.remove("is-previewing");
      list.querySelector(`[data-preview="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    } else if (data.clear !== undefined) {
      selected.clear();
      render();
    } else if (data.finish !== undefined) dialog.close();
    else if (data.import !== undefined) void save();
  });
  search.addEventListener("input", () => {
    resetPreview();
    for (const group of groups) group.open = Boolean(search.value) || group.id === 0;
    render();
    list.scrollTop = 0;
  });

  let done = 0,
    incomplete = 0;
  async function save() {
    busy = true;
    if (!panel.classList.contains("has-failures")) warn("");
    reading?.abort();
    const batch = [...selected]
      .map((key) => byId.get(key))
      .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const failures = [];
    $(".import-content").inert = true;
    $(".import-toolbar").inert = true;
    submit.disabled = true;
    $("[data-finish]").disabled = true;
    $("[data-clear]").hidden = true;
    submit.textContent = ui("导入中…");
    for (const [i, item] of batch.entries()) {
      if (signal.aborted) return;
      $("[data-total]").textContent = ui("正在导入") + ` ${i + 1} / ${batch.length} · ${item.title}`;
      const group = groups[item.group];
      try {
        const result = await request("import", {
          session: item.session,
          revision: item.revision,
          projectId: group.target || undefined
        });
        selected.delete(item.session);
        done++;
        if (result.incomplete) incomplete++;
      } catch (error) {
        failures.push({ item, error: ui(error.message) });
      }
    }
    if (signal.aborted) return;
    busy = false;
    const message = done ? ui("已导入") + " " + sessionCount(done) : ui("导入未完成");
    const note = incomplete
      ? language === "en"
        ? ` · ${incomplete} imported through the last reply`
        : ` · ${incomplete} 个导入到最后一条完整回复`
      : "";
    if (!failures.length) {
      dialog.close();
      showToast(message + note);
      return;
    }
    panel.classList.add("has-failures");
    $("#import-heading").textContent = message;
    warning.innerHTML = failureMarkup(failures, note);
    warning.hidden = false;
    warning.scrollTop = 0;
    $("[data-total]").textContent = "";
    $("[data-finish]").hidden = false;
    $("[data-finish]").disabled = false;
    submit.disabled = false;
    submit.textContent = ui("重试") + ` (${failures.length})`;
    submit.focus();
  }

  async function load() {
    list.innerHTML = waiting(ui("正在识别项目和会话…"));
    resetPreview();
    $(".import-toolbar").inert = true;
    const warnings = [];
    const sessions = [];
    await Promise.all(
      Object.entries(sources).map(async ([provider, name]) => {
        try {
          const result = await request("list", { provider });
          if (result.partial) warnings.push(name + " · " + ui("部分会话无法读取"));
          projects = result.projects;
          sessions.push(...result.sessions);
        } catch (error) {
          warnings.push(name + " · " + ui(error.message));
        }
      })
    );
    if (signal.aborted) return;
    warn(warnings.join("\n"));
    for (const entry of sessions) byId.set(entry.session, entry);
    groups = groupSessions(sessions);
    $(".import-toolbar").inert = false;
    render();
  }
  if (dialog.open()) void load();
  else panel.remove();
}
