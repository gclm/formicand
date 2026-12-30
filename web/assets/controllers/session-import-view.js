import { language, ui } from "../ui/language.js";
import { icon } from "../ui/icons.js";
import { escapeHtml as esc } from "../ui/html.js";
import { sessionDate } from "../ui/time-format.js";
import { sourceLogo } from "./model-sources.js";

export const sources = { codex: "Codex", claude: "Claude Code", antigravity: "Antigravity" };
export const sessionCount = (count) =>
  language === "en" ? count + (count === 1 ? " session" : " sessions") : count + " 个会话";
export const projectCount = (count) =>
  language === "en" ? count + (count === 1 ? " project" : " projects") : count + " 个项目";
const logo = (program) => sourceLogo({ program }, 17);
const spinner = '<formicand-spinner class="ui-spinner" aria-hidden="true"></formicand-spinner>';
export const waiting = (text) => `<div class="import-prompt" role="status">${spinner}${esc(text)}</div>`;

export function importPanel() {
  const filters = Object.entries(sources)
    .map(
      ([id, name]) =>
        `<button type="button" data-source="${id}" aria-pressed="false">${logo(id)}${name}</button>`
    )
    .join("");
  return ui`<section class="modal-card settings-card import-card" role="dialog" aria-modal="true" aria-labelledby="import-heading">
    <header class="settings-heading"><div><h2 id="import-heading">导入会话</h2></div><button class="settings-nav-button" type="button" data-close aria-label="关闭">${icon("close")}</button></header>
    <div class="import-toolbar">
      <div class="import-filters" role="group" aria-label="会话来源"><button type="button" data-source="" aria-pressed="true">全部</button>${filters}</div>
      <label class="import-search">${icon("search")}<input type="search" autocomplete="off" placeholder="搜索项目或会话" aria-label="搜索项目或会话" /></label>
    </div>
    <div class="import-warning" role="status" hidden></div>
    <div class="import-content">
      <div class="import-projects" aria-label="项目与会话"></div>
      <section class="import-preview" aria-label="会话预览">
        <button type="button" data-back>${icon("arrow-left")}返回项目列表</button>
        <div class="import-transcript"></div>
        <label class="import-pick"><input type="checkbox" data-pick />选择此会话</label>
      </section>
    </div>
    <footer class="import-footer"><div role="status" data-total></div><button type="button" data-clear hidden>清空选择</button>
      <button type="button" class="app-button is-secondary" data-finish hidden>完成</button>
      <button type="button" class="app-button is-primary" data-import disabled>导入</button></footer>
  </section>`;
}

export function failureMarkup(failures, note) {
  return (
    esc(sessionCount(failures.length) + ui("未能导入") + note) +
    failures
      .map(
        ({ item, error }) => `<div class="import-error-item">
      ${logo(item.provider)}<div><strong>${esc(item.title)}</strong>
      <small>${esc(item.project.name || ui("未知项目"))} · ${esc(error)}</small></div>
    </div>`
      )
      .join("")
  );
}

export function groupSessions(sessions) {
  const byPath = new Map();
  for (const entry of sessions.sort(
    (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
  )) {
    const key = entry.project.projectId ?? entry.project.directory;
    if (!byPath.has(key))
      byPath.set(key, { ...entry.project, id: byPath.size, items: [], open: byPath.size === 0, limit: 60 });
    const group = byPath.get(key);
    group.items.push(entry);
    entry.group = group.id;
    entry.search = [
      entry.title,
      entry.directory,
      entry.displayDirectory,
      group.name,
      group.directory,
      group.displayDirectory,
      sources[entry.provider],
      entry.session
    ]
      .join(" ")
      .toLowerCase();
  }
  return [...byPath.values()];
}

function sessionRow(item, active, selected) {
  const { session, provider, title, updatedAt, imported } = item;
  const time = Number.isFinite(Date.parse(updatedAt)) ? sessionDate(updatedAt) : "";
  return ui`<div class="import-session${active === session ? " is-current" : ""}">
    <input type="checkbox" data-session="${esc(session)}" aria-label="${esc(title)}" ${imported ? "disabled" : selected.has(session) ? "checked" : ""}/>
    <button type="button" data-preview="${esc(session)}" title="${esc(title)}" aria-pressed="${active === session}">
    <span class="import-logo" title="${sources[provider]}">${logo(provider)}</span><span class="import-name">${esc(title)}</span>
    <span class="import-time">${imported ? ui("已导入") : esc(time)}</span>${icon("chevron-right")}</button>
  </div>`;
}

function chooseProject(group, projects) {
  if (!projects.length)
    return ui`<div class="import-destination">原目录不可用，请先在侧栏添加目标项目。</div>`;
  return ui`<label class="import-destination"><span>原目录不可用</span><select aria-label="目标项目" data-destination="${group.id}">
    <option value="">选择目标项目</option>
    ${projects.map((p) => `<option value="${esc(p.projectId)}" ${p.projectId === group.target ? "selected" : ""}>${esc(p.projectName)} · ${esc(p.projectDirectory)}</option>`).join("")}
    </select></label>`;
}

export function groupMarkup(group, projects, active, selected) {
  const { id, open, visible, name, directory, action, limit } = group;
  const title = name || ui("未知项目");
  const note = action === "create" ? ui("将新建") : action === "restore" ? ui("将恢复") : "";
  const summary = ui`<div class="import-project-head">
    <button type="button" data-toggle="${id}" aria-expanded="${open}" aria-label="${esc(title)}">${icon(open ? "chevron-down" : "chevron-right")}</button>
    <input type="checkbox" data-group="${id}" aria-label="${esc(ui("选择项目") + " " + title)}"/>
    <button type="button" data-toggle="${id}" aria-expanded="${open}" title="${esc(directory)}">
      <span class="import-project-info"><span class="import-project-title">${icon("folder")}<strong class="import-name">${esc(title)}</strong>${note ? `<span class="import-badge">${note}</span>` : ""}</span>
        <small class="import-name import-path"><bdi dir="ltr">${esc(group.displayDirectory || directory || ui("未记录工作目录"))}</bdi></small></span>
      <span class="import-count"></span>
    </button></div>`;
  const rows = open
    ? visible
        .slice(0, limit)
        .map((item) => sessionRow(item, active, selected))
        .join("")
    : "";
  const more =
    open && visible.length > limit ? ui`<button type="button" data-more="${id}">显示更多会话</button>` : "";
  return `<section class="import-project" data-project="${id}">${summary}${action === "choose" ? chooseProject(group, projects) : ""}${rows}${more}</section>`;
}

export function previewMarkup(item, { messages, total, incomplete }) {
  const notes = [];
  if (total > messages.length)
    notes.push(language === "en" ? `Last ${messages.length} messages` : `预览最后 ${messages.length} 条消息`);
  if (incomplete) notes.push(ui("将导入到最后一条完整回复"));
  return `<header><h3>${esc(item.title)}</h3><p title="${esc(item.directory)}">${icon("folder")}<span>${esc(item.displayDirectory || item.directory || ui("未记录工作目录"))}</span></p></header>
  ${notes.length ? `<p class="import-note">${esc(notes.join(" · "))}</p>` : ""}
  ${messages
    .map((m) =>
      m.role === "user"
        ? `<div class="import-user">${esc(m.text)}</div>`
        : `<div class="import-answer"><strong>${logo(item.provider)}${sources[item.provider]}</strong><div>${esc(m.text)}</div></div>`
    )
    .join("")}`;
}
