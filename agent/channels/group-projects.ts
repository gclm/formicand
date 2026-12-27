import { z } from "zod";
import type { Nodes } from "../nodes.js";
import type { ReplyTo } from "./transport.js";

export const destination = z.object({
  computer: z.string(),
  project: z.string(),
  computerName: z.string(),
  projectName: z.string()
});
export type Destination = z.infer<typeof destination>;
export const projectLabel = (item: Destination) => item.computerName + " / " + item.projectName;

export async function availableProjects(nodes: Nodes) {
  const all = await nodes.list();
  return all.flatMap((node) =>
    node.online
      ? (node.projects ?? []).map((project) => ({
          computer: node.id,
          project: project.id,
          computerName: node.name,
          projectName: project.name
        }))
      : []
  );
}

function unique(matches: Destination[]) {
  return matches.length === 1 ? matches[0] : undefined;
}

/** Names in the current request win. A previous choice is an id pair, never a
 * reason to redirect an approval silently to a different online computer. */
export function destinationFor(
  all: Destination[],
  order: { project?: string; computer?: string; destination?: Destination },
  text: string,
  previous?: Pick<Destination, "computer" | "project">
) {
  // Do not rely on the classifier having copied a project that the speaker named.
  const named = order.project ? [] : all.filter((d) => d.projectName && text.includes(d.projectName));
  const fixed =
    order.destination ?? (!order.project && !order.computer && !named.length ? previous : undefined);
  if (fixed) return all.find((d) => d.computer === fixed.computer && d.project === fixed.project);
  return unique(
    (named.length ? named : all).filter(
      (d) =>
        (!order.project || d.projectName === order.project) &&
        (!order.computer || d.computerName === order.computer)
    )
  );
}

export function selectedProject(items: Destination[], text: string) {
  const matches = items.filter((d) => d.projectName === text);
  if (matches.length) return unique(matches);
  return unique(
    items.filter((d) =>
      [projectLabel(d), d.computerName + "/" + d.projectName, d.computerName + " " + d.projectName].includes(
        text
      )
    )
  );
}

export function projectMenu(items: Destination[], location: string, replyTo: ReplyTo) {
  const lines = items.map(projectLabel);
  return [
    location,
    items.length
      ? `请求已保留。${replyTo("这条通知")}项目名。同名时回复「电脑名 / 项目名」。`
      : `请求已保留。暂无在线项目，电脑上线后${replyTo("这条通知")}「刷新」。`,
    ...lines
  ]
    .join("\n")
    .replaceAll("<", "＜");
}
