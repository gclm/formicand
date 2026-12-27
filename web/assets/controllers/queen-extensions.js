import { escapeHtml as esc } from "../ui/html.js";
import { ui } from "../ui/language.js";
import { createMcpSettings } from "./mcp-settings.js";
import { createSkillSettings } from "./skill-settings.js";
import { agentOffers, MAX_UPLOAD_BYTES, PersonalAgentError, upgradeNeeded } from "./personal-agent-client.js";

/** Mount the shared editors for a single paired Queen. No workspace requests or project scope. */
export function installQueenExtensions(panel, section, { agent, client, version, openVersion, showToast }) {
  const target = agent.fingerprint;
  let abort;
  let editor;
  let known;
  let loadingTimer;

  function finishLoading() {
    clearTimeout(loadingTimer);
    panel.classList.remove("is-waiting");
    panel.removeAttribute("aria-busy");
    panel.inert = false;
  }

  function clear() {
    abort?.abort();
    finishLoading();
    editor?.dispose();
    editor = undefined;
    panel.replaceChildren();
  }

  function unavailable(reason) {
    clear();
    const message =
      reason === "client"
        ? ui("请先更新这台电脑上的 Formicand。")
        : agent.host
          ? ui`要管理技能和 MCP，请更新 ${agent.host} 上的 Queen。`
          : ui("请先更新本机的 Queen，以便从这里管理技能和 MCP。");
    panel.innerHTML = `<div class="pa-detail-head"><span class="pa-detail-title"><h2>${esc(section === "mcp" ? "MCP" : ui("技能"))}</h2><small>${esc(message)}</small></span><span class="settings-row-spacer"></span><button type="button" class="app-button is-secondary">${esc(ui("查看版本"))}</button></div>`;
    panel.querySelector("button").addEventListener("click", openVersion);
  }

  function prepare() {
    clear();
    abort = new AbortController();
    const { signal } = abort;
    const create = section === "mcp" ? createMcpSettings : createSkillSettings;
    editor = create({
      panel,
      queen: true,
      identity: () => target,
      showToast: (...args) => {
        if (!signal.aborted) showToast(...args);
      },
      async api(path, { method, json, body } = {}) {
        // The two workspace controllers name their endpoints under /api and add a scope query.
        const route = path.split("?")[0].slice("/api".length);
        if (route !== "/" + section && !route.startsWith("/" + section + "/"))
          throw new Error(ui("操作未完成"));
        signal.throwIfAborted();
        if (body instanceof Blob && body.size > MAX_UPLOAD_BYTES) throw new Error(ui("压缩包不能超过 20 MB"));
        try {
          const answer = await client.request(route, {
            method,
            body: body ?? json,
            target,
            signal: AbortSignal.any([signal, AbortSignal.timeout(method === "POST" ? 130000 : 15000)])
          });
          signal.throwIfAborted();
          return answer;
        } catch (error) {
          if (error.name === "TimeoutError") throw new Error(ui("连接超时"), { cause: error });
          if (error instanceof PersonalAgentError) throw new Error(ui(error.message), { cause: error });
          throw error;
        }
      }
    });
    // Use the same directory through both reads. Only slow requests need a loading label.
    panel.inert = true;
    panel.setAttribute("aria-busy", "true");
    panel.classList.add("is-waiting");
    loadingTimer = setTimeout(() => panel.classList.remove("is-waiting"), 160);
  }

  function show(info) {
    const alreadyLoaded = editor && known;
    known = info;
    const upgrade = upgradeNeeded(info);
    if (upgrade || !agentOffers(info, section)) return unavailable(upgrade);
    if (alreadyLoaded) return;
    if (!editor) prepare();
    panel.inert = false;
    const { signal } = abort;
    void editor.refresh().finally(() => {
      if (!signal.aborted) finishLoading();
    });
  }

  async function read() {
    const cached = version().agentStatus;
    if (cached) return show(cached);
    prepare();
    const { signal } = abort;
    try {
      const info = await client.request("/status", {
        target,
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
      });
      // A version update may have supplied the capabilities while this request was in flight.
      if (!signal.aborted && panel.isConnected && !known) show(info);
    } catch (error) {
      if (signal.aborted || !panel.isConnected || known) return;
      clear();
      panel.innerHTML = `<p class="dialog-error" role="alert">${esc(error.message)}</p><button class="app-button is-secondary" type="button">${esc(ui("重试"))}</button>`;
      panel.querySelector("button").addEventListener("click", () => void read());
    }
  }

  void read();
  return {
    target,
    versionChanged() {
      const info = version().agentStatus;
      if (info && info !== known && panel.isConnected) show(info);
    },
    dispose: clear
  };
}
