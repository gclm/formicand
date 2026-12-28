import { getAxisAlignedWorldBounds } from "@open-pencil/scene-graph/coordinate";

// Layout uses the unrotated frame. Selection, crops and visual coordinates
// follow the transformed outline, including any rotated ancestors.
/**
 * @param {import("@open-pencil/scene-graph").SceneGraph} graph
 * @param {string} id
 */
export function visualBounds(graph, id) {
  const node = graph.getNode(id);
  return node ? getAxisAlignedWorldBounds(node, graph) : graph.getAbsoluteBounds(id);
}
