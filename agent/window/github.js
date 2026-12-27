"use strict";

// Load only on a new login or an explicit refresh. Status polling must not reset a project being chosen.
window.queenGitHubRepositories = function (request, changed, install) {
  const $ = (id) => document.getElementById(id);
  const section = $("github-settings");
  const picker = $("github-repository");
  const projects = $("github-target");
  const refresh = $("github-refresh");
  const auto = $("github-automatic");
  const autoRow = $("github-automatic-row");
  const save = $("github-save");
  const stop = $("github-stop");
  let session,
    data,
    generation = 0;

  function info(text) {
    $("github-info").textContent = text;
    $("github-info").hidden = !text;
  }

  function busy(value) {
    for (const input of section.querySelectorAll("input, select, button")) input.disabled = value;
  }

  function updateAction() {
    const repo = data.repositories[picker.selectedIndex];
    autoRow.hidden = !projects.value || !repo?.available;
    save.disabled = projects.value === "missing" && auto.checked;
    save.textContent = repo?.enabled
      ? "保存关联"
      : !autoRow.hidden && auto.checked
        ? "接收通知并自动派活"
        : "接收通知";
  }

  function select() {
    const repo = data.repositories[picker.selectedIndex];
    autoRow.hidden = true;
    auto.checked = repo?.automatic ?? true;
    $("github-mapping").hidden = save.hidden = !repo?.available;
    stop.hidden = !repo?.enabled;
    projects.replaceChildren(new Option("不关联项目", ""));
    if (!repo) return info("没有可选仓库。请先在 GitHub 为仓库安装此应用并授予访问权限，再刷新列表。");
    if (!repo.available) return info("已失去仓库访问权限。请检查 GitHub 上的安装设置，或停止接收通知。");
    for (const [index, target] of data.targets.entries()) {
      const option = new Option(target.label, String(index));
      projects.add(option);
      if (target.computer === repo.target?.computer && target.project === repo.target.project)
        option.selected = true;
    }
    if (repo.target && !projects.value) {
      const missing = new Option("已关联的项目暂不可用", "missing");
      projects.add(missing);
      missing.selected = true;
      missing.disabled = true;
      updateAction();
      return info("原来的电脑离线或项目不可用。可先关闭自动派活，或选择新的关联。");
    }
    save.disabled = false;
    updateAction();
    info(data.targets.length ? "" : "还没有在线项目。可以先接收通知，电脑上线后刷新列表再关联。");
  }

  function draw(id) {
    picker.replaceChildren(
      ...data.repositories.map(
        (repo) => new Option((repo.enabled ? "已选 · " : "") + repo.name, String(repo.id))
      )
    );
    picker.hidden = !picker.options.length;
    $("github-install").hidden = !picker.hidden || !data.appSlug;
    if (id && data.repositories.some((repo) => String(repo.id) === id)) picker.value = id;
    select();
  }

  async function load() {
    const seq = ++generation;
    busy(true);
    info("正在读取仓库和在线项目…");
    try {
      const result = await request("/api/channels/github/repositories?session=" + session);
      if (seq !== generation || result.session !== session) return;
      data = result;
      busy(false);
      draw(picker.value);
    } catch (error) {
      if (seq === generation) {
        refresh.disabled = false;
        info(error.message || "读取仓库失败，请刷新列表。");
      }
    }
  }

  async function configure(enabled) {
    const seq = ++generation;
    const repo = data.repositories[picker.selectedIndex];
    const target =
      enabled && projects.value
        ? projects.value === "missing"
          ? repo.target
          : data.targets[Number(projects.value)]
        : undefined;
    busy(true);
    try {
      await request("/api/channels/github/repositories", "POST", {
        session,
        repository: repo.id,
        enabled,
        ...(target
          ? { target: { computer: target.computer, project: target.project }, automatic: auto.checked }
          : {})
      });
      if (seq !== generation) return;
      repo.enabled = enabled;
      repo.target = target;
      repo.automatic = target ? auto.checked : undefined;
      busy(false);
      draw(String(repo.id));
      info(
        enabled
          ? repo.automatic
            ? "已保存，符合条件时自动派活。"
            : "已保存，不自动派活。"
          : "已停止接收这个仓库的通知。"
      );
      changed();
    } catch (error) {
      if (seq === generation) {
        busy(false);
        info(error.message || "保存失败，请刷新列表。");
      }
    }
  }

  picker.addEventListener("change", select);
  auto.addEventListener("change", updateAction);
  projects.addEventListener("change", () => {
    updateAction();
    info("");
  });
  $("github-install").addEventListener("click", () => {
    if (data?.appSlug && !data.repositories.length) install(data.appSlug);
  });
  refresh.addEventListener("click", load);
  save.addEventListener("click", () => void configure(true));
  stop.addEventListener("click", () => void configure(false));

  return function show(id) {
    if (id === session) return;
    session = id;
    generation++;
    data = undefined;
    section.hidden = !id;
    $("github-install").hidden = true;
    autoRow.hidden = true;
    picker.replaceChildren();
    projects.replaceChildren();
    $("github-mapping").hidden = picker.hidden = save.hidden = stop.hidden = true;
    info("");
    if (id) void load();
  };
};
