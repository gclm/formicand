import { ui } from "../ui/language.js";
import { createAttachmentPicker } from "./attachment-picker.js";
import { createDraftCards } from "./attachment-drafts.js";
import { createFileUpload, MAX_FILES } from "./file-upload.js";
import { agentOffers, MAX_UPLOAD_BYTES } from "./personal-agent-client.js";
import { createQueenPathPicker } from "./queen-path-picker.js";
import { createQueenPreview } from "./queen-preview.js";

/** Only completed uploads and opaque handles belong to a device's saved draft. */
export function createQueenAttachments({
  form,
  input,
  pane,
  /** Beside the conversation, where files she made are opened from too. */
  side,
  workById,
  continueWork,
  previews,
  client,
  strip,
  attach,
  picker,
  onChange,
  showToast
}) {
  let agent, features, key;
  let files = [];
  let pending = [];
  let waiting = [];
  const enabled = () => Boolean(key && agentOffers(features, "files"));
  const canRead = () => enabled() && agentOffers(features, "attachment-reader");
  const canReference = () =>
    Boolean(
      agent?.localReferences && client.reference && enabled() && agentOffers(features, "local-references")
    );
  const canDownload = () => enabled() && agentOffers(features, "archive-download");
  const preview = createQueenPreview({
    panes: [pane, side],
    draft: () => files,
    client,
    workById,
    continueWork,
    previews,
    canRead,
    canDownload,
    canDownloadFile: () => enabled() && agentOffers(features, "attachment-download"),
    showToast
  });
  const cards = createDraftCards({
    strip,
    input,
    queen: true,
    hydrate: preview.hydrate,
    remove: (index) => setFiles(files.filter((_, i) => i !== index)),
    retry: (item) => queues.get(key)?.queue.retry(item),
    cancel: (item) => queues.get(key)?.queue.cancel(item)
  });
  function paint() {
    preview.syncDraft();
    cards.paint(files, pending, waiting);
    onChange();
  }
  function writeDraft(target, draft) {
    if (!target) return;
    try {
      if (draft.text || draft.files.length) localStorage.setItem(target, JSON.stringify(draft));
      else localStorage.removeItem(target);
      window.formicandDesktop?.saveComposerDrafts?.();
    } catch (error) {
      showToast(ui("Queen 草稿暂时无法保存，请保留当前窗口") + " · " + error.message);
    }
  }
  const visibleDraft = () => ({ text: input.value, files });
  const save = () => writeDraft(key, visibleDraft());
  input.addEventListener("input", save);

  function savedDraft(target) {
    const raw = target && localStorage.getItem(target);
    if (!raw) return { text: "", files: [] };
    const draft = JSON.parse(raw);
    if (
      typeof draft?.text !== "string" ||
      !Array.isArray(draft.files) ||
      draft.files.some((file) => typeof file?.path !== "string" || typeof file.name !== "string")
    )
      throw new Error(ui("Queen 草稿格式不正确"));
    return draft;
  }
  function restore() {
    try {
      const draft = savedDraft(key);
      input.value = draft.text;
      files = draft.files;
    } catch (error) {
      input.value = "";
      files = [];
      showToast(error.message);
    }
  }
  function editDraft(target, change) {
    try {
      const next = change(target === key ? visibleDraft() : savedDraft(target));
      writeDraft(target, next);
      if (target === key) {
        if (input.value !== next.text) input.value = next.text;
        files = next.files;
        paint();
      }
    } catch (error) {
      showToast(error.message);
    }
  }
  function setFiles(next) {
    files = next;
    save();
    paint();
  }
  // Leaving the view keeps uploads running against their original destination.
  const queues = new Map();
  function queueFor(target) {
    if (queues.has(target)) return queues.get(target).queue;
    const bound = client.forUploads();
    const local = canReference();
    const upload = { items: [] };
    upload.queue = createFileUpload({
      maxBytes: MAX_UPLOAD_BYTES,
      maxTotal: Infinity,
      getDraftIdentity: () => target,
      getFiles: () => (target === key ? files : savedDraft(target).files),
      setFiles: (next) => editDraft(target, (draft) => ({ ...draft, files: next })),
      onItems: (items) => {
        upload.items = items;
        if (!items.length && queues.get(target) === upload) queues.delete(target);
        if (key === target) {
          pending = items;
          paint();
        }
      },
      onError: (message) => {
        if (key === target) showToast(message);
      },
      upload: (file, { signal, onProgress }) => {
        if (file.localPath) {
          if (!local) throw new Error(ui("当前 Queen 无法引用本机文件"));
          return bound.reference(file.localPath);
        }
        return bound.upload(file, {
          signal,
          onProgress: (sent) => onProgress(Math.floor((sent * 100) / Math.max(1, file.size)))
        });
      }
    });
    queues.set(target, upload);
    return upload.queue;
  }
  async function add(list, options) {
    if (!enabled()) return;
    const target = key;
    try {
      await queueFor(target).add(list, options ?? { reserved: waiting.length });
    } catch (error) {
      if (target === key) showToast(error.message);
    }
  }
  const choice = createAttachmentPicker({
    area: pane,
    composer: form,
    strip,
    button: attach,
    input: picker,
    enabled,
    canReference,
    count: () => files.length + pending.length + waiting.length,
    host: () => agent?.host || "Queen",
    add,
    changed: (items) => {
      waiting = items;
      paint();
    },
    showToast
  });
  const paths = createQueenPathPicker({
    form,
    input,
    client,
    enabled: canRead,
    add: (file) => {
      if (files.some((entry) => entry.path === file.path)) return true;
      if (files.length + pending.length + waiting.length >= MAX_FILES) {
        showToast(ui("每条消息最多添加10个文件"));
        return false;
      }
      setFiles([...files, file]);
      return true;
    }
  });
  input.addEventListener("paste", (event) => {
    const pasted = [...(event.clipboardData?.files ?? [])];
    if (!enabled() || !pasted.length) return;
    event.preventDefault();
    void add(pasted);
  });
  function close() {
    choice.close();
    cards.close();
    paths.close();
    preview.close();
  }
  return {
    select(next, conversation) {
      if (next?.fingerprint !== agent?.fingerprint) {
        for (const upload of queues.values()) upload.queue.cancel();
        queues.clear();
      }
      agent = next;
      const suffix = conversation && conversation !== "main" ? ":" + conversation : "";
      const nextKey = agent?.fingerprint ? "formicand.queen.v1:" + agent.fingerprint + suffix : undefined;
      if (nextKey === key) return;
      close();
      pending = queues.get(nextKey)?.items ?? [];
      choice.reset();
      preview.reset();
      key = nextKey;
      features = null;
      restore();
      paint();
    },
    setAgent(status) {
      features = status;
      attach.hidden = !enabled();
      if (!canReference()) choice.close();
      paint();
    },
    hydrate: preview.hydrate,
    uploading: () => Boolean(pending.length || waiting.length || (files.length && !enabled())),
    hasFiles: () => Boolean(files.length || pending.length || waiting.length),
    files: () => files,
    /** A delayed receipt belongs to the original draft even if another one is on screen. */
    receipt(text, sent) {
      const target = key;
      return () =>
        editDraft(target, (draft) => ({
          text: draft.text === text ? "" : draft.text,
          files: draft.files.filter((file) => !sent.some((item) => item.path === file.path))
        }));
    },
    close
  };
}
