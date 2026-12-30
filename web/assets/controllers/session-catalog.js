import { catalogUpdate, createRecentConversations } from "./recent-conversations.js";
import { createConversationPages, latestSavedUser, PAGE_SIZE } from "./conversation-pages.js";
import { createConversationSnapshots } from "./conversation-snapshots.js";
import { ui } from "../ui/language.js";
import { applyMainParkEvent, mergeRuntimeEvents, streamRecordKey } from "../conversation.js";
import { applyCatalogRecord } from "./catalog-records.js";
import { remoteComputer } from "../ui/remote-computer.js";
import { createCoalescedRead } from "./coalesced-read.js";
import { conversationTitle } from "./work-title.js";
import { messageUploads } from "./session-files.js";

export const workspaceDisplayName = (value) => {
  const raw = String(value || "");
  if (/^\/+\s*$/.test(raw)) return "/";
  if (/^[A-Za-z]:[\\/]+$/.test(raw)) return raw.slice(0, 2) + "\\";
  const normalized = raw.replace(/[\\/]+$/, "");
  if (!normalized) return ui("选择文件夹");
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || normalized;
};

export function createSessionCatalog({
  adoptArtifactTask,
  state,
  api,
  historyCache,
  composerSession,
  composerModel,
  projectController,
  connection,
  taskNotifications,
  initialConversationTaskId,
  connectedBackend,
  resetBackendFiles,
  beginNewConversation,
  resetRequirements,
  onOnline,
  onBackendChanged,
  onCatalogChanged,
  onLocalProgramChanged,
  composerHasUnsentContent,
  renderConversationList,
  captureScrollAnchor,
  paintTopbarContext,
  renderAll,
  renderEmpty,
  updateSendButton,
  showToast
}) {
  const recent = createRecentConversations(api);
  const snapshots = createConversationSnapshots(historyCache, () => boundBackendId);
  // A new selection owns each read's side effects, even on an A → B → A round trip.
  let selection;
  let listRequestSequence = 0;
  let latestListRead;
  const catalogReads = createCoalescedRead((_key, options) => refreshState(options));
  const detailReads = createCoalescedRead(readDetail);
  let renderedDetailSignature;

  function readProjectCatalog(requestSequence = ++listRequestSequence, isCurrent = () => true) {
    const request = api("/api/tasks").then((data) => {
      // All list readers share one ordering, including independent documents.
      // A superseded caller waits for the latest catalog instead of proceeding
      // with an old project identity while a newer request is still in flight.
      if (requestSequence !== listRequestSequence) return latestListRead;
      if (isCurrent()) projectController.accept(data);
      return data;
    });
    latestListRead = request;
    return request;
  }

  function refresh(options) {
    return catalogReads("catalog", options);
  }

  /**
   * The connection is one state with one transition notice.
   *
   * Repeated polling failures must not stack identical warnings; the reconnect
   * notice is the same state turning back on, and the catalog read that follows
   * it refreshes every conversation from the backend rather than from memory.
   */
  function setOnlineState(online) {
    const changed = state.online !== online;
    state.online = online;
    onOnline(online);
    if (!changed) return;
    // A transient catalog outage leaves the visible page and its pending read
    // with their owner. Only changing or losing the session retires that owner.
    if (!online) recent.clear();
    const name = remoteComputer()?.name;
    if (online) showToast(name ? ui`${name} 已重新连接` : ui("本机节点已重新连接"), { tone: "success" });
    else
      showToast(name ? ui`${name} 连接中断，正在重连…` : ui("本机节点连接中断，正在重连…"), {
        tone: "danger"
      });
  }

  /**
   * A Main question in another conversation is a notification, not a reason to
   * switch: the selected conversation keeps its place and the sidebar carries
   * the dot. The first catalog seeds the set so opening the page is quiet.
   */
  let catalogQuestionsSeen = false;
  const pendingQuestionIds = new Set();
  function announcePendingQuestions() {
    const current = new Set();
    for (const task of state.tasks) {
      if (!task.pendingQuestion) continue;
      current.add(task.taskId);
      if (catalogQuestionsSeen && task.taskId !== state.selected && !pendingQuestionIds.has(task.taskId))
        showToast(ui("Maestro 有问题等你回答"), {
          detail: conversationTitle(task),
          tone: "warn"
        });
    }
    pendingQuestionIds.clear();
    for (const taskId of current) pendingQuestionIds.add(taskId);
    catalogQuestionsSeen = true;
  }

  // Only merge a proven single metadata revision. A gap may include a history or Run change.
  function acceptCatalogMetadata(task) {
    const loaded = state.detail?.task;
    if (state.detail?.loading || !catalogUpdate(loaded, task)) return;
    state.detail.task = {
      ...loaded,
      title: task.title,
      pinned: task.pinned,
      archived: task.archived,
      updatedAt: task.updatedAt,
      version: task.version,
      catalogOnlyVersion: task.catalogOnlyVersion
    };
    paintTopbarContext();
  }

  /**
   * Adopt one authoritative catalog, whether it came from `/api/tasks` or from a
   * snapshot the event client took. Replacing the lists here is what makes a
   * reconnect consistent: the sequence and revisions move in the same step.
   */
  async function applyCatalog(data, { poll = false } = {}) {
    if (!data || typeof data !== "object") return;
    recent.reconcile(state.tasks);
    announcePendingQuestions();
    if (typeof data.workspaceRoot === "string" && data.workspaceRoot.trim()) {
      state.workspaceRoot = data.currentWorkspaceRoot || data.workspaceRoot;
      if (!state.workspacePath) state.workspacePath = state.workspaceRoot;
      state.workspaceLabel = workspaceDisplayName(state.workspacePath);
    }
    composerModel.acceptCatalog(data);
    const reconnecting = state.online === false;
    setOnlineState(true);
    const defaultTask = state.tasks.find((task) => !task.archived);
    const linkedTaskId = initialConversationTaskId;
    initialConversationTaskId = null;
    if (linkedTaskId && !state.tasks.some((task) => task.taskId === linkedTaskId))
      showToast(ui("找不到链接中的会话，可能已被移除"));
    // The composer is usable before this first catalog lands. Text, attachments
    // or an upload still running in it are a new conversation: neither picking
    // the default conversation nor replacing one that disappeared may carry that
    // draft away from the person who typed it.
    const missingSelection = Boolean(
      state.selected && !state.tasks.some((task) => task.taskId === state.selected)
    );
    if ((!state.selected || missingSelection) && !state.composingNew && composerHasUnsentContent())
      state.composingNew = true;
    if (!state.selected && defaultTask && !state.composingNew) state.selected = defaultTask.taskId;
    if (missingSelection) {
      selection = undefined;
      state.detail = null;
      state.selected = state.composingNew ? null : defaultTask?.taskId || null;
    }
    renderConversationList();
    if (state.selected) {
      const listed = state.tasks.find((task) => task.taskId === state.selected);
      acceptCatalogMetadata(listed);
      const loaded = state.detail?.task;
      const sameTask =
        loaded?.taskId === state.selected &&
        listed?.version === loaded.version &&
        listed?.activeRunId === loaded.activeRunId &&
        listed?.status === loaded.status;
      if (!poll || !selection || reconnecting || !sameTask) {
        // The first list and the event snapshot can arrive in either order.
        // A second catalog is a reader, never a write to the open conversation.
        const read = loadDetail(state.selected, { poll: poll || sameTask });
        // A validated catalog plus a local tail can release the startup
        // cover while the authoritative detail continues in the background.
        if (!selection?.firstPaint || !(await Promise.race([read, selection.firstPaint]))) await read;
      }
      connection.connect(state.selected);
    } else renderEmpty();
    updateSendButton();
  }

  async function refreshState({ poll = false, isCurrent = () => true } = {}) {
    const requestSequence = ++listRequestSequence;
    try {
      const data = await readProjectCatalog(requestSequence, isCurrent);
      if (!isCurrent() || requestSequence !== listRequestSequence) return;
      await applyCatalog(data, { poll });
      onCatalogChanged();
    } catch (error) {
      // A request from the backend this page switched away from is not an outage.
      if (error?.stale || error?.code === "stale_client") return;
      if (!isCurrent() || requestSequence !== listRequestSequence) return;
      // An ended session has its own actionable state and reauthorize action.
      if (["session_revoked", "unauthorized", "host_credential_required"].includes(error?.code)) {
        updateSendButton();
        return;
      }
      setOnlineState(false);
      updateSendButton();
      onCatalogChanged();
    }
  }

  /** The backend the visible catalog belongs to; events from any other are dropped. */
  let boundBackendId = null;
  let backendRevision = 0;

  /**
   * Bind the page to one backend identity.
   *
   * Drafts and selections are per backend: the composer swaps its storage
   * namespace, and a switch back restores exactly what that backend had.
   */
  function adoptBackendIdentity(backendId) {
    if (!backendId || backendId === boundBackendId) return;
    clearHistory();
    boundBackendId = backendId;
    backendRevision += 1;
    composerSession.setBackend(backendId);
    onBackendChanged();
    // The backend's own draft namespace may name a different last conversation
    // than the page had before the session bound. A conversation link keeps its
    // choice; otherwise the stored slot is what "the last conversation" means.
    const active = initialConversationTaskId || composerSession.activeTask;
    state.selected = active;
    state.composingNew = !active && composerSession.hasNewDraft;
    if (!initialConversationTaskId) state.selectedProjectId = composerSession.activeProject ?? null;
    // Binding swapped the namespace and cleared the composer. Keep the composer
    // attached to the conversation it shows (the link, or the stored slot), so
    // typing before the first catalog lands in a draft instead of vanishing and a
    // link the catalog later reports gone still holds what was typed into it.
    composerSession.activate(active, { projectId: state.selectedProjectId });
  }

  /** Drop everything that belonged to the backend being left. */
  function resetBackendView({ revoked = false } = {}) {
    // The next backend answers for itself: its connection starts afresh and
    // the questions already waiting there are not news.
    state.online = true;
    onOnline(true);
    catalogQuestionsSeen = false;
    pendingQuestionIds.clear();
    clearHistory(revoked);
    resetBackendFiles();
    connection.close();
    boundBackendId = null;
    backendRevision += 1;
    onBackendChanged();
    state.selected = null;
    state.detail = null;
    state.tasks = [];
    state.projects = [];
    state.projectsLoaded = false;
    state.localMessages = [];
    composerModel.resetBackend();
    state.workspacePath = null;
    state.workspaceRoot = null;
    state.workspaceLabel = null;
    state.selectedProjectId = null;
    state.composingNew = false;
    renderedDetailSignature = undefined;
    projectController.reset();
    composerSession.detach();
    renderConversationList();
    renderEmpty();
    updateSendButton();
  }

  /** The client's catalog snapshot: same payload as `/api/tasks`, plus its cursor. */
  function adoptCatalogSnapshot(snapshot) {
    if (!snapshot || snapshot.backendId !== connectedBackend()) return;
    taskNotifications.snapshot(snapshot);
    if (snapshot.backendId !== boundBackendId) resetBackendView();
    adoptBackendIdentity(snapshot.backendId);
    // The snapshot is a catalog read: accept it exactly like `/api/tasks` before
    // deciding which conversation it names.
    projectController.accept(snapshot);
    // eslint-disable-next-line no-restricted-syntax -- a snapshot whose detail read fails while the backend restarts is re-applied by the 3.5s catalog poll
    void applyCatalog(snapshot).catch(() => undefined);
    onCatalogChanged();
  }

  /** Apply one live catalog event without waiting for a poll. */
  function applyCatalogEvent(record) {
    if (!record || record.backendId !== boundBackendId) return;
    if (record.type === "localProgram.changed") return onLocalProgramChanged();
    taskNotifications.event(record);
    const hadProjects = state.projects.length > 0;
    if (!applyCatalogRecord(state, record)) return;
    if (record.scope === "task") {
      recent.reconcile(state.tasks, record.objectId);
      if (record.type === "task.deleted" || record.payload?.archived) snapshots.forget(record.objectId);
    }
    if (record.type === "project.deleted" && state.selectedProjectId === record.objectId)
      state.selectedProjectId = null;
    if (state.selected && record.scope === "task" && state.selected === record.objectId) {
      if (record.type === "task.deleted") beginNewConversation(state.selectedProjectId);
      else acceptCatalogMetadata(record.payload);
    }
    announcePendingQuestions();
    renderConversationList();
    if (state.selected) {
      if (!selection?.firstPaint) connection.connect(state.selected);
    }
    // Losing the last project, or gaining the first, turns the idle page between
    // the first-use guide and the new-session start.
    else if (hadProjects !== state.projects.length > 0) renderEmpty();
    updateSendButton();
    onCatalogChanged();
  }

  // Whether a polled detail would draw anything new. The history arrays are
  // compared by their length and last entries: serializing a long conversation
  // on every poll cost more than drawing it.
  function detailViewSignature(detail) {
    const {
      historyPage,
      events,
      statistics: allStatistics,
      messages = [],
      runtimeEvents = [],
      contextWindows = [],
      ...rest
    } = detail;
    const { elapsedMs: _elapsed, observedAt: _observed, ...statistics } = allStatistics || {};
    return JSON.stringify({
      ...rest,
      history: historyPage && [historyPage.digest, historyPage.hasMore],
      events: historyPage?.stamp || events,
      statistics,
      messages: [messages.length, messages.slice(-2)],
      contextWindows: contextWindows.map((window) => window.id),
      runtimeEvents: [runtimeEvents.length, runtimeEvents.slice(-3).map(streamRecordKey)]
    });
  }

  function clearHistory(revoked) {
    recent.clear();
    snapshots.reset(revoked);
    selection = undefined;
  }

  function listedTask(taskId) {
    return state.tasks.find((item) => item.taskId === taskId) || { taskId };
  }

  function createSelection(taskId, navigation) {
    // An automatic fallback also leaves the inactive cache. Its next departure
    // must count as a new visit, even when the catalog requested a fresh read.
    const prior = recent.take(listedTask(taskId));
    const cached = navigation ? prior : undefined;
    return { taskId, pages: cached?.pages ?? createConversationPages(), cached, opening: navigation };
  }

  function prepareSelection(nextTaskId) {
    const view = selection;
    // Take the destination first so storing the current page cannot evict it.
    selection = nextTaskId ? createSelection(nextTaskId, true) : undefined;
    if (
      !view ||
      view.expanding ||
      state.localMessages.length ||
      state.online === false ||
      state.submittingTaskId === view.taskId ||
      state.selected !== view.taskId
    )
      return;
    const task = listedTask(view.taskId);
    if (view.cached) recent.put(task, view.cached);
    else if (view.confirmed && view.confirmed === state.detail) {
      recent.put(task, {
        detail: view.confirmed,
        pages: view.pages,
        restore: captureScrollAnchor({ reading: true })
      });
    }
  }

  function showDetail(detail) {
    state.detail = detail;
    composerModel.showTaskChoices(detail.task.taskId, detail.task, detail);
    state.workspacePath = detail.storageRoot || detail.task?.storageRoot || state.workspaceRoot || null;
    state.workspaceLabel = workspaceDisplayName(state.workspacePath);
  }

  // A slow disk read must not replace a reply, edit or stream that arrived first.
  function showCached(view, entry) {
    if (
      !entry ||
      selection !== view ||
      state.selected !== view.taskId ||
      state.detail?.task?.taskId !== view.taskId ||
      !state.detail.loading ||
      state.detail.loadError ||
      state.localMessages.length ||
      state.detail.runtimeEvents?.length ||
      !recent.matches(listedTask(view.taskId), entry)
    )
      return false;
    const detail = entry.detail;
    if (!entry.pages) {
      view.pages.adopt(view.taskId, detail, entry.bytes);
      detail.runtimeEvents = detail.runtimeEvents.slice();
    }
    view.cached = undefined;
    // Only a server-confirmed page may become an in-memory cache entry.
    if (entry.pages) view.confirmed = detail;
    view.revalidating = true;
    connection.remember(view.taskId, detail.runtimeEvents);
    showDetail(detail);
    renderAll();
    const restore = entry.restore ?? captureScrollAnchor({ end: true });
    restore?.();
    return true;
  }

  function restoreTail(view, task) {
    const paint = snapshots
      .read(task)
      .then((entry) => view.firstPaint === paint && showCached(view, entry))
      .catch((error) => {
        console.warn("恢复近期会话失败", error.name);
        return false;
      });
    view.firstPaint = paint;
  }

  function loadDetail(taskId, { navigation = false, poll = false, afterMutation = false } = {}) {
    const opening = selection?.taskId !== taskId;
    const mutation =
      afterMutation ||
      (!navigation && !poll && (state.selected !== taskId || (!opening && !selection.expanding)));
    if (mutation) {
      recent.forget(taskId);
      snapshots.forget(taskId);
    }
    if (state.selected !== taskId) return Promise.resolve();
    if (adoptArtifactTask(taskId)) resetRequirements(taskId);
    composerSession.activate(taskId);
    if (opening) selection = createSelection(taskId, navigation);
    const view = selection;
    if (state.detail?.task?.taskId !== taskId) {
      const task = listedTask(taskId);
      projectController.selectTask(task);
      state.detail = { task, messages: [], loading: true };
      composerModel.showTaskChoices(taskId, task);
      if (!showCached(view, view.cached)) {
        renderAll();
        if (historyCache && !mutation && state.online && boundBackendId) restoreTail(view, task);
      }
    }
    if (mutation) {
      view.firstPaint = undefined;
      view.cached = undefined;
      view.confirmed = undefined;
    }
    const read = detailReads(view, { poll: poll || navigation, afterMutation });
    if (navigation) {
      // Resume from a saved cursor when possible. A cache miss starts SSE as
      // soon as the local lookup finishes, independently of the HTTP read.
      if (!view.firstPaint) connection.connect(taskId);
      else {
        connection.close();
        void Promise.race([read, view.firstPaint]).then(() => {
          if (view === selection && state.selected === taskId) connection.connect(taskId);
        });
      }
    }
    return read;
  }

  async function readDetail(view, { poll, isCurrent }) {
    const { taskId, pages, expanding, opening } = view;
    view.opening = false;
    const current = () => isCurrent() && view === selection && state.selected === taskId;
    if (!current()) return;
    try {
      const task = listedTask(taskId);
      const { response, bytes } = await recent.read(task, pages.headers(taskId, poll || expanding), opening);
      if (!current()) return;
      view.firstPaint = undefined;
      // A catalog change during the check needs another read of the same
      // window. Keep the reader's anchor and the boundary between saved and
      // live events across that retry.
      if (opening && listedTask(taskId).version > (response.task?.version ?? task.version)) {
        void detailReads(view, { poll: true, afterMutation: true });
        return;
      }
      const previousCount = pages.savedCount;
      const paged = !!response.historyPage;
      const unchanged = response.historyPage?.mode === "unchanged";
      const revalidating = view.revalidating;
      view.cached = undefined;
      const detail = pages.adopt(taskId, response, bytes);
      if (paged && !unchanged && state.detail?.task?.taskId !== taskId)
        detail.runtimeEvents = detail.runtimeEvents.slice();
      if (state.detail?.task?.taskId === taskId) {
        if (unchanged) {
          detail.runtimeEvents = state.detail.runtimeEvents ?? detail.runtimeEvents.slice();
        } else if (state.detail.conversationVersion === detail.conversationVersion) {
          const savedCount = detail.runtimeEvents?.length || 0;
          // A new snapshot can lag the live stream. Replay the previously visible
          // records unless the requested window moved forward past its oldest turn.
          const droppedHistory =
            paged &&
            detail.historyPage.hasMore &&
            detail.historyPage.oldestTime > state.detail.historyPage?.oldestTime;
          detail.runtimeEvents = mergeRuntimeEvents(
            detail.runtimeEvents,
            droppedHistory || revalidating
              ? state.detail.runtimeEvents?.slice(previousCount)
              : state.detail.runtimeEvents
          );
          for (const record of detail.runtimeEvents.slice(savedCount)) applyMainParkEvent(detail, record);
        } else {
          connection.close();
          if (paged) detail.runtimeEvents = detail.runtimeEvents.slice();
        }
      }
      if (!unchanged) connection.remember(taskId, detail.runtimeEvents);
      view.revalidating = false;
      view.confirmed = detail;
      showDetail(detail);
      if (!unchanged && !expanding) snapshots.save(pages, detail);
      const savedUsers = (detail.messages || []).filter((message) => message.role === "user").length;
      const localCount = state.localMessages.length;
      state.localMessages = state.localMessages.filter((message) => {
        if (message.taskId !== taskId) return false;
        if (message.interjected && message.id)
          return !detail.messages?.some((saved) => saved.id === message.id);
        // Counts can advance for an unrelated turn, including another pending send.
        if (message.localUploads?.length)
          return !detail.messages?.some((saved) => {
            const files = messageUploads(saved);
            return (
              files.length === message.localUploads.length &&
              files.every((file, i) => file.uploadId === message.localUploads[i].uploadId)
            );
          });
        return message.savedUserTail !== undefined
          ? latestSavedUser(detail.messages) === message.savedUserTail
          : savedUsers <= message.savedUsers;
      });
      if (
        !poll ||
        (opening && !revalidating) ||
        state.localMessages.length !== localCount ||
        detailViewSignature(detail) !== renderedDetailSignature
      ) {
        const position = expanding || revalidating ? captureScrollAnchor({ reading: !expanding }) : undefined;
        renderAll(expanding ? { historyPrepend: true } : undefined);
        position?.();
      }
    } catch (error) {
      if (current()) {
        view.firstPaint = undefined;
        if ([401, 403, 404, 410].includes(error?.status)) {
          recent.forget(taskId);
          snapshots.forget(taskId);
          view.cached = undefined;
          view.confirmed = undefined;
          view.revalidating = false;
          pages.reset();
          state.detail = { task: listedTask(taskId), messages: [], loading: true };
        }
        const message = ui`会话加载失败：${error.message}`;
        if (state.detail?.loading) {
          state.detail.loadError = message;
          renderAll();
        } else showToast(message);
      }
    }
  }

  return {
    refresh,
    prefetch(taskId) {
      if (!boundBackendId || !state.online || state.selected === taskId) return;
      recent.prefetch(listedTask(taskId), { "x-formicand-history": String(PAGE_SIZE) });
    },
    clearRecent: recent.clear,
    prepareSelection,
    async loadEarlier() {
      const view = selection;
      if (!view || view.taskId !== state.selected || !state.detail?.historyPage?.hasMore || view.expanding)
        return;
      if (!view.pages.expand()) return;
      view.expanding = true;
      try {
        await loadDetail(view.taskId);
      } finally {
        view.expanding = false;
      }
    },
    loadDetail,
    /** The next backend to bind opens on this conversation instead of the last one used there. */
    openOn(taskId) {
      initialConversationTaskId = taskId;
    },
    adoptBackendIdentity,
    resetBackendView,
    adoptCatalogSnapshot,
    applyCatalogEvent,
    streamConnected() {
      const reconnecting = state.online === false;
      setOnlineState(true);
      if (reconnecting && state.selected) void loadDetail(state.selected, { poll: true });
    },
    get backendId() {
      return boundBackendId;
    },
    get revision() {
      return backendRevision;
    },
    markRendered(detail) {
      renderedDetailSignature = detail && detailViewSignature(detail);
    }
  };
}
