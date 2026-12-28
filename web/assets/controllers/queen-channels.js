import { createConfirm } from "../ui/confirm-dialog.js";
import { copyFromButton } from "../ui/copy.js";
import { escapeHtml as esc } from "../ui/html.js";
import { icon } from "../ui/icons.js";
import { language, ui } from "../ui/language.js";
import { createVisiblePoll } from "../ui/visible-poll.js";
import { agentOffers, upgradeNeeded } from "./personal-agent-client.js";
import { installGitHubRepositories } from "./queen-github.js";

const loginURL = "https://github.com/login/device";
const weixinPath = "/channels/weixin";
const isGitHub = (item) => item.id === "github";
const bound = (item) => (isGitHub(item) ? item.connected : Boolean(item.conversation));
const nameOf = (item) => ui(item.name);

function githubMarkup() {
  return ui`<section id="github-settings" hidden>
    <div class="pa-channel-actions"><label for="github-repository">仓库</label>
      <button id="github-refresh" class="app-button is-secondary" type="button">${icon("refresh")}刷新列表</button>
    </div>
    <select id="github-repository" hidden></select>
    <label id="github-mapping" hidden>关联项目（可选）<select id="github-target"></select></label>
    <label class="settings-checkbox" id="github-automatic-row" hidden>
      <input type="checkbox" id="github-automatic">
      <span>自动派发符合条件的缺陷和修复 PR<small>仅限所有者、成员和协作者，每天最多 5 件</small></span>
    </label>
    <p role="status" id="github-info" hidden></p>
    <div class="pa-channel-actions">
      <button type="button" class="app-button is-primary" id="github-install" hidden>在 GitHub 安装</button>
      <button type="button" class="app-button is-primary" id="github-save" hidden>接收通知</button>
      <button type="button" class="app-button is-secondary" id="github-stop" hidden>停止接收此仓库的通知</button>
    </div>
  </section>
  <details id="github-push" hidden>
    <summary>公网推送（可选）</summary>
    <p>GitHub 会向此地址发送所有已选仓库的事件，可能包含私有内容。请使用自己控制的地址。</p>
    <p id="github-forward"></p>
    <label>公网 HTTPS 地址<input id="github-address" inputmode="url" autocomplete="off" spellcheck="false" maxlength="512" placeholder="https://hooks.example.com"></label>
    <div class="pa-channel-actions">
      <button id="github-enable" class="app-button is-secondary" type="button">启用推送</button>
      <button id="github-disable" class="app-button is-secondary" type="button" hidden>停用推送</button>
    </div>
    <p id="github-push-info" role="status" hidden></p>
  </details>`;
}

function formMarkup(item) {
  const github = isGitHub(item);
  const fields = item.pin
    ? [{ key: "pin", label: "微信验证码", secret: true }]
    : item.session
      ? []
      : (item.fields ?? []);
  const start = github
    ? item.account
      ? ui("重新登录 GitHub")
      : ui("登录 GitHub")
    : item.pin
      ? ui("提交验证码")
      : ui("开始绑定");
  const stop = github
    ? item.code
      ? ui("取消登录")
      : ui("断开 GitHub")
    : bound(item)
      ? ui("撤销绑定")
      : ui("取消绑定");
  const canStart = github ? item.configured && !item.connected && !item.code : !item.session || item.pin;
  const copy = github ? ui("复制登录码") : ui("复制绑定口令");
  return `<form class="pa-channel-form" autocomplete="off">
    <p data-channel-hint></p>
    ${item.qr && !item.pin ? `<img class="pa-channel-qr" alt="${esc(ui("微信绑定二维码"))}">` : ""}
    ${
      item.code
        ? `<div class="pa-channel-actions">
      <code>${esc(item.code)}</code>
      <button type="button" class="app-button is-secondary" data-channel-copy aria-label="${esc(copy)}">${icon("copy")}<span data-copy-label>${ui("复制")}</span></button>
      ${github ? `<a class="pa-channel-browser" target="_blank" rel="noopener noreferrer" href="${loginURL}">${ui("打开 GitHub 授权页")}${icon("arrow-up-right")}</a>` : ""}
    </div>`
        : ""
    }
    ${fields.length ? `<div class="pa-channel-fields">${fields.map(({ key, label, secret }) => `<label>${esc(ui(label))}<input name="${esc(key)}" type="${secret ? "password" : "text"}" autocomplete="off" autocapitalize="none" spellcheck="false" ${item.pin ? 'inputmode="numeric" maxlength="12" pattern="[0-9]+"' : 'maxlength="4096"'} required></label>`).join("")}</div>` : ""}
    ${github && item.connected ? githubMarkup() : ""}
    <p data-channel-error role="alert" hidden></p>
    <div class="pa-channel-actions">
      ${canStart ? `<button type="submit" class="app-button is-primary">${start}</button>` : ""}
      ${item.session ? `<button type="button" data-channel-revoke class="app-button ${item.conversation && !item.code ? "is-danger" : "is-secondary"}">${stop}</button>` : ""}
    </div>
  </form>`;
}

function rowMarkup(item) {
  const id = esc(item.id);
  return `<li data-channel="${id}">
    <button type="button" class="pa-channel-row" aria-expanded="false" aria-controls="pa-channel-${id}">
      <span data-channel-logo="${id}" aria-hidden="true"></span>
      <span class="pa-channel-name">${esc(nameOf(item))}</span>
      <span class="pa-channel-status"></span>
      ${icon("chevron-down")}
    </button>
    <div class="pa-channel-content" id="pa-channel-${id}" hidden></div>
  </li>`;
}

function hint(item) {
  if (item.id === "weixin" && item.session && !item.conversation && !item.code && !item.qr && !item.pin) {
    if (item.status === "连接中") return ui("正在获取二维码…");
    if (item.status === "平台请求超时" || item.status === "连接失败，正在重连，请检查凭据和权限")
      return ui("未能获取二维码。请检查 Queen 所在电脑的网络，Queen 会自动重试。");
  }
  if (isGitHub(item)) {
    if (
      language === "en" &&
      item.connected &&
      item.account &&
      item.hint.startsWith(item.account + " · 已选 ")
    )
      return [
        `${item.account} · Selected repositories: ${item.selected}. Notifications go to your GitHub conversation and linked direct messages.`,
        item.push?.problem,
        item.push?.warning
      ]
        .filter(Boolean)
        .join(" ");
    return ui(item.hint);
  }
  if (item.code) return ui("用本人账号私聊机器人，发送完整口令。10 分钟有效，输错 5 次作废，请勿转发。");
  if (!item.conversation) return ui(item.hint);
  return ui`本人私聊已绑定。待发 ${item.pending} · 待核对 ${item.unknown} · 失败 ${item.failed}`;
}

/** Mount one page for one Queen. Never reuse fields or a confirmation across identities. */
export function installChannelSettings(root, { client, agent, version, openVersion, onChannels }) {
  const target = agent.fingerprint;
  const abort = new AbortController();
  const confirm = createConfirm();
  const ask = (path, method, body, timeout) => {
    const signal = timeout ? AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)]) : abort.signal;
    return client.request(path, { method, body, signal, target });
  };
  const readChannels = () => ask("/channels", "GET", undefined, 6000);
  const $ = (selector) => root.querySelector(selector);
  root.innerHTML = ui`<div class="pa-detail-head"><span class="pa-detail-title"><h2>消息通道</h2>
    <small data-channel-summary role="status">正在读取…</small></span><span class="settings-row-spacer"></span>
    <button type="button" class="app-button is-secondary" data-channel-refresh>${icon("refresh")}刷新</button>
    <button type="button" class="app-button is-secondary" data-channel-version hidden>查看版本</button>
  </div>
  <p class="pa-settings-muted" data-channel-problem role="alert" hidden></p>
  <ul class="pa-channels"></ul>`;
  const list = $(".pa-channels");
  const summary = $("[data-channel-summary]");
  const refresh = $("[data-channel-refresh]");
  const seeVersion = $("[data-channel-version]");
  const problem = $("[data-channel-problem]");
  let items = [];
  let selected;
  let formKey;
  let repositories;
  let revision = 0;
  let saving = false;
  let supported;
  let known = version().agentStatus;
  const current = () => items.find(({ id }) => id === selected);
  const active = () => !abort.signal.aborted && root.isConnected;

  function clearForm() {
    confirm.close();
    repositories?.();
    repositories = undefined;
    formKey = undefined;
    const content = $(".pa-channel-content:not([hidden])");
    if (content) {
      content.replaceChildren();
      content.hidden = true;
      content.previousElementSibling.setAttribute("aria-expanded", "false");
    }
  }

  function drawForm() {
    const item = current();
    if (!item) return clearForm();
    // Most polls change only a delivery count. Leave focus, typed secrets and GitHub drafts alone.
    const key = JSON.stringify([
      item.id,
      item.session,
      item.pin,
      Boolean(item.qr),
      item.code,
      bound(item),
      item.configured
    ]);
    if (key !== formKey) {
      clearForm();
      formKey = key;
      const content = list.children[items.indexOf(item)].querySelector(".pa-channel-content");
      content.previousElementSibling.setAttribute("aria-expanded", "true");
      content.hidden = false;
      content.innerHTML = formMarkup(item);
      if (isGitHub(item) && item.connected) {
        repositories = installGitHubRepositories({
          root: content,
          ui,
          request: ask,
          changed: () => void read(),
          install: (slug) => {
            if (/^[a-z0-9][a-z0-9-]{0,99}$/i.test(slug))
              window.open(
                `https://github.com/apps/${slug}/installations/new`,
                "_blank",
                "noopener,noreferrer"
              );
          }
        });
      }
    }
    const note = $("[data-channel-hint]");
    const text = hint(item);
    if (note.textContent !== text) note.textContent = text;
    const qr = $(".pa-channel-qr");
    if (qr) {
      // An SVG from another machine is an image, never markup in the trusted renderer.
      const url = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(item.qr.svg);
      if (qr.getAttribute("src") !== url) {
        const first = !qr.hasAttribute("src");
        qr.src = url;
        if (first) qr.closest("form").scrollIntoView({ block: "nearest" });
      }
    }
    repositories?.(item.session, item.push);
  }

  function show(next) {
    problem.hidden = true;
    seeVersion.hidden = true;
    refresh.hidden = false;
    if (items.length !== next.length || next.some((entry, i) => entry.id !== items[i].id)) {
      clearForm();
      list.innerHTML = next.map(rowMarkup).join("");
    }
    items = next;
    onChannels?.(target, items);
    const count = items.filter(bound).length;
    const label = count
      ? language === "en"
        ? `${count} ${count === 1 ? "channel" : "channels"} linked`
        : `已接入 ${count} 个通道`
      : ui("选择平台，绑定本人账号或登录 GitHub。");
    if (summary.textContent !== label) summary.textContent = label;
    for (const [index, item] of items.entries()) {
      const status = list.children[index].querySelector(".pa-channel-status");
      const text = ui(item.status);
      if (status.textContent !== text) status.textContent = text;
      status.classList.toggle(
        "is-connected",
        bound(item) &&
          (isGitHub(item)
            ? item.status !== "需要检查" && item.status !== "等待限流解除"
            : item.status === "已连接")
      );
    }
    drawForm();
  }

  function unavailable(reason) {
    clearForm();
    items = [];
    list.replaceChildren();
    supported = false;
    problem.hidden = true;
    refresh.hidden = true;
    seeVersion.hidden = false;
    summary.textContent =
      reason === "client"
        ? ui("请先更新这台电脑上的 Formicand。")
        : agent.host
          ? ui`要管理通道，请更新 ${agent.host} 上的 Queen。`
          : ui("请先更新本机的 Queen，以便从这里管理通道。");
  }

  function switchedQueen() {
    clearForm();
    items = [];
    list.replaceChildren();
    summary.textContent = ui("Queen 已切换，请重新打开设置");
    refresh.hidden = true;
    problem.hidden = true;
    abort.abort();
  }

  async function read() {
    if (!active() || saving || supported === false) return;
    const mine = ++revision;
    try {
      if (supported === undefined) {
        const info = known ?? (await ask("/status"));
        if (mine !== revision || !active()) return;
        const upgrade = upgradeNeeded(info);
        if (upgrade || !agentOffers(info, "channels")) return unavailable(upgrade);
        supported = true;
      }
      const next = await readChannels();
      if (mine === revision && active()) show(next);
    } catch (error) {
      if (mine !== revision || !active()) return;
      if (error.status === 404) return unavailable();
      if (error.status === 409) return switchedQueen();
      if (!items.length) summary.textContent = "";
      problem.textContent = ui("未能刷新通道，请检查 Queen 的连接后重试。");
      problem.hidden = false;
    }
  }

  async function startWeixin() {
    try {
      // Queen acknowledges the session before requesting the QR from Weixin.
      return await ask(weixinPath, "POST", {}, 4000);
    } catch (error) {
      if (!active() || error.status === 404 || error.status === 409) throw error;
      // The POST may have reached Queen even if the acknowledgement was lost.
      // Recover that session from the same paired host. Never submit twice.
      const next = await readChannels();
      if (!next.some((entry) => entry.id === "weixin" && entry.session)) throw error;
      return next;
    }
  }

  async function change(path, method, body) {
    if (!active() || saving) return;
    const mine = ++revision;
    saving = true;
    const form = $(".pa-channel-form");
    const start = path === weixinPath && !current()?.session;
    const submit = start && form.querySelector('button[type="submit"]');
    if (submit) {
      submit.setAttribute("aria-busy", "true");
      submit.textContent = ui("正在获取二维码…");
    }
    const errorText = $("[data-channel-error]");
    errorText.hidden = true;
    const buttons = [
      refresh,
      ...list.querySelectorAll(".pa-channel-row, .pa-channel-form button:not(:disabled)")
    ];
    for (const button of buttons) button.disabled = true;
    for (const input of form.querySelectorAll("[name]")) {
      input.value = "";
      input.disabled = true;
    }
    try {
      const next = await (start ? startWeixin() : ask(path, method, body));
      if (mine !== revision || !active()) return;
      show(next);
      if (path === "/channels/github/login" && current()?.code)
        window.open(loginURL, "_blank", "noopener,noreferrer");
    } catch (error) {
      if (mine !== revision || !active()) return;
      if (error.status === 404) return unavailable();
      if (error.status === 409) return switchedQueen();
      errorText.textContent =
        error.status === 400 ? ui(error.message) : ui("操作未确认，请刷新通道状态后再试。");
      errorText.hidden = false;
    } finally {
      saving = false;
      if (submit) {
        submit.removeAttribute("aria-busy");
        submit.textContent = ui("开始绑定");
      }
      for (const button of buttons) button.disabled = false;
      for (const input of form.querySelectorAll("[name]")) input.disabled = false;
      // Don't leave a new QR code waiting for the idle polling interval.
      if (active() && current()?.session && !bound(current())) {
        poll.setActive(false);
        poll.setActive(true);
      }
    }
  }

  async function revoke(item) {
    const github = isGitHub(item);
    if (item.conversation && !(github && item.code)) {
      const agreed = await confirm.ask({
        title: github
          ? ui("断开 GitHub？")
          : language === "en"
            ? `Unlink ${nameOf(item)}?`
            : `撤销${nameOf(item)}绑定？`,
        copy: github
          ? ui(
              "删除 Queen 创建的仓库 Webhook，清除 GitHub 凭据、仓库选择和待发通知，保留对话记录。要撤销应用授权，请到 GitHub 设置中操作。"
            )
          : ui("停止接收消息，取消尚未发送的回报。Queen 会保留对话和工作记录。"),
        okLabel: github ? ui("断开 GitHub") : ui("撤销绑定"),
        cautious: true
      });
      if (!agreed || current()?.session !== item.session) return;
    }
    await change(`/channels/${item.id}?session=${encodeURIComponent(item.session)}`, "DELETE");
  }

  list.addEventListener("click", (event) => {
    const row = event.target.closest(".pa-channel-row");
    if (row) {
      const id = row.parentElement.dataset.channel;
      selected = selected === id ? undefined : id;
      drawForm();
      if (selected) row.parentElement.scrollIntoView({ block: "nearest" });
      return;
    }
    const item = current();
    if (!item || saving) return;
    const copy = event.target.closest("[data-channel-copy]");
    if (copy && item.code) void copyFromButton(copy, item.code);
    if (event.target.closest("[data-channel-revoke]") && item.session) void revoke(item);
  });
  list.addEventListener("submit", (event) => {
    event.preventDefault();
    const item = current();
    if (!item || saving) return;
    if (isGitHub(item)) {
      if (item.configured && !item.connected && !item.code)
        void change("/channels/github/login", "POST", { session: item.session });
      return;
    }
    if (item.session && !item.pin) return;
    const data = Object.fromEntries(new FormData(event.target));
    if (item.pin) data.session = item.session;
    void change("/channels/" + item.id, "POST", data);
  });
  seeVersion.addEventListener("click", openVersion);
  refresh.addEventListener("click", () => void read());
  const poll = createVisiblePoll({
    immediate: true,
    intervalMs: () => (items.some((item) => item.session && !bound(item)) ? 2500 : 10000),
    run: read
  });

  return {
    target,
    versionChanged() {
      const info = version().agentStatus;
      if (!active() || !info || info === known) return;
      known = info;
      if (upgradeNeeded(info) || !agentOffers(info, "channels")) {
        revision++;
        unavailable(upgradeNeeded(info));
      } else if (!supported) {
        supported = true;
        void read();
      }
    },
    dispose() {
      abort.abort();
      poll.dispose();
      clearForm();
      items = [];
      root.replaceChildren();
    }
  };
}
