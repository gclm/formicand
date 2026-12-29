import { visualBounds } from "../../../src/kit/prototype/visual-bounds.js";
import { icon } from "../ui/icons.js";
import { escapeHtml as esc } from "../ui/html.js";
import { ui, language } from "../ui/language.js";
import { validComments, reviewPrompt } from "./messages.js";
import {
  bindImage,
  createThreadList,
  imageControl,
  readCommentImage,
  threadMarkup
} from "./comment-threads.js";
import { screenBox, localBox } from "./viewport.js";

const sessions = new Map();

// An outstanding send can outlive the drawer. Reopening the same design
// reconnects to that operation and does not offer a second submit button.
function draftSession(key, showToast) {
  if (sessions.has(key)) return sessions.get(key);
  const session = { notes: [], busy: false };
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    if (validComments(value)) session.notes = value;
  } catch (error) {
    if (!(error instanceof DOMException || error instanceof SyntaxError)) throw error;
    showToast(ui("未能读取本地评论草稿"));
  }
  function save(notes) {
    session.notes = notes;
    try {
      if (notes.length) localStorage.setItem(key, JSON.stringify(notes));
      else localStorage.removeItem(key);
      session.inMemory = false;
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      session.inMemory = true;
      showToast(ui("无法写入本地存储，评论草稿仅在本次使用期间保留"));
    }
  }
  function release() {
    if (!session.changed && !session.busy && !session.inMemory) sessions.delete(key);
  }
  Object.assign(session, { save, release });
  sessions.set(key, session);
  return session;
}

const labelButton = (action, name, label, index) =>
  `<button type="button" data-note="${action}" data-index="${index}" title="${label}" aria-label="${label}">${icon(name)}</button>`;

export function createComments(
  root,
  scene,
  view,
  { taskId, backend, ref, send, commentRequest, showToast, signal, changed, enterMode, reveal, onClose }
) {
  const { graph, boards } = scene;
  const stage = root.querySelector(".prototype-stage");
  const pins = root.querySelector(".prototype-pins");
  const editor = root.querySelector(".prototype-editor");
  const session = draftSession(
    "formicand.prototype." + JSON.stringify([backend, taskId, ref.path]),
    showToast
  );
  const boardById = (id) => boards.find((board) => board.id === id);
  let history,
    selection,
    activeIndex = -1,
    items = [],
    editing,
    thread,
    working = false,
    requestId;
  const feed = createThreadList({ ref, signal, commentRequest, showToast, changed: () => session.changed() });
  function markRow(index) {
    for (const row of history?.origin?.querySelectorAll("[data-review-index]") ?? []) {
      if (Number(row.dataset.reviewIndex) === index) row.setAttribute("aria-pressed", "true");
      else row.removeAttribute("aria-pressed");
    }
  }
  const notes = () => history?.comments ?? session.notes;

  function worldBox(note) {
    const b = boardById(note.boardId);
    if (!b) return;
    if (note.layerId) {
      if (note.layerId !== b.id && !graph.isWithin(note.layerId, b.id)) return;
      return visualBounds(graph, note.layerId);
    }
    const r = note.bounds;
    if (r.x < 0 || r.y < 0 || r.x + r.width > b.width + 0.001 || r.y + r.height > b.height + 0.001) return;
    return { ...r, x: b.x + r.x, y: b.y + r.y };
  }

  function position() {
    const size = editor.hidden
      ? null
      : {
          w: stage.clientWidth,
          h: stage.clientHeight,
          wide: editor.offsetWidth,
          tall: editor.offsetHeight
        };
    for (const item of items) {
      const screen = view.project(item.box);
      screenBox(item.el, screen);
      if (item.active && size) {
        const { w, h, wide, tall } = size;
        const pinX = screen.x + screen.width / 2;
        const left = pinX + wide * 0.75 < w ? pinX + 16 : pinX - wide - 16;
        const top = screen.y - tall - 12;
        const y =
          top >= 10
            ? top
            : screen.y + screen.height + tall + 12 <= h
              ? screen.y + screen.height + 12
              : screen.y + 16;
        editor.style.left = Math.max(10, Math.min(left, w - wide - 10)) + "px";
        editor.style.top = Math.max(10, Math.min(y, h - tall - 10)) + "px";
      }
    }
  }

  function paint() {
    items = [];
    pins.replaceChildren();
    const visible = history || root.dataset.mode === "comment" || selection;
    if (visible) {
      if (!history) {
        const visibleThreads = thread
          ? [...feed.threads.filter((t) => t.threadId !== thread.threadId), thread]
          : feed.threads;
        for (const t of visibleThreads) {
          if (t.deleted || t.x === undefined || t.y === undefined) continue;
          const active = t === thread;
          const box =
            active && t.region
              ? worldBox({ boardId: t.boardId, bounds: t.region })
              : { x: t.x, y: t.y, width: 1, height: 1 };
          if (!box) continue;
          const el = document.createElement("div");
          el.className =
            "prototype-pin is-thread" +
            (active ? " is-active" : "") +
            (active && t.region ? " is-region" : "");
          const pin = document.createElement("button");
          pin.type = "button";
          pin.dataset.note = "thread";
          pin.dataset.thread = t.threadId;
          pin.title = t.target + " · " + t.messages.at(-1).body;
          pin.setAttribute("aria-label", pin.title);
          pin.innerHTML = icon(t.status === "resolved" ? "check" : "chat");
          el.append(pin);
          pins.append(el);
          items.push({ box, el, active });
        }
      }
      const list = notes().slice();
      if (selection) list[activeIndex] = selection;
      list.forEach((note, i) => {
        const box = worldBox(note);
        if (!box) return;
        const active = activeIndex === i;
        const el = document.createElement("div");
        el.className = "prototype-pin" + (active ? " is-active" : "") + (!note.layerId ? " is-region" : "");
        const pin = document.createElement("button");
        pin.type = "button";
        pin.textContent = String(i + 1);
        pin.dataset.note = "open";
        pin.dataset.index = i;
        pin.setAttribute("aria-label", `${i + 1} ${note.target}`);
        pin.title = note.text || note.target;
        el.append(pin);
        pins.append(el);
        items.push({ box, el, active });
      });
    }
    view.dots(items.map((item) => item.box));
    position();
  }

  function close() {
    const wasOpen = !editor.hidden;
    editor.hidden = true;
    reveal();
    editor.replaceChildren();
    editing = selection = thread = requestId = undefined;
    activeIndex = -1;
    markRow(-1);
    paint();
    onClose();
    return wasOpen;
  }

  function canStart() {
    if (history || session.busy || working) return false;
    if (
      editor.querySelector('input[type="file"]')?.files.length ||
      (thread && editor.querySelector("textarea")?.value.trim())
    ) {
      editor.querySelector("textarea")?.focus({ preventScroll: true });
      return false;
    }
    if (editing && editing.value.trim() && editing.value !== selection.text) {
      editing.focus({ preventScroll: true });
      return false;
    }
    return true;
  }

  function ancestors(note) {
    if (!note.layerId) return [];
    const targets = [];
    let node = graph.getNode(note.layerId);
    while (node && node.id !== scene.page.id) {
      targets.push(node);
      node = graph.getNode(node.parentId);
    }
    return targets;
  }

  function open(note, index, { focus = false } = {}) {
    if (thread) close();
    const link =
      history && /^c[a-f0-9]{32}$/.test(note?.threadId)
        ? `<button type="button" data-note="thread" data-thread="${esc(note.threadId)}">${ui("查看讨论")}</button>`
        : "";
    if (!note || !worldBox(note)) {
      if (note) {
        markRow(index);
        editor.hidden = false;
        editor.style.left = "16px";
        editor.style.top = "16px";
        editor.innerHTML = `<header><strong>${ui("原目标已删除")} · ${esc(note.target)}</strong>${labelButton("cancel", "close", ui("关闭"), index)}</header><p>${esc(note.text)}</p>${link}`;
      } else showToast(ui("未找到这条评论对应的区域"));
      return;
    }
    if (!history && !canStart()) return;
    if (focus) view.focus(note.boardId);
    selection = { ...note };
    reveal(note.layerId);
    activeIndex = index;
    markRow(index);
    const title = `${icon("chat")}<strong>${esc(note.target)}</strong>`;
    if (history) {
      editor.innerHTML = `<header>${title}<span>${ui("已发送")}</span>${labelButton("cancel", "close", ui("关闭"), index)}</header><p>${esc(note.text)}</p>${link}`;
    } else {
      const targets = ancestors(note);
      const choose =
        targets.length > 1
          ? `<label class="prototype-target">${title}${icon("chevron-down")}<select aria-label="${ui("评论对象")}">${targets.map((n) => `<option value="${n.id}">${esc(n.name)}</option>`).join("")}</select></label>`
          : title;
      const saveLabel = index < session.notes.length ? ui("保存修改") : ui("暂存评论");
      editor.innerHTML = `<header>${choose}</header><textarea rows="2" maxlength="4000" placeholder="${ui("写下修改建议…")}" aria-label="${ui("修改建议")}"></textarea><footer>${imageControl()}<button type="button" data-note="cancel">${ui("取消")}</button><button type="button" data-note="post">${ui("发布评论")}</button><button type="button" class="prototype-primary" data-note="save">${saveLabel}</button></footer>`;
      const select = editor.querySelector("select");
      if (select)
        select.onchange = () => {
          requestId = undefined;
          const node = graph.getNode(select.value);
          reveal(node.id);
          editor.querySelector("strong").textContent = node.name;
          selection = {
            ...selection,
            target: node.name,
            layerId: node.id,
            bounds: localBox(visualBounds(graph, node.id), boardById(note.boardId))
          };
          paint();
          editing.focus({ preventScroll: true });
        };
      editing = editor.querySelector("textarea");
      editing.value = note.text ?? "";
      const saveButton = editor.querySelector('[data-note="save"]');
      const postButton = editor.querySelector('[data-note="post"]');
      const validate = () => {
        requestId = undefined;
        postButton.disabled = !editing.value.trim();
        const attached = editor.querySelector('input[type="file"]').files.length;
        saveButton.hidden = !!attached;
        saveButton.disabled = !!attached || postButton.disabled;
        postButton.classList.toggle("prototype-primary", !!attached);
      };
      bindImage(editor, validate, showToast);
      editing.oninput = validate;
      editing.onkeydown = (event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
          event.preventDefault();
          (saveButton.hidden ? postButton : saveButton).click();
        }
      };
      validate();
    }
    editor.hidden = false;
    paint();
    editing?.focus({ preventScroll: true });
  }

  function saveSelection() {
    const text = editing?.value.trim();
    if (!text) return;
    const next = session.notes.slice();
    next[activeIndex] = {
      ...selection,
      text,
      threadId: selection.threadId ?? "c" + crypto.randomUUID().replaceAll("-", "")
    };
    session.save(next);
    close();
    session.changed();
  }

  function select(note) {
    if (
      history ||
      session.busy ||
      working ||
      ((thread || editor.querySelector('input[type="file"]')?.files.length) && !canStart())
    )
      return;
    if (note.layerId && note.layerId === selection?.layerId) {
      editing?.focus({ preventScroll: true });
      return;
    }
    saveSelection();
    if (session.notes.length >= 100) {
      showToast(ui("请先发送已暂存的评论"));
      return;
    }
    open(note, session.notes.length);
  }

  function review(target, mode = "play") {
    close();
    history = target;
    if (history) {
      enterMode("history");
      open(history.comments[history.index], history.index, { focus: true });
    } else {
      enterMode(session.notes.length ? "comment" : mode);
    }
    paint();
  }

  function listMarkup() {
    const single = session.notes.every((note) => note.boardId === session.notes[0].boardId);
    const name = single ? session.notes[0].board : ref.title;
    const count = session.notes.length;
    const button =
      language === "en"
        ? `Send ${count} ${count === 1 ? "comment" : "comments"} to Maestro`
        : `发送 ${count} 条评论给 Maestro`;
    const rows = session.notes
      .map(
        (n, i) => `<li>
      <div><button type="button" data-note="edit" data-index="${i}"><span class="prototype-number">${i + 1}</span><strong>${worldBox(n) ? "" : ui("原目标已删除") + " · "}${esc(single ? n.target : n.board + " / " + n.target)}</strong></button>
      ${labelButton("edit", "pencil", ui("编辑评论"), i)}${labelButton("delete", "trash", ui("删除评论"), i)}</div>
      <p>${esc(n.text)}</p></li>`
      )
      .join("");
    return `<header><strong>${ui("待发送的评论")}</strong><span>${esc(name)}</span></header>
    <ol>${rows}</ol>
    <button type="button" data-note="send" class="prototype-primary" ${session.busy ? "disabled" : ""}>${icon("send")}${session.busy ? ui("正在发送…") : button}</button>`;
  }

  async function submit() {
    if (!session.notes.length || session.busy || !canStart()) return;
    const snapshot = session.notes;
    session.busy = true;
    session.changed?.();
    try {
      const ok = await send(reviewPrompt(ref, snapshot));
      if (ok && session.notes === snapshot) {
        session.save([]);
        if (!signal.aborted) void feed.refresh("open");
      }
      if (!ok && !signal.aborted) showToast(ui("评论未发送，草稿已保留"));
    } catch (error) {
      if (!signal.aborted) showToast(ui("评论未发送，草稿已保留"), { detail: error.message });
    } finally {
      session.busy = false;
      session.changed?.();
      session.release();
    }
  }

  async function discussion(action, threadId) {
    if (action === "list" && !history && !canStart()) return;
    working = true;
    editor.inert = true;
    try {
      const params = { action, threadId };
      if (action !== "list") params.requestId = requestId ??= crypto.randomUUID();
      if (action === "create") {
        params.digest = ref.digest;
        params.nodeId = selection.layerId ?? selection.boardId;
        if (!selection.layerId) params.bounds = selection.bounds;
      }
      if (action === "create" || action === "reply") {
        params.body = editor.querySelector("textarea").value.trim();
        params.image = await readCommentImage(editor);
      }
      if (signal.aborted) return;
      const result = await feed.request(params);
      if (signal.aborted) return;
      const item = result.threads[0];
      if (!item) return showToast(ui("未找到这条评论"));
      if (action === "create" && activeIndex < session.notes.length) {
        session.save(session.notes.filter((_, i) => i !== activeIndex));
      }
      close();
      history = undefined;
      if (root.dataset.mode !== "comment") enterMode("comment");
      else if (action !== "list") void feed.refresh(action === "create" ? "open" : undefined);
      thread = item;
      if (!thread.deleted) {
        if (thread.boardId) view.focus(thread.boardId);
        else view.fit({ x: thread.x - 80, y: thread.y - 80, width: 160, height: 160 });
        reveal(thread.nodeId);
      }
      editor.hidden = false;
      editor.style.left = editor.style.top = "16px";
      editor.innerHTML = threadMarkup(thread, result.images);
      const input = editor.querySelector("textarea");
      const reply = editor.querySelector('[data-note="reply"]');
      const validate = () => {
        requestId = undefined;
        reply.disabled = !input.value.trim();
        editor.querySelector('[data-note="resolve"],[data-note="reopen"]').disabled =
          !reply.disabled || !!editor.querySelector('input[type="file"]').files.length;
      };
      input.oninput = validate;
      input.onkeydown = (event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
          event.preventDefault();
          reply.click();
        }
      };
      bindImage(editor, validate, showToast);
      const log = editor.querySelector("ol");
      log.scrollTop = log.scrollHeight;
      for (const img of log.querySelectorAll("img"))
        img.onload = () => {
          log.scrollTop = log.scrollHeight;
          position();
        };
      paint();
    } catch (error) {
      if (!signal.aborted) showToast(ui("评论操作失败"), { detail: error.message });
    } finally {
      working = false;
      if (!signal.aborted) {
        editor.inert = false;
        changed();
      }
    }
  }

  function action(name, index, threadId) {
    if (working) return;
    if (name === "more") return void feed.more();
    if (name === "filter") return void feed.refresh(threadId);
    if (name === "thread") return void discussion("list", threadId);
    if (name === "post") return void discussion("create");
    if (["resolve", "reopen", "reply"].includes(name)) return void discussion(name, thread.threadId);
    if (name === "cancel") return close();
    if (name === "open" && history) return open(notes()[index], index);
    if (session.busy || history) return;
    if (name === "save") return saveSelection();
    if (name === "delete") {
      session.save(session.notes.filter((_, i) => i !== index));
      close();
      session.changed();
    } else if (name === "edit" || name === "open") {
      if ((thread || editor.querySelector('input[type="file"]')?.files.length) && !canStart()) return;
      if (editing && index === activeIndex) return editing.focus({ preventScroll: true });
      saveSelection();
      enterMode("comment");
      open(notes()[index], index, { focus: name === "edit" });
    } else if (name === "send") void submit();
  }

  session.changed = () => {
    paint();
    changed();
  };
  signal.addEventListener(
    "abort",
    () => {
      markRow(-1);
      session.changed = undefined;
      session.release();
    },
    { once: true }
  );
  return {
    action,
    review,
    position,
    paint,
    close,
    select,
    canStart,
    listMarkup,
    refreshThreads: feed.refresh,
    threadListMarkup: feed.listMarkup,
    get pending() {
      return session.notes;
    },
    get editing() {
      return Boolean(editing || thread);
    },
    get busy() {
      return session.busy || working;
    },
    get isHistory() {
      return Boolean(history);
    }
  };
}
