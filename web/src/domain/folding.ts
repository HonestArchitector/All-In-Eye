import type { Container, Resource } from "./types.ts";

export const FOLD_RESOURCE_THRESHOLD = 12;

export interface FoldedGroup {
  id: string;
  containerId: string;
  ownerServiceId: string;
  count: number;
  resourceIds: string[];
}

export interface FoldedContainerView {
  visibleResources: Resource[];
  foldedGroups: FoldedGroup[];
  /** Maps any folded resource ID to its synthetic group chip ID so edges stay connected. */
  redirectMap: Map<string, string>;
}

/**
 * Anti-spaghetti rule for infrastructure containers:
 * When a container holds more than 12 resources (e.g. a shared PostgreSQL with 40 tables),
 * keep shared resources (touched by 2+ services) visible and fold single-service private
 * resources into expandable chips ("Service A (14 tables)"), unless the user expanded them.
 */
export function foldContainerResources(
  container: Container,
  expandedGroups: ReadonlySet<string>,
  threshold = FOLD_RESOURCE_THRESHOLD
): FoldedContainerView {
  const redirectMap = new Map<string, string>();
  if (container.resources.length <= threshold) {
    return {
      visibleResources: container.resources,
      foldedGroups: [],
      redirectMap,
    };
  }

  const visibleResources: Resource[] = [];
  const privateByOwner = new Map<string, Resource[]>();

  for (const res of container.resources) {
    const owners = res.ownerServices ?? [];
    if (owners.length !== 1) {
      // Shared (2+ services) or unowned resources remain visible by default.
      visibleResources.push(res);
      continue;
    }
    const owner = owners[0];
    const bucket = privateByOwner.get(owner) ?? [];
    bucket.push(res);
    privateByOwner.set(owner, bucket);
  }

  const foldedGroups: FoldedGroup[] = [];
  for (const [ownerServiceId, items] of privateByOwner.entries()) {
    const groupId = `fold:${container.id}:${ownerServiceId}`;
    if (items.length <= 2 || expandedGroups.has(groupId)) {
      visibleResources.push(...items);
      continue;
    }
    foldedGroups.push({
      id: groupId,
      containerId: container.id,
      ownerServiceId,
      count: items.length,
      resourceIds: items.map((r) => r.id),
    });
    for (const r of items) {
      redirectMap.set(r.id, groupId);
    }
  }

  return { visibleResources, foldedGroups, redirectMap };
}
