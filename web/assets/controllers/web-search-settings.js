import { ui } from "../ui/language.js";
import { createSettingsModal } from "./settings-modal.js";
import { icon } from "../ui/icons.js";
import { createSettingsBackend } from "./settings-backend.js";
import {
  bindServiceList,
  listMatches,
  restoreKeys,
  searchSummary,
  serviceListMarkup,
  servicesHeading,
  showServices,
  typedKeys
} from "./search-services-view.js";

export function installWebSearchSettings(options) {
  return installServiceSettings(options, false);
}

export function installStockSettings(options) {
  return installServiceSettings(options, true);
}

/** Both tool pages bind edits to the host they were opened on. */
function installServiceSettings({ showToast, host, api, identity = () => location.origin }, stock) {
  const prefix = stock ? "stock" : "search";
  const path = stock ? "/api/stock-settings" : "/api/web-search-settings";
  const title = stock ? ui("图库") : ui("联网搜索");
  const unavailable = stock ? ui("图库设置暂时不可用") : ui("搜索设置暂时不可用");
  const transport = async (endpoint, options) => {
    if (api) return api(endpoint, options);
    const response = await fetch(endpoint, options);
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || unavailable);
    return value;
  };
  const settingsBackend = createSettingsBackend({ identity, api: transport });
  const request = async (method, body) => {
    const options = {
      method,
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
    };
    const value = await settingsBackend.request(path, options);
    // A host from before the service list answers without one.
    if (!Array.isArray(value.services))
      throw new Error(stock ? unavailable : ui("这台主机的版本较旧，请先更新它再设置联网搜索"));
    return value;
  };
  const row = document.createElement("div");
  row.className = "profile-setting";
  const manage = stock ? ui("管理图库") : ui("管理联网搜索");
  row.innerHTML = ui`<span class="settings-row-copy"><span class="settings-row-icon">${icon(stock ? "image" : "search")}</span><span><strong>${title}</strong><small data-${prefix}-status></small></span></span><button type="button" class="app-button is-secondary" data-${prefix}-open aria-label="${manage}">配置${icon("chevron-right")}</button>`;
  document.querySelector("#profile-settings-tools").append(row);
  const summary = row.querySelector("small");
  const panel = document.createElement("div");
  panel.className = "modal-backdrop settings-backdrop";
  panel.hidden = true;
  const masterMarkup = stock
    ? ""
    : ui`<div class="settings-group-head search-services-head"><h3 class="settings-group-title" data-search-count>搜索服务</h3><span class="settings-group-spacer"></span><button type="button" class="ui-switch" role="switch" data-search-enabled aria-checked="false" aria-label="联网搜索"></button></div>`;
  const heading = stock ? "stock-title" : "web-search-title";
  panel.innerHTML = ui`<section class="modal-card model-settings-card settings-card" role="dialog" aria-modal="true" aria-labelledby="${heading}">
    <header class="settings-heading"><div><h2 id="${heading}">${title}</h2></div><button class="settings-nav-button" type="button" data-${prefix}-close autofocus aria-label="关闭设置" title="关闭设置">${icon("close")}</button></header>
    <form class="settings-form"><div class="settings-scroll settings-form-content">
      <p class="settings-status" data-${prefix}-state role="status"></p>
      ${masterMarkup}
      <div data-${prefix}-services></div>
    </div><div class="settings-feedback"><p data-${prefix}-error role="alert"></p></div></form></section>`;
  document.body.append(panel);
  const field = (key) => panel.querySelector(`[data-${prefix}-${key}]`);
  const dialog = createSettingsModal(panel, field("close"), { host });
  const form = panel.querySelector("form");
  const list = field("services");
  const master = panel.querySelector("[data-search-enabled]");
  const errorLine = field("error");
  const stateLine = field("state");
  let busy = false,
    loading = false,
    loaded = false,
    revision = 0,
    target,
    lastStatus;
  const drafts = new Map();
  const dirty = () => Object.values(typedKeys(list)).some(Boolean);
  const message = (error) =>
    String(error?.message || unavailable).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
  const locked = () => busy || !loaded || Boolean(lastStatus?.managedByEnvironment);
  const lock = () => {
    if (master) master.disabled = locked();
    if (lastStatus) showServices(list, lastStatus, { locked: locked() });
    else for (const control of list.querySelectorAll("input, button")) control.disabled = true;
  };
  const display = (value) => {
    lastStatus = value;
    if (!listMatches(list, value.services)) {
      const keys = typedKeys(list);
      list.innerHTML = serviceListMarkup(value.services, prefix);
      restoreKeys(list, keys);
    }
    if (target === identity()) {
      summaryRead++;
      summaryTarget = target;
      summary.textContent = searchSummary(value);
      summary.title = "";
    }
    stateLine.textContent = value.managedByEnvironment
      ? stock
        ? ui("启动环境已禁用图库联网。")
        : ui("搜索设置由启动环境管理，请在启动配置中修改。")
      : value.servicesManagedByEnvironment
        ? ui("启动时已指定使用哪些搜索服务。")
        : "";
    if (master) {
      panel.querySelector("[data-search-count]").textContent = servicesHeading(value);
      master.setAttribute("aria-checked", String(value.enabled));
    }
    lock();
  };
  /** One save; a failure shows on this page and the controls return to the last saved state. */
  const save = async (input, done) => {
    if (locked()) return;
    busy = true;
    const current = revision;
    summaryRead++;
    lock();
    errorLine.textContent = "";
    try {
      const value = await request("POST", input);
      if (current !== revision) return;
      done?.();
      drafts.delete(target);
      display(value);
    } catch (error) {
      if (current !== revision) return;
      errorLine.textContent = message(error);
      if (lastStatus) display(lastStatus);
    } finally {
      if (current === revision) {
        busy = false;
        lock();
      }
    }
  };
  bindServiceList(list, {
    save: (input, done) => void save(input, done),
    status: () => lastStatus,
    onKeySaved: (label) => showToast(ui`${label} 的密钥已保存`)
  });
  master?.addEventListener("click", () => {
    const on = master.getAttribute("aria-checked") !== "true";
    master.setAttribute("aria-checked", String(on));
    void save({ enabled: on });
  });
  // Keys are saved from their own rows; Enter in a key field saves that key.
  form.addEventListener("submit", (event) => event.preventDefault());

  /** Older reads must not overwrite a save or the status from another host. */
  let summaryRead = 0,
    summaryTarget;
  const refreshSummary = async () => {
    const from = identity();
    const read = ++summaryRead;
    const status = summary;
    if (summaryTarget !== from) {
      summaryTarget = from;
      status.textContent = "";
      status.title = "";
    }
    try {
      const value = await transport(path, { method: "GET" });
      if (read !== summaryRead || from !== identity() || (target === from && (busy || loading))) return;
      status.textContent = Array.isArray(value.services) ? searchSummary(value) : "";
      status.title = "";
    } catch (error) {
      // The row says so and keeps the reason at hand; the page itself explains it when opened.
      if (read !== summaryRead || from !== identity() || (target === from && (busy || loading))) return;
      status.textContent = ui("暂时读不到状态");
      status.title = message(error);
    }
  };
  host?.onSection?.("tools", () => void refreshSummary());

  row.querySelector("button").addEventListener("click", async () => {
    if (!dialog.open()) return;
    const next = identity();
    if (target !== next) {
      if (target && dirty()) drafts.set(target, { keys: typedKeys(list), lastStatus });
      target = next;
      revision++;
      busy = false;
      loading = false;
      loaded = false;
      lastStatus = undefined;
      list.innerHTML = "";
      errorLine.textContent = "";
      stateLine.textContent = "";
      summary.textContent = "";
      const draft = next && drafts.get(next);
      if (draft) {
        settingsBackend.bind();
        loaded = true;
        if (draft.lastStatus) display(draft.lastStatus);
        restoreKeys(list, draft.keys);
        lock();
        return;
      }
    }
    if (busy || loading || dirty()) return;
    summaryRead++;
    const current = ++revision;
    loading = true;
    loaded = false;
    lock();
    stateLine.textContent = stock ? ui("正在读取图库设置…") : ui("正在读取搜索设置…");
    try {
      settingsBackend.bind();
      const value = await request("GET");
      if (current !== revision || busy || dirty()) return;
      loaded = true;
      display(value);
      errorLine.textContent = "";
    } catch (error) {
      if (current !== revision) return;
      errorLine.textContent = message(error);
      stateLine.textContent = stock ? "" : ui("请返回设置后重新进入，重试读取搜索设置。");
      showToast(message(error));
    } finally {
      if (current === revision) {
        loading = false;
        lock();
      }
    }
  });
}
