import type { ServerResponse } from "node:http";
import type { Updater, UpdateStatus } from "../src/kit/install/updater.js";
import {
  workSummary,
  type Conversation,
  type Conversations,
  type ConversationView,
  type TopicNotice
} from "./conversations.js";
import type { BrainEvent } from "./brain/brain.js";
import type { Device } from "./devices.js";
import type { LinkServer } from "./link-server.js";
import type { JobCard } from "./node-jobs.js";
import type { Output } from "./outputs.js";
import type { Proposal, Proposals } from "./proposals.js";

/** What the event stream carries besides the brain's own events. */
export type ServiceEvent =
  | { type: "works"; works: ReturnType<Conversations["workList"]>; delta?: true; removed?: string }
  | { type: "conversations"; conversations: ConversationView[] }
  | ({ type: "topic-notice" } & TopicNotice)
  | { type: "proposal"; proposal: Proposal }
  | { type: "proposal-closed"; id: string; approved: boolean }
  | ({ type: "update" } & UpdateStatus)
  /** A paired device came online, went offline, was added or removed. */
  | { type: "devices"; devices: DeviceView[] }
  /** The jobs she sent to the owner's computers; then each as it changes, and one that never got there. */
  | { type: "jobs"; jobs: JobCard[] }
  | { type: "job"; job: JobCard }
  | { type: "job-gone"; job: string }
  /** The files she made for the owner. */
  | { type: "outputs"; outputs: Output[] };

/** A paired device as clients see it. */
export type DeviceView = Omit<Device, "publicKey" | "reach"> & { online: boolean };

/** Everything the stream reports on. */
export interface EventSources extends Conversation {
  conversations: Conversations;
  scoped?: boolean;
  proposals: Proposals;
  updater: Updater;
  link: LinkServer;
  deviceViews: () => DeviceView[];
}

/**
 * The brain's events as they happen, one JSON object per line, starting with
 * its state, where updates stand, the devices, the jobs and the files she
 * made, then each of these as it changes and proposals as they are made and
 * answered. The stream stays open until the caller leaves.
 */
export function streamEvents(
  {
    brain,
    proposals,
    updater,
    link,
    deviceViews,
    jobs,
    outputs,
    conversationId,
    conversations,
    scoped
  }: EventSources,
  response: ServerResponse
) {
  response.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-store"
  });
  const write = (event: BrainEvent | ServiceEvent) => response.write(`${JSON.stringify(event)}\n`);
  const proposed = (proposal: Proposal) => {
    if (proposal.conversationId === conversationId) write({ type: "proposal", proposal });
  };
  const closed = ({
    id,
    approved,
    conversationId: source
  }: {
    id: string;
    approved: boolean;
    conversationId: string;
  }) => {
    if (source === conversationId) write({ type: "proposal-closed", id, approved });
  };
  const online = new Map<string, boolean>();
  const changed = (id: string) => {
    const item = conversations.workCard(id);
    if (!item) {
      online.delete(id);
      write({ type: "works", delta: true, works: [], removed: id });
      return;
    }
    if (item.kind === "maestro") online.set(id, item.online);
    write({ type: "works", delta: true, works: [workSummary(item)] });
  };
  const presence = () => {
    for (const [id, wasOnline] of online) {
      const item = conversations.workCard(id);
      if (item?.kind === "maestro" && item.online !== wasOnline) changed(id);
    }
  };
  const listed = () => write({ type: "conversations", conversations: conversations.list() });
  const notice = (item: TopicNotice) => {
    // The subscribed conversation already has its own ordered, numbered events.
    if (item.conversationId !== conversationId) write({ type: "topic-notice", ...item });
  };
  const updated = (update: UpdateStatus) => write({ type: "update", ...update });
  const present = () => write({ type: "devices", devices: deviceViews() });
  const moved = (job: JobCard) => write({ type: "job", job });
  const gone = (job: string) => write({ type: "job-gone", job });
  const made = (list: Output[]) => write({ type: "outputs", outputs: list });
  write({ type: "state", ...brain.status() });
  updated(updater.status());
  present();
  write({ type: "jobs", jobs: jobs.cards() });
  made(outputs.list());
  if (scoped) {
    listed();
    const works = conversations.workList();
    for (const w of works) if (w.online !== undefined) online.set(w.id, w.online);
    write({ type: "works", works });
    conversations.on("work", changed);
    link.on("presence", presence);
    conversations.on("change", listed);
    conversations.on("notice", notice);
  }
  brain.on("event", write);
  proposals.on("proposal", proposed);
  proposals.on("closed", closed);
  updater.on("change", updated);
  link.on("presence", present);
  jobs.on("job", moved);
  jobs.on("gone", gone);
  outputs.on("change", made);
  response.once("close", () => {
    brain.off("event", write);
    conversations.off("change", listed);
    conversations.off("notice", notice);
    conversations.off("work", changed);
    link.off("presence", presence);
    proposals.off("proposal", proposed);
    proposals.off("closed", closed);
    updater.off("change", updated);
    link.off("presence", present);
    jobs.off("job", moved);
    jobs.off("gone", gone);
    outputs.off("change", made);
  });
}
