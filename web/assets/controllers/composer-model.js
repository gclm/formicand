import { ui } from "../ui/language.js";
import { createModelPopover } from "./model-popover.js";
import { apiSources, findModel, PROGRAMS, sourceLogo } from "./model-sources.js";
import { rememberedTaskMap } from "../remembered-choices.js";
import { DEFAULT_LEVELS, LEVEL_LABELS, nearestLevel } from "./model-picker.js";

export function createComposerModel({
  $,
  api,
  storage,
  recent,
  programs,
  selectedTask,
  composerProjectDirectory,
  onReadinessChange = () => {},
  updateSendButton
}) {
  const modelState = {
    defaultModel: null,
    model: null,
    // The model picked for each conversation, remembered across restarts like
    // its level and provider; a conversation without one shows the default.
    modelByTask: rememberedTaskMap(() => storage, "formicand.model.model-by-task"),
    /** The model's exact provider profile, including picks on Main's own provider. */
    profileId: null,
    /** The last accepted choice, available even in a new browser or after a port change. */
    accepted: null,
    // Remembered per conversation across restarts (`remembered-choices.js`).
    profileByTask: rememberedTaskMap(() => storage, "formicand.model.profile-by-task"),
    /** Usable providers and their models, from /api/models. */
    sources: [],
    loading: false,
    failed: false,
    mainProviderId: "",
    /**
     * The level the user picked for the current conversation, or null to let the
     * Main connection's saved level govern. The two are separate on purpose: an
     * inherited level must never be sent as if it were a choice.
     */
    thinkingLevel: null,
    thinkingLevelByTask: rememberedTaskMap(() => storage, "formicand.model.level-by-task"),
    /** Per model: the reasoning levels it accepts and where they came from (#27). */
    modelLevels: {},
    /** The Main connection's saved level, reported by the server for the label. */
    mainThinkingLevel: null,
    /**
     * The project directory the model list was read for ("" for none): a project
     * may give Main its own model, so the composer reads it again on a switch.
     */
    modelScope: undefined,
    /** The project the latest model read asks for, so a render does not ask twice. */
    modelReadScope: undefined,
    /** Main's model per project as last read, to tell a real change from a switch. */
    mainByScope: new Map(),
    /** A running turn keeps its original default until the completed task detail arrives. */
    deferredDefaults: new Map(),
    /** Whether there is a usable connection: undefined until this backend is asked, null when asking failed. */
    modelConfigured: undefined
  };
  /** What the button says before any backend named its model. */
  const unreadLabel = $(".model-name")?.textContent;

  // The last model a person picked stays as the default for the next new
  // conversation, so switching once is enough instead of re-picking each time.
  const PREFERRED_MODEL_KEY = "formicand.model.preferred";
  function readPreferredModel() {
    try {
      return (storage && storage.getItem(PREFERRED_MODEL_KEY)) || "";
      // eslint-disable-next-line no-restricted-syntax -- getItem throws when the browser blocks storage, and the composer must still start with no preferred model
    } catch {
      return "";
    }
  }
  function writePreferredModel(model) {
    try {
      if (!storage) return;
      if (model) storage.setItem(PREFERRED_MODEL_KEY, model);
      else storage.removeItem(PREFERRED_MODEL_KEY);
      // eslint-disable-next-line no-restricted-syntax -- best-effort preference write: blocked or full storage only loses the remembered model
    } catch {
      /* storage may be disabled */
    }
  }
  const PREFERRED_PROFILE_KEY = "formicand.model.preferred-profile";
  function readPreferredProfile() {
    try {
      return (storage && storage.getItem(PREFERRED_PROFILE_KEY)) || "";
      // eslint-disable-next-line no-restricted-syntax -- getItem throws when the browser blocks storage; the composer then follows the Main connection
    } catch {
      return "";
    }
  }
  function writePreferredProfile(profileId) {
    try {
      if (!storage) return;
      if (profileId) storage.setItem(PREFERRED_PROFILE_KEY, profileId);
      else storage.removeItem(PREFERRED_PROFILE_KEY);
      // eslint-disable-next-line no-restricted-syntax -- best-effort preference write: blocked or full storage only loses the remembered provider
    } catch {
      /* storage may be disabled */
    }
  }
  function setModelLabel(value) {
    const label = String(value || "").trim();
    if (!label) return;
    const name = $(".model-name");
    if (name) name.textContent = currentEntry()?.name || programs?.displayName(localProfile()) || label;
    else $(".model-select").textContent = label;
    paintModelProvider();
    paintModelButton();
  }
  /** The composer's model button carries the mark of the provider the models come from. */
  let renderedProviderLogo;
  function paintModelProvider() {
    const slot = $("#model-select .model-logo");
    const program = localProfile()?.slice(6).split("#")[0];
    const shown =
      currentEntry()?.source ||
      (program && Object.hasOwn(PROGRAMS, program) ? { program } : modelState.modelProvider);
    if (!slot) return;
    const markup = sourceLogo(shown ?? {}, 16, modelState.model || modelState.defaultModel);
    if (markup === renderedProviderLogo) return;
    slot.innerHTML = markup;
    renderedProviderLogo = markup;
  }
  /** One button names the model and the reasoning level this Run will send. */
  function paintModelButton() {
    const button = $("#model-select");
    if (!button) return;
    const model = $(".model-name")?.textContent || "";
    const level = $(".reasoning-name")?.textContent || "";
    button.title = ui`切换模型与推理强度 · ${model} · 推理 ${level}`;
    button.setAttribute("aria-label", ui`模型：${model}，推理强度：${level}`);
  }

  const catalog = () => [...(programs?.current() ?? []), ...modelState.sources];
  function localProfile() {
    const profile =
      modelState.profileId ??
      (modelState.model === modelState.defaultModel ? modelState.connectionProfileId : undefined);
    return profile?.startsWith("local:") ? profile : undefined;
  }
  let stopWatching;
  function watchPrograms() {
    if (!programs) return;
    if (picker.isOpen || localProfile()) {
      stopWatching ??= programs.watch(() => {
        setModelLabel(modelState.model);
        setThinkingLabel(modelState.thinkingLevel);
        picker.render();
      });
    } else {
      stopWatching?.();
      stopWatching = undefined;
    }
  }
  function currentSelection() {
    return {
      model: modelState.model || modelState.defaultModel,
      profileId: modelState.profileId ?? localProfile(),
      providerId: modelState.mainProviderId,
      thinkingLevel: modelState.thinkingLevel,
      fallback: fallbackThinkingLevel()
    };
  }

  function currentEntry() {
    return findModel(localProfile() ? catalog() : modelState.sources, {
      profileId: modelState.profileId ?? localProfile(),
      providerId: modelState.mainProviderId,
      model: modelState.model || modelState.defaultModel
    });
  }
  function modelLevelsFor() {
    return currentEntry()?.levels ?? modelState.modelLevels[modelState.model]?.levels ?? DEFAULT_LEVELS;
  }
  /** The level the connection this run uses applies when nothing is picked. */
  function baseThinkingLevel() {
    if (localProfile())
      return (
        (localProfile() === modelState.connectionProfileId ? modelState.mainThinkingLevel : null) ??
        currentEntry()?.defaultEffort ??
        null
      );
    if (modelState.profileId === modelState.connectionProfileId) return modelState.mainThinkingLevel;
    if (!modelState.profileId) return modelState.mainThinkingLevel;
    return currentEntry()?.defaultEffort || modelState.mainThinkingLevel || null;
  }
  /**
   * The level used when nothing is picked: the Main connection's saved level,
   * or the nearest one this model accepts when it does not take that one.
   */
  function fallbackThinkingLevel() {
    return nearestLevel(baseThinkingLevel(), modelLevelsFor());
  }
  /** A reset must explicitly replace the level the server remembers. */
  function sentThinkingLevel() {
    if (modelState.thinkingLevel) return modelState.thinkingLevel;
    const fallback = fallbackThinkingLevel();
    const reset = modelState.thinkingLevelByTask.get(selectedTask()) === "";
    return fallback && (reset || fallback !== baseThinkingLevel()) ? fallback : undefined;
  }
  function setThinkingLabel(value) {
    // An unpicked level is not a choice: the label names what this Run will
    // actually send, which is the Main connection's saved level.
    const effective = value || fallbackThinkingLevel();
    const label = effective ? LEVEL_LABELS[effective] || effective : ui("自动");
    const name = $(".reasoning-name");
    if (name) name.textContent = label;
    // No reasoning reads as just the model's name, not "model · Off".
    $(".reasoning-label")?.classList.toggle("is-off", !effective || effective === "off");
    paintModelButton();
  }

  // A new conversation inherits the last picked model when it is still offered
  // by the current connection; otherwise it falls back to the configured default.
  function preferredEntry() {
    const profileId = readPreferredProfile();
    const model = readPreferredModel();
    const entry = findModel(catalog(), { profileId, model, providerId: modelState.mainProviderId });
    if (!entry && profileId?.startsWith("local:") && profileId.endsWith("#" + model))
      return { id: model, profileId };
    return entry?.id === model ? entry : undefined;
  }

  function restoreChoices(taskId, fallbackModel) {
    const accepted = modelState.accepted?.taskId === taskId ? modelState.accepted : null;
    const profile = modelState.profileByTask.get(taskId);
    const model = modelState.modelByTask.get(taskId) || accepted?.model || fallbackModel;
    const matching =
      accepted && accepted.model === model && (!profile || profile === accepted.profileId) ? accepted : null;
    modelState.model = model;
    modelState.profileId = profile ?? matching?.profileId ?? null;
    const level = modelState.thinkingLevelByTask.get(taskId) ?? matching?.thinkingLevel;
    modelState.thinkingLevel = level || null;
  }

  function followChangedDefault(taskId, model) {
    if (!model) return false;
    const previous = modelState.deferredDefaults.get(taskId) ?? modelState.defaultModel;
    modelState.deferredDefaults.delete(taskId);
    if (
      model === previous ||
      modelState.modelByTask.get(taskId) !== previous ||
      modelState.profileByTask.has(taskId) ||
      modelState.thinkingLevelByTask.has(taskId)
    )
      return false;
    if (modelState.accepted?.taskId === taskId && modelState.accepted.status !== "completed") {
      modelState.deferredDefaults.set(taskId, previous);
      return false;
    }
    modelState.modelByTask.set(taskId, model);
    return true;
  }

  function syncModelConnection(model, profileId, mainEffort, scope = modelState.modelScope ?? "") {
    // Only the model list reports the Main connection's level; a catalog refresh
    // omits it and must not erase what the composer is showing.
    if (mainEffort !== undefined) modelState.mainThinkingLevel = mainEffort;
    // A change to Main's default can move the current, unpicked draft. Never
    // erase another conversation's choices or a model picked on this provider.
    const main = `${profileId}\n${model}`;
    const before = modelState.mainByScope.get(scope);
    modelState.mainByScope.set(scope, main);
    if (modelState.connectionProfileId !== profileId || modelState.defaultModel !== model) {
      const taskId = selectedTask();
      modelState.connectionProfileId = profileId;
      if (taskId) {
        if (before && before !== main) followChangedDefault(taskId, model);
        restoreChoices(taskId, model);
      } else if (!modelState.profileId) {
        modelState.model = model;
      }
    }
    modelState.defaultModel = model;
    modelState.model ||= model;
    watchPrograms();
    setModelLabel(modelState.model);
    setThinkingLabel(modelState.thinkingLevel);
  }

  let modelReadSequence = 0;
  async function loadModels() {
    const scope = composerProjectDirectory();
    const sequence = ++modelReadSequence;
    modelState.modelReadScope = scope;
    const before = modelState.modelConfigured;
    modelState.loading = true;
    modelState.failed = false;
    if (!modelState.sources.length) picker.render();
    try {
      const data = await api(
        scope ? `/api/models?projectDirectory=${encodeURIComponent(scope)}` : "/api/models"
      );
      // A later read, for another project, has the say.
      if (sequence !== modelReadSequence) return;
      modelState.modelScope = scope;
      modelState.modelConfigured = data.configured;
      updateSendButton();
      const models = Array.isArray(data.models)
        ? data.models.filter((model) => typeof model === "string" && model.trim())
        : [];
      modelState.modelLevels = data.levels && typeof data.levels === "object" ? data.levels : {};
      const defaultModel =
        typeof data.current === "string" && data.current.trim()
          ? data.current.trim()
          : models[0] || "glm-5.3";
      // Providers first: restoring a remembered provider looks its model up.
      modelState.sources = apiSources({ ...data, models: data.configured === false ? [] : models });
      modelState.mainProviderId = typeof data.mainProviderId === "string" ? data.mainProviderId : "";
      modelState.modelProvider = data.provider ?? null;
      syncModelConnection(defaultModel, data.connectionProfileId, data.reasoningEffort ?? null, scope);
    } catch (error) {
      // /api/models is unavailable while the backend restarts or is offline; the picker keeps a usable model instead of an empty list.
      if (sequence !== modelReadSequence) return;
      // A computer not reached yet has said nothing of its models; they are read once it is.
      if (error.code === "backend_connecting") return;
      modelState.failed = true;
      if (before === undefined) modelState.modelConfigured = null;
      modelState.defaultModel ||= modelState.model || "glm-5.3";
      modelState.model ||= modelState.defaultModel;
      setModelLabel(modelState.model);
    } finally {
      if (sequence === modelReadSequence) {
        modelState.loading = false;
        picker.render();
      }
    }
    // The project stream may already have drawn the start page before this response.
    if (before !== modelState.modelConfigured) onReadinessChange();
  }

  const button = $("#model-select");
  const picker = createModelPopover({
    id: "model-menu",
    recent,
    programs,
    onClose: watchPrograms,
    view: () => ({
      sources: catalog(),
      selection: currentSelection(),
      defaultModel: findModel(catalog(), {
        profileId: modelState.connectionProfileId?.startsWith("local:")
          ? modelState.connectionProfileId
          : undefined,
        providerId: modelState.mainProviderId,
        model: modelState.defaultModel
      }),
      loading: modelState.loading,
      retry: modelState.failed ? loadModels : undefined
    }),
    choose({ entry, thinkingLevel, levelOnly }) {
      const taskId = selectedTask();
      modelState.deferredDefaults.delete(taskId);
      if (!levelOnly) {
        modelState.model = entry.id;
        modelState.profileId = entry.profileId ?? null;
        if (taskId) {
          modelState.modelByTask.set(taskId, entry.id);
          modelState.profileByTask.set(taskId, modelState.profileId);
        }
        writePreferredModel(entry.id);
        writePreferredProfile(modelState.profileId);
        setModelLabel(entry.id);
      }
      // An explicit reset must replace the level remembered by the previous turn.
      if (taskId && (thinkingLevel || levelOnly || modelState.thinkingLevel))
        modelState.thinkingLevelByTask.set(taskId, thinkingLevel ?? (levelOnly ? "" : null));
      modelState.thinkingLevel = thinkingLevel;
      setThinkingLabel(thinkingLevel);
      watchPrograms();
      updateSendButton();
      if (modelState.modelConfigured === false) onReadinessChange();
    }
  });
  function composerBounds() {
    // A new session translates the wrapper into place. Anchor to its landing
    // position even when the user opens the picker during the glide.
    const box = button.closest(".composer").getBoundingClientRect();
    const transform = getComputedStyle(button.closest(".composer-wrap")).transform;
    if (transform !== "none") box.y -= new DOMMatrixReadOnly(transform).m42;
    return box;
  }
  function toggleModelMenu() {
    picker.toggle(button, { verticalBounds: composerBounds, preferAbove: true, align: "end" });
    watchPrograms();
    if (picker.isOpen && !modelState.loading) void loadModels();
  }
  button.addEventListener("click", toggleModelMenu);
  button.addEventListener("keydown", (event) => {
    if (!event.isComposing && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      toggleModelMenu();
    }
  });

  function acceptCatalog(data) {
    // The backend answers again, so it can be asked what it did not say before.
    if (modelState.modelConfigured === null) void loadModels();
    // The host's Main arrives before provider discovery; a project owns its model list.
    if (!data.model || modelState.modelScope) return;
    if (data.connectionProfileId) syncModelConnection(data.model, data.connectionProfileId);
    else {
      modelState.defaultModel = data.model;
      if (!modelState.model) modelState.model = data.model;
      const taskId = selectedTask();
      if (!taskId || !modelState.modelByTask.has(taskId)) setModelLabel(modelState.model);
    }
  }
  function showTaskChoices(taskId, task, detail) {
    modelState.accepted = task?.mainSelection
      ? { taskId, model: task.model, status: task.status, ...task.mainSelection }
      : null;
    // Role settings can change outside this tab. A completed, unpicked
    // conversation follows the new default on its next user message.
    if (task?.status === "completed" && followChangedDefault(taskId, detail?.runtime?.defaultModel))
      void loadModels();
    const taskModel = modelState.connectionProfileId ? modelState.defaultModel : task?.model;
    restoreChoices(
      taskId,
      detail?.runtime?.model || taskModel || modelState.defaultModel || modelState.model
    );
    watchPrograms();
    setModelLabel(modelState.model);
    setThinkingLabel(modelState.thinkingLevel);
  }
  function beginNew() {
    modelState.accepted = null;
    const preferred = preferredEntry();
    modelState.model = preferred?.id || modelState.defaultModel;
    modelState.profileId = preferred?.profileId ?? null;
    watchPrograms();
    setModelLabel(modelState.model);
    modelState.thinkingLevel = null;
    setThinkingLabel(modelState.thinkingLevel);
  }
  function rememberTaskChoices(taskId) {
    if (modelState.model) modelState.modelByTask.set(taskId, modelState.model);
    modelState.profileByTask.set(taskId, modelState.profileId);
    modelState.thinkingLevelByTask.set(taskId, modelState.thinkingLevel);
  }
  function acceptRun(taskId, runModel) {
    if (!runModel) return;
    modelState.modelByTask.set(taskId, runModel);
    if (selectedTask() === taskId) {
      modelState.model = runModel;
      setModelLabel(runModel);
      const level = modelState.thinkingLevel ?? fallbackThinkingLevel();
      recent.remember(currentEntry(), level === "off" ? null : level);
    }
  }
  function syncProject() {
    // Another project may give Main another model.
    if (modelState.modelScope !== undefined && composerProjectDirectory() !== modelState.modelReadScope)
      void loadModels();
  }
  function connectionChanged() {
    if (!modelState.profileId) modelState.model = null;
    return loadModels();
  }
  function resetBackend() {
    // An answer still on its way is about the backend being left.
    modelReadSequence += 1;
    // Conversation ids remain distinct when a backend is switched or recovered.
    modelState.mainThinkingLevel = null;
    modelState.accepted = null;
    modelState.profileId = null;
    modelState.model = null;
    modelState.defaultModel = null;
    modelState.modelConfigured = undefined;
    modelState.connectionProfileId = undefined;
    modelState.modelScope = undefined;
    modelState.modelReadScope = undefined;
    modelState.mainByScope.clear();
    modelState.deferredDefaults.clear();
    picker.close(false);
    watchPrograms();
    modelState.loading = false;
    modelState.failed = false;
    modelState.sources = [];
    modelState.modelProvider = null;
    modelState.mainProviderId = "";
    modelState.modelLevels = {};
    modelState.thinkingLevel = null;
    setModelLabel(unreadLabel);
    setThinkingLabel(null);
  }
  return {
    refresh: loadModels,
    connectionChanged,
    resetBackend,
    acceptCatalog,
    showTaskChoices,
    beginNew,
    rememberTaskChoices,
    acceptRun,
    syncProject,
    setLabel: setModelLabel,
    sentThinkingLevel,
    get configured() {
      return modelState.profileId && (localProfile() || currentEntry()) ? true : modelState.modelConfigured;
    },
    get model() {
      return modelState.model;
    },
    get defaultModel() {
      return modelState.defaultModel;
    },
    get profileId() {
      return modelState.profileId ?? localProfile();
    }
  };
}
