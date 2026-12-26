import { icon } from "./icons.js";
import { ui } from "./language.js";
import { escapeHtml as esc } from "./html.js";
import { fileSymbol } from "./attachment-cards.js";
import { formatArtifactSize } from "../artifacts.js";
import { replyTime } from "./time-format.js";
import { jobMark, jobStage, jobStatus } from "./queen-jobs.js";
import { avatarMarkup, presetSources } from "../controllers/personal-agent-avatar.js";

export const workTime = (at) => replyTime(Date.parse(at)).short;
export const workVersion = (number) => ui("第 {n} 版").replace("{n}", String(number));
export const workSource = (w) => (w.kind === "queen" ? "Queen" : w.computerName);
export const queenMark = () => `<span class="qw-avatar">${avatarMarkup(presetSources("queen"))}</span>`;

export function workFiles(id, version, files = []) {
  return files
    .map(
      (file) =>
        `<button type="button" class="qw-file" title="${esc(file.name)}" data-view-key="file:${esc(file.id)}" data-queen-preview="${esc(file.id)}" data-work-file="${esc(id)}" data-work-version="${version}">${fileSymbol(file)}<span><strong>${esc(file.name)}</strong><small>${esc(workVersion(version))} · ${esc(formatArtifactSize(file.size))}</small></span>${icon("chevron-right")}</button>`
    )
    .join("");
}

export function workReceipt(turn, pick) {
  const notice = turn.notice;
  if (notice?.choices) {
    return `<div class="queen-jobs">${notice.choices
      .map(
        (choice, index) =>
          `<button class="queen-job-row" type="button" data-queen-job="${esc(choice.id)}" data-work-choice="${esc(choice.question)}"><span class="qw-number">${index + 1}</span><span class="queen-job-copy"><strong>${esc(choice.text)}</strong><small>${esc(choice.title)}</small></span>${icon("chevron-right")}</button>`
      )
      .join("")}</div>`;
  }
  if (notice) {
    const [work] = pick([notice.workId]);
    const active = notice.question && work?.questions?.some((q) => q.id === notice.question);
    const label = active ? ui("回答") : notice.question ? ui("已处理") : ui("查看工作");
    return `<div class="qw-chat-files">${workFiles(notice.workId, notice.version, notice.files)}${work ? `<button class="qw-open" type="button" data-queen-job="${esc(work.id)}" data-work-choice="${esc(notice.question ?? "")}"><span>${esc(work.title)}</span> · ${esc(label)} ${icon("chevron-right")}</button>` : ""}</div>`;
  }
  return (turn.deliveries ?? [])
    .map(({ workId, version, files: delivered }) => {
      const [work] = pick([workId]);
      const item = work?.compact
        ? work.versions.find((v) => v.number === version)
        : work?.versions[version - 1];
      const files = item?.files ?? delivered;
      return files?.length ? `<div class="qw-chat-files">${workFiles(workId, version, files)}</div>` : "";
    })
    .join("");
}

export function workRow(w, { away, mark, topic }) {
  const waiting = jobStage(w) === "asking";
  const offline = away(w);
  const step = w.steps.at(-1);
  const pending = w.questions[0];
  const note = waiting
    ? pending?.parts[0]?.question
    : w.versions.at(-1)?.files[0]?.name && w.state === "done"
      ? w.versions.at(-1).files[0].name
      : step?.text || jobStatus(w, { away: offline });
  const state = offline && w.state !== "done" ? ui("离线") : workTime(w.updatedAt);
  const source = [workSource(w), topic(w.origin)].filter(Boolean).join(" · ");
  const button = pending?.ownerOnly ? ui("去处理") : ui("回答");
  return `<button type="button" class="qw-row${waiting ? " is-waiting" : ""}" data-queen-job="${esc(w.id)}" data-view-key="work:${esc(w.id)}">
    <span class="qw-spread"><strong>${waiting ? mark(w) : jobMark(w, { away: offline })}${esc(w.title)}</strong><time>${esc(state)}</time></span>
    <span class="qw-text">${esc(note)}</span>
    <span class="qw-spread"><small>${esc(source)}</small>${waiting ? `<span class="qw-tag">${esc(button)}</span>` : ""}</span>
    ${w.delivery === "blocked" || w.collection === "blocked" ? `<small class="qw-danger">${esc(w.kind === "queen" ? ui("暂未送达") : ui("文件未收齐"))}</small>` : ""}
  </button>`;
}

export function outputGroup(w, { mark, topic }) {
  const nth = w.versions.findLastIndex((v) => v.files.length) + 1;
  if (!nth) return "";
  const version = w.versions[nth - 1];
  return `<section class="qw-group" data-view-key="output:${esc(w.id)}">
    <button type="button" class="qw-project" data-queen-job="${esc(w.id)}">
      <span class="qw-spread"><strong>${mark(w)}${esc(w.title)}</strong>${icon("chevron-right")}</span>
      <small>${esc([workTime(version.at), workSource(w), topic(w.origin)].join(" · "))}</small>
    </button>${workFiles(w.id, version.number ?? nth, version.files)}</section>`;
}

export function versionHistory(w) {
  if (!w.versions.length) return "";
  const count = w.versions.length;
  const latest = w.versions[count - 1];
  const previous = latest.runId !== w.runId;
  const header = previous ? ui("之前的版本") : ui("产出文件");
  const group = latest.files.length
    ? `<section class="qw-section"><h3>${esc(header)}<small>${esc(workVersion(count))}</small></h3>${workFiles(w.id, count, latest.files)}</section>`
    : "";
  if (count === 1 && !latest.files.length && previous)
    return `<section class="qw-section"><h3>${esc(header)}<small>${esc(workVersion(count))}</small></h3><p class="qw-summary">${esc(latest.summary)}</p></section>`;
  if (count === 1) return group;
  return (
    group +
    `<section class="qw-section" data-work-versions><h3>${esc(ui("版本记录"))}</h3>${w.versions
      .map(
        (v, index) =>
          `<details class="qw-version" data-activity-key="version" data-view-key="version:${esc(v.runId)}" data-work-version-row="${index + 1}"><summary><span class="qw-spread"><strong>${esc(workVersion(index + 1))}${v.pending ? `<em>${esc(ui("文件未收齐"))}</em>` : index === count - 1 ? `<em>${esc(ui("最新"))}</em>` : ""}</strong><time>${esc(workTime(v.at))} ${icon("chevron-right")}</time></span><small>${esc(v.summary)}</small></summary>${workFiles(w.id, index + 1, v.files)}</details>`
      )
      .reverse()
      .join("")}</section>`
  );
}
