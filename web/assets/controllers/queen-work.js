import { icon } from "../ui/icons.js";
import { ui } from "../ui/language.js";
import { createWorkDrafts, questionKey, replyParts, writeKey } from "./queen-work-drafts.js";
import { escapeHtml as esc } from "../ui/html.js";
import { jobCourse, jobStage, jobStatus } from "../ui/queen-jobs.js";
import { outputGroup, versionHistory, workRow, workSource, workTime, workVersion } from "../ui/queen-work.js";

const button = (action, label, symbol, cls = "", disabled = false) =>
  `<button type="button" class="app-button ${cls}" data-work-action="${action}"${disabled ? " disabled" : ""}>${symbol ? icon(symbol) : ""}${esc(label)}</button>`;
const short = (value, max = 150) => (value.length <= max ? value : value.slice(0, max) + "…");
const isReady = (draft) => replyParts(draft).every((value) => value !== "");
const canContinue = (w) => !["gone", "unpaired", "undelivered", "sending", "unknown"].includes(w.state);

/** The drafts, recipient and run of this editor are independent of the owner's chat composer. */
export function createWorkPanel({
  pane,
  body,
  foot,
  storage,
  paint,
  request,
  mark,
  away,
  goMarkup,
  topics,
  openTopic,
  showToast
}) {
  let enabled = false;
  let owner,
    selected,
    works = new Map();
  let scope = "",
    query = "",
    search = false,
    all = false,
    editor,
    menu = false;
  let generation = 0;
  const store = createWorkDrafts(storage, showToast);
  const { questions, drafts, stale } = store;
  const sending = new Set(),
    errors = new Map();
  const topic = (id) => topics().find((t) => t.id === id)?.name ?? ui("原对话");
  const current = () => works.get(selected);
  const tools = { away, mark, topic };
  function reset(nextOwner) {
    if (owner !== nextOwner) {
      generation++;
      store.bind(nextOwner);
      errors.clear();
      sending.clear();
      scope = query = "";
      all = search = false;
      owner = nextOwner;
    }
    enabled = false;
    selected = editor = undefined;
    menu = false;
    works = new Map();
  }
  function receive(next, previous = works.values()) {
    enabled = true;
    for (const w of previous) {
      const updated = next.get(w.id);
      if (!updated) continue;
      let changed = false;
      for (const q of w.questions) {
        const key = questionKey(w, q);
        const value = questions.get(key);
        if (value && !sending.has(key) && !updated.questions.some((p) => questionKey(updated, p) === key)) {
          store.keepReply(w.id, value);
          changed = true;
          questions.delete(key);
        }
      }
      if (updated.runId !== w.runId) {
        if (selected === w.id) menu = false;
        if (!sending.has(writeKey(w)) && drafts.has(writeKey(w)) && !w.uncertain) {
          store.keep(w.id, drafts.get(writeKey(w)).text, true);
          drafts.delete(writeKey(w));
          changed = true;
        }
      }
      if (w.uncertain && !updated.uncertain) {
        errors.delete(w.id);
        drafts.delete(writeKey(w));
        changed = true;
      }
      if (changed) store.save(updated);
      if ((updated.runId !== w.runId || (w.uncertain && !updated.uncertain)) && editor === writeKey(w))
        editor = undefined;
    }
    works = next;
  }

  function select(id, { compose = false, question } = {}) {
    menu = false;
    selected = id;
    const job = current();
    editor = compose && job ? writeKey(job) : undefined;
    if (question)
      requestAnimationFrame(() => {
        if (selected === id)
          body
            .querySelector(`[data-work-question="${CSS.escape(question)}"]`)
            ?.scrollIntoView({ block: "nearest" });
      });
  }

  function filters() {
    const options = [{ id: "", name: ui("全部对话") }, ...topics()];
    if (!options.some((o) => o.id === scope)) scope = "";
    return `<div class="qw-filters" data-view-key="filters">${
      search
        ? `<input type="search" aria-label="${esc(ui("搜索工作或文件"))}" placeholder="${esc(ui("搜索工作或文件"))}" value="${esc(query)}" data-work-search>`
        : `<label><span>${esc(scope ? topic(scope) : ui("全部对话"))}</span>${icon("chevron-down")}<select data-work-scope aria-label="${esc(ui("发起对话"))}">${options.map((o) => `<option value="${esc(o.id)}"${o.id === scope ? " selected" : ""}>${esc(o.name)}</option>`).join("")}</select></label>`
    }
      <button type="button" data-work-action="search" aria-label="${esc(search ? ui("关闭搜索") : ui("搜索工作或文件"))}">${icon(search ? "close" : "search")}</button>
    </div>`;
  }

  function list(tab, loose) {
    const header = filters();
    const term = query.trim().toLowerCase();
    const matches = (w) =>
      !term ||
      [
        w.title,
        topic(w.origin),
        w.computerName,
        w.projectName,
        ...w.versions.flatMap((v) => v.files.map((f) => f.name))
      ].some((s) => s?.toLowerCase().includes(term));
    const items = [...works.values()]
      .filter((w) => (!scope || w.origin === scope) && matches(w))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    let inside = "";
    if (tab === "outputs") {
      inside =
        items
          .filter((w) => w.versions.some((v) => v.files.length))
          .sort((a, b) => b.versions.at(-1).at.localeCompare(a.versions.at(-1).at))
          .map((w) => outputGroup(w, tools))
          .join("") + loose(scope, term);
    } else {
      for (const [stage, label] of [
        ["asking", ui("等你处理")],
        ["running", ui("进行中")],
        ["ended", ui("最近完成")]
      ]) {
        const group = items.filter((w) => jobStage(w) === stage);
        if (!group.length) continue;
        const more = stage === "ended" && group.length > 5;
        inside += `<section class="qw-list" data-view-key="work-list:${stage}"><h3>${esc(label)} ${stage === "ended" ? "" : group.length}${more ? `<button type="button" data-work-action="all">${esc(all ? ui("收起") : ui("查看全部"))}${icon("chevron-right")}</button>` : ""}</h3>${(more && !all ? group.slice(0, 5) : group).map((w) => workRow(w, tools)).join("")}</section>`;
      }
    }
    return (
      header +
      (inside ||
        `<div class="queen-side-empty">${icon(tab === "jobs" ? "activity" : "file-text")}<p>${esc(term ? ui("没有找到") : tab === "jobs" ? ui("还没有工作") : ui("还没有产出"))}</p></div>`)
    );
  }

  const record = (w, q) => {
    const key = questionKey(w, q);
    if (!questions.has(key))
      questions.set(key, {
        answers: q.parts.map((p) => (p.multiple ? [] : "")),
        other: new Set(),
        skipped: new Set()
      });
    return questions.get(key);
  };

  function prompt(w, q) {
    const key = questionKey(w, q);
    const draft = record(w, q);
    const waiting = sending.has(key);
    const fields = q.parts
      .map((part, i) => {
        const options = Array.isArray(part.options)
          ? part.options.filter((option) => typeof option === "string")
          : [];
        const answer = draft.answers[i];
        const other = draft.other.has(i) || !options.length;
        const skipped = draft.skipped.has(i);
        const option = (value, index) => {
          const checked =
            value === null
              ? other
              : !other && (Array.isArray(answer) ? answer.includes(value) : value === answer);
          return `<label class="qw-option"><input type="${part.multiple ? "checkbox" : "radio"}" data-part="${i}" data-option="${index}" name="${esc(key)}-${i}"${skipped ? " disabled" : ""}${checked ? " checked" : ""}><span>${esc(value ?? ui("其他答复"))}</span></label>`;
        };
        const skip =
          w.kind === "maestro" && !part.required
            ? `<label class="qw-option"><input type="checkbox" data-work-skip data-part="${i}"${skipped ? " checked" : ""}><span>${esc(ui("跳过此题"))}</span></label>`
            : "";
        const text = other
          ? `<textarea data-work-text data-part="${i}" aria-label="${esc(part.question)}" placeholder="${esc(ui("输入答复"))}" rows="2" maxlength="16000"${skipped ? " disabled" : ""}>${esc(typeof answer === "string" ? answer : "")}</textarea>`
          : "";
        const controls = q.ownerOnly
          ? ""
          : options.map(option).join("") + (options.length ? option(null, -1) : "") + text + skip;
        return `<fieldset data-view-key="question:${esc(key)}:${i}"${waiting ? " disabled" : ""}><legend>${esc(part.question)}</legend>${part.context ? `<p>${esc(part.context)}</p>` : ""}${controls}</fieldset>`;
      })
      .join("");
    const target = w.kind === "queen" ? "Queen" : "Maestro";
    const send = q.ownerOnly
      ? `<small>${esc(ui("请在执行电脑上亲自处理"))}</small>${goMarkup(w)}`
      : `<small>${esc(ui("答复 {name}").replace("{name}", () => target))}</small>${button("answer", waiting ? ui("发送中…") : ui("发送答复"), null, "is-primary", waiting || away(w) || !isReady(draft))}`;
    return `<div class="qw-box" data-view-key="ask:${esc(key)}" data-work-question="${esc(q.id)}">${fields}<div class="qw-spread">${send}</div></div>`;
  }

  function alert(text, inside = "", kind = "") {
    return `<div class="qw-box qw-alert ${kind}" role="status">${icon("circle-alert")}<div><strong>${esc(text)}</strong>${inside}</div></div>`;
  }

  function detail(w) {
    store.restore(w);
    const offline = away(w);
    const history = versionHistory(w);
    const target = topic(w.origin);
    const source = w.kind === "queen" ? "Queen · " + ui("本机") : [w.computerName, w.projectName].join(" · ");
    const offlineText =
      offline && canContinue(w)
        ? alert(
            ui("电脑离线"),
            `<p>${esc(ui`上次同步 ${workTime(w.updatedAt)}`)}</p>${button("check", ui("检查连接"), "refresh", "", sending.has(w.id))}`
          )
        : "";
    const missed = (w.blocked ?? [])
      .map((r) =>
        alert(
          ui("未能发回「{name}」").replace("{name}", () => target),
          `<p>${esc(ui("原对话暂时打不开，已保留工作记录和文件。"))}</p><button type="button" class="app-button" data-work-action="redeliver" data-work-receipt="${esc(r.id)}">${icon("refresh")}${esc(ui("检查原对话"))}</button>`,
          "qw-danger"
        )
      )
      .join("");
    const failed =
      w.collection === "blocked"
        ? alert(
            ui("文件未收齐"),
            button("check", ui("重新获取文件"), "refresh", "", offline || sending.has(w.id))
          )
        : "";
    const late = stale.get(w.id);
    const pending = w.questions.map((q) => prompt(w, q)).join("");
    const last = w.versions.at(-1);
    const summary =
      last && last.runId === w.runId && !last.files.length
        ? `<p class="qw-summary">${esc(last.summary)}</p>`
        : "";
    const progress = w.steps.findLast((s) => s.runId === w.runId && s.completed !== undefined);
    return `<div class="qw-detail" data-view-key="work:${esc(w.id)}">
      <div class="qw-spread qw-status"><strong>${esc(w.title)}</strong><span class="queen-job-state is-${esc(w.state)}">${esc(w.stopping ? ui("正在停止") : jobStatus(w))}</span></div>
      <div class="qw-spread qw-source"><small>${mark(w)} ${esc(source)}</small><button type="button" data-work-action="origin">${esc(ui("发回{name}").replace("{name}", () => target))}${icon("arrow-up-right")}</button></div>
      ${offlineText}${missed}${failed}
      ${w.uncertain ? alert(ui("送达情况待核对"), button("check", ui("检查进度"), "refresh", "", offline || sending.has(w.id)) + button("retry-message", ui("重试这条消息"), "rotate-ccw", "", offline || sending.has(w.id))) : ""}
      ${errors.has(w.id) ? alert(errors.get(w.id), "", "qw-danger") : ""}
      ${late ? alert(late.message ? ui("执行已更新") : ui("已在另一台设备上处理"), `<p>${esc(short(late.text))}</p>${button("copy", late.message ? ui("复制草稿") : ui("复制我的答复"), "copy")}`) : ""}
      ${pending}
      ${progress && (jobStage(w) === "running" || w.state === "stopped") ? `<section class="qw-section"><h3>${esc(progress.text)}<small>${progress.completed} / ${progress.total}</small></h3><progress value="${progress.completed}" max="${progress.total}"></progress></section>` : ""}
      ${summary}${history}
      <section class="qw-section"><h3>${esc(ui("工作记录"))}</h3>${jobCourse(w, { away: offline })}</section>
      ${w.kind === "maestro" && !w.questions.some((q) => q.ownerOnly) ? goMarkup(w) : ""}
    </div>`;
  }

  function footer(w) {
    if (w.questions.length) {
      const others = [...works.values()].filter((x) => x.id !== w.id && x.questions.length);
      return others.length
        ? `<div class="qw-spread qw-next"><small>${esc(ui("还有 {n} 件等你处理").replace("{n}", String(others.length)))}</small><button type="button" data-queen-job="${esc(others[0].id)}">${icon("arrow-up-right")}${esc(others[0].title)}</button></div>`
        : "";
    }
    if (!canContinue(w) || w.stopping || w.uncertain || (away(w) && editor !== writeKey(w))) return "";
    const key = writeKey(w);
    const continued = jobStage(w) === "ended";
    const label = continued ? ui("继续这件事") : ui("补充要求");
    if (editor !== key) return button("compose", label, "plus", continued ? "is-primary" : "");
    const draft = drafts.get(key);
    const busy = sending.has(key);
    const heading =
      continued && w.versions.length
        ? ui("在{version}上继续").replace("{version}", workVersion(w.versions.length))
        : label;
    return `<div class="qw-editor" data-view-key="edit:${esc(key)}"><div class="qw-spread">${esc(heading)}<button type="button" data-work-action="dismiss" aria-label="${esc(ui("关闭"))}">${icon("close")}</button></div>
      <div><textarea data-work-message rows="3" maxlength="16000" aria-label="${esc(label)}" placeholder="${esc(label)}"${busy ? " disabled" : ""}>${esc(draft?.text ?? "")}</textarea>
      <div class="qw-spread"><small>${esc(continued && w.versions.length ? ui("保留之前的版本") : workSource(w))}</small>${button("message", continued ? ui("开始续做") : ui("发送补充"), null, "is-primary", busy || away(w) || !draft?.text.trim())}</div></div></div>`;
  }

  function more(w) {
    const stop = jobStage(w) !== "ended" && canContinue(w) && !away(w) && !w.stopping;
    return `<div class="qw-more"><button type="button" data-work-action="menu" aria-label="${esc(ui("工作操作"))}" aria-expanded="${menu}">${icon("more")}</button>${menu ? `<div class="qw-popup">${button("origin", ui("查看原对话"), "arrow-up-right")}${w.versions.length > 1 ? button("history", ui("查看历史版本"), "history") : ""}${stop ? `<button type="button" data-work-action="stop" class="qw-danger">${icon("square")}<span>${esc(ui("停止本次执行"))}<small>${esc(ui("已完成的记录和版本会保留。"))}</small></span></button>` : ""}</div>` : ""}</div>`;
  }

  function questionAt(element) {
    const id = element.closest("[data-work-question]")?.dataset.workQuestion;
    return current()?.questions.find((q) => q.id === id);
  }

  function syncAnswer(element, q) {
    const box = element.closest("[data-work-question]");
    const send = box?.querySelector('[data-work-action="answer"]');
    if (send)
      send.disabled =
        away(current()) || sending.has(questionKey(current(), q)) || !isReady(record(current(), q));
  }
  pane.addEventListener("input", (event) => {
    const node = event.target;
    if (node.matches("[data-work-search]")) {
      query = node.value;
      paint();
      return;
    }
    const w = current();
    if (!w) return;
    if (node.matches("[data-work-message]")) {
      drafts.set(writeKey(w), { text: node.value });
      store.save(w);
      foot.querySelector('[data-work-action="message"]').disabled = away(w) || !node.value.trim();
    } else if (node.matches("[data-work-text]")) {
      const q = questionAt(node);
      if (!q) return;
      const draft = record(w, q);
      draft.answers[Number(node.dataset.part)] = node.value;
      draft.operationId = undefined;
      store.save(w);
      syncAnswer(node, q);
    }
  });
  pane.addEventListener("change", (event) => {
    const node = event.target;
    if (node.matches("[data-work-scope]")) {
      scope = node.value;
      paint();
      return;
    }
    if (!node.matches("[data-option], [data-work-skip]")) return;
    const q = questionAt(node);
    if (!q) return;
    const draft = record(current(), q);
    const part = Number(node.dataset.part);
    if (node.matches("[data-work-skip]")) {
      if (node.checked) draft.skipped.add(part);
      else draft.skipped.delete(part);
      draft.operationId = undefined;
      store.save(current());
      paint();
      return;
    }
    const index = Number(node.dataset.option);
    const options = q.parts[part].options;
    if (index < 0) {
      draft.other.add(part);
      draft.answers[part] = "";
    } else {
      draft.other.delete(part);
      if (q.parts[part].multiple) {
        const selected = new Set(Array.isArray(draft.answers[part]) ? draft.answers[part] : []);
        if (node.checked) selected.add(options[index]);
        else selected.delete(options[index]);
        draft.answers[part] = [...selected];
      } else draft.answers[part] = options[index];
    }
    draft.operationId = undefined;
    store.save(current());
    paint();
    const parent = node.closest("fieldset");
    for (const input of parent?.querySelectorAll("[data-option]") ?? [])
      input.checked = input.hasAttribute("checked");
    parent?.querySelector("textarea")?.focus();
  });

  async function act(w, action, node) {
    const epoch = generation;
    const q = questionAt(node);
    const key = action === "answer" && q ? questionKey(w, q) : action === "message" ? writeKey(w) : w.id;
    if (sending.has(key)) return;
    const draft =
      action === "answer" && q ? record(w, q) : action === "message" ? drafts.get(key) : undefined;
    const payload = { runId: w.runId };
    if (action === "answer") {
      if (!draft || !q || q.ownerOnly || !isReady(draft)) return;
      payload.question = q.id;
      payload.answers = replyParts(draft);
    } else if (action === "message") {
      if (!draft?.text.trim()) return;
      payload.message = draft.text.trim();
    } else if (action === "redeliver") payload.receipt = node.dataset.workReceipt;
    if (action === "retry-message") payload.pending = w.pending;
    if (draft) {
      payload.operationId = draft.operationId ??= crypto.randomUUID();
      store.save(w);
    }
    errors.delete(w.id);
    sending.add(key);
    paint();
    const endpoint = "/works/" + encodeURIComponent(w.id);
    try {
      await request(endpoint + "/" + action, { method: "POST", body: payload });
      if (epoch !== generation) return;
      if (action === "answer") {
        questions.delete(key);
        stale.delete(w.id);
      }
      if (action === "message" || action === "retry-message") {
        drafts.delete(writeKey(w));
        if (editor === writeKey(w)) editor = undefined;
      }
    } catch (error) {
      if (epoch !== generation) return;
      if (q && action === "answer" && !works.get(w.id)?.questions.some((item) => item.id === q.id)) {
        store.keepReply(w.id, draft);
        questions.delete(key);
      } else errors.set(w.id, error.message);
    } finally {
      if (epoch === generation) {
        sending.delete(key);
        if ((draft || action === "retry-message") && works.has(w.id)) store.save(works.get(w.id));
        paint();
      }
    }
  }
  pane.addEventListener("click", (event) => {
    const node = event.target.closest("[data-work-action]");
    if (!node) return;
    const action = node.dataset.workAction;
    if (action === "search") {
      search = !search;
      query = "";
      paint();
      body.querySelector("[data-work-search]")?.focus();
      return;
    }
    if (action === "all") {
      all = !all;
      paint();
      return;
    }
    const w = current();
    if (!w) return;
    if (action === "menu") {
      menu = !menu;
      paint();
      if (menu) pane.querySelector(".qw-popup button")?.focus();
      return;
    }
    menu = false;
    if (action === "origin") {
      paint();
      openTopic(w.origin);
      return;
    }
    if (action === "copy") {
      navigator.clipboard
        .writeText(stale.get(w.id).text)
        .then(() => showToast(ui("已复制")))
        .catch((error) => showToast(error.message));
      return;
    }
    if (action === "history") {
      paint();
      body.querySelector("[data-work-versions]")?.scrollIntoView({ block: "start" });
      return;
    }
    if (action === "compose" || action === "dismiss") {
      editor = action === "compose" ? writeKey(w) : undefined;
      paint();
      foot.querySelector("[data-work-message]")?.focus();
      return;
    }
    void act(w, action, node);
  });
  pane.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menu) {
      event.preventDefault();
      menu = false;
      paint();
      pane.querySelector('[data-work-action="menu"]')?.focus();
    } else if (
      event.key === "Enter" &&
      !event.isComposing &&
      (event.ctrlKey || event.metaKey) &&
      event.target.matches("[data-work-message],[data-work-text]")
    ) {
      event.preventDefault();
      event.target.closest(".qw-box,.qw-editor").querySelector(".app-button.is-primary")?.click();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (menu && !event.target.closest(".qw-more")) {
      menu = false;
      paint();
    }
  });
  return { receive, select, reset, list, detail, footer, more, enabled: () => enabled };
}
