import { language, ui } from "../ui/language.js";

export const writeKey = (w) => w.id + "/" + w.runId;
export const questionKey = (w, q) => writeKey(w) + "/" + q.id;
const words = (answers) =>
  answers.map((value) => (Array.isArray(value) ? value.join(language === "en" ? ", " : "、") : value));
export const replyParts = (draft) =>
  words(draft.answers).map((value, i) => (draft.skipped.has(i) ? null : value.trim()));

const operation = (id) => (typeof id === "string" && /^[a-f0-9-]{36}$/.test(id) ? id : undefined);
const validAnswer = (answer) =>
  typeof answer === "string" || (Array.isArray(answer) && answer.every((item) => typeof item === "string"));

/** Use the desktop's existing Queen draft envelope. Each work owns its editor and
 * question drafts. A change of run or question can never re-address a draft. */
export function createWorkDrafts(storage, showToast) {
  const drafts = new Map(),
    questions = new Map(),
    stale = new Map(),
    restored = new Set();
  let prefix;
  function bind(owner) {
    prefix = owner && "formicand.queen.v1:" + owner + ":work:";
    restored.clear();
    questions.clear();
    drafts.clear();
    stale.clear();
  }
  function keep(id, text, message = false) {
    if (!text) return;
    const previous = stale.get(id);
    stale.set(id, {
      text: previous ? previous.text + "\n" + text : text,
      message: message || previous?.message
    });
  }
  function keepReply(id, draft) {
    keep(id, words(draft.answers).filter(Boolean).join(" · "));
  }
  function save(w) {
    if (!prefix || !restored.has(w.id)) return;
    const message = drafts.get(writeKey(w));
    const replies = [];
    for (const q of w.questions) {
      const draft = questions.get(questionKey(w, q));
      if (
        !draft ||
        q.ownerOnly ||
        (!draft.skipped.size && !draft.other.size && !words(draft.answers).some(Boolean))
      )
        continue;
      replies.push({
        id: q.id,
        answers: draft.answers,
        other: [...draft.other],
        skipped: [...draft.skipped],
        operationId: draft.operationId
      });
    }
    try {
      const key = prefix + w.id;
      if (message?.text || replies.length)
        storage?.setItem(
          key,
          JSON.stringify({
            text: message?.text ?? "",
            files: [],
            runId: w.runId,
            operationId: message?.operationId,
            replies
          })
        );
      else storage?.removeItem(key);
      window.formicandDesktop?.saveComposerDrafts?.();
    } catch (error) {
      showToast(ui("Queen 草稿暂时无法保存，请保留当前窗口") + " · " + error.message);
    }
  }
  function restore(w) {
    if (!prefix || restored.has(w.id)) return;
    restored.add(w.id);
    try {
      const raw = storage?.getItem(prefix + w.id);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (typeof saved?.text !== "string" || !Array.isArray(saved.replies))
        throw new Error(ui("Queen 草稿格式不正确"));
      const same = saved.runId === w.runId;
      if (saved.text) {
        if (same) drafts.set(writeKey(w), { text: saved.text, operationId: operation(saved.operationId) });
        else keep(w.id, saved.text, true);
      }
      for (const reply of saved.replies) {
        if (!Array.isArray(reply?.answers) || !reply.answers.every(validAnswer)) continue;
        const q = same && w.questions.find((question) => question.id === reply.id);
        if (!q || q.parts.length !== reply.answers.length) {
          keepReply(w.id, reply);
          continue;
        }
        if (q.ownerOnly) continue;
        const other = new Set(),
          skipped = new Set();
        for (const [i, part] of q.parts.entries()) {
          if (Array.isArray(reply.other) && reply.other.includes(i)) other.add(i);
          if (
            w.kind === "maestro" &&
            !part.required &&
            Array.isArray(reply.skipped) &&
            reply.skipped.includes(i)
          )
            skipped.add(i);
        }
        questions.set(questionKey(w, q), {
          answers: reply.answers,
          other,
          skipped,
          operationId: operation(reply.operationId)
        });
      }
      if (stale.has(w.id)) save(w);
    } catch (error) {
      showToast(error.message);
    }
  }
  return { drafts, questions, stale, bind, save, restore, keep, keepReply };
}
