import { prototypeReference } from "./reference.js";

// Keep the review self-contained in a single user turn. Reopening a saved
// conversation needs neither a transient DOM id nor a second copy of the document.
export const reviewIntro = {
  "zh-CN": "请根据以下原型评论一起修改原稿。坐标相对各自画板左上角。",
  en: "Apply these comments to the same design. Coordinates are relative to each board's top left."
};

export function validComments(notes) {
  const label = (value) => typeof value === "string" && value.length > 0 && value.length <= 100;
  const id = (value) => typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value);
  return (
    Array.isArray(notes) &&
    notes.length > 0 &&
    notes.length <= 100 &&
    notes.every(
      (n) =>
        id(n?.boardId) &&
        label(n.board) &&
        (!n.layerId || id(n.layerId)) &&
        label(n.target) &&
        typeof n.text === "string" &&
        n.text.trim().length > 0 &&
        n.text.length <= 4000 &&
        [n.bounds?.x, n.bounds?.y, n.bounds?.width, n.bounds?.height].every(Number.isFinite) &&
        n.bounds.width > 0 &&
        n.bounds.height > 0
    )
  );
}

export function readReview(text) {
  if (
    typeof text !== "string" ||
    !(text.startsWith(reviewIntro["zh-CN"] + "\n") || text.startsWith(reviewIntro.en + "\n"))
  )
    return;
  let data;
  try {
    data = JSON.parse(text.slice(text.indexOf("\n") + 1));
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  const ref = prototypeReference(data?.artifactPath);
  if (!ref || ref.id !== data.docId || !validComments(data.comments)) return;
  return {
    ref: { ...ref, title: typeof data.title === "string" ? data.title.slice(0, 64) : "Design" },
    comments: data.comments
  };
}

/** @typedef {{ id: string, boards: ReadonlySet<string>, targets?: Array<{boardId:string,layerId?:string,bounds:{x:number,y:number,width:number,height:number}}> }} ReviewScope */

/**
 * A review belongs to one request, including its follow-up tool calls.
 * A chat message clears it (null). Tool results and callbacks don't (undefined).
 * @returns {ReviewScope | null | undefined}
 */
export function reviewForMessage(message) {
  let content;
  if (message?.role === "user") content = message.content;
  else if (message?.role === "custom" && message.customType === "formicand-user-message")
    content = message.details?.message;
  else return;
  const text = Array.isArray(content)
    ? content.map((part) => (part?.type === "text" ? part.text : "")).join("")
    : content;
  const review = readReview(text);
  if (!review) return null;
  return {
    id: review.ref.id,
    boards: new Set(review.comments.map((note) => note.boardId)),
    targets: review.comments.map(({ boardId, layerId, bounds }) => ({ boardId, layerId, bounds }))
  };
}
