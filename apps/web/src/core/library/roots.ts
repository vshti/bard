/** The chosen library folders (plan 4.1 Task 2): from the settings, and what overlaps between their trees. */
import type { Settings } from '../sync/settingsStore';
import type { DriveNode } from '../types';

/**
 * The chosen folders, in their order. An older Bard knows `libraryRootId`
 * only: a folder picked there takes the place of the first, and the rest stay.
 */
export function rootIdsOf({ libraryRootId: first, libraryRootIds }: Pick<Settings, 'libraryRootId' | 'libraryRootIds'>): string[] {
  // The file in Drive may hold anything.
  const list = Array.isArray(libraryRootIds) ? libraryRootIds.filter((id) => typeof id === 'string' && id !== '') : [];
  const ids = [...new Set(list)];
  return !first || ids.includes(first) ? ids : [first, ...ids.slice(1)];
}

/** The settings with these folders. Older versions of Bard go on with the first. */
export function withRoots(s: Settings, ids: string[]): Settings {
  if (ids.length === 0) throw new RangeError('A library needs a folder');
  return { ...s, libraryRootId: ids[0], libraryRootIds: [...ids] };
}

/** The ids of a folder and of everything in it. */
export function idsIn(tree: DriveNode, into: Set<string> = new Set()): Set<string> {
  into.add(tree.id);
  for (const child of tree.children ?? []) idsIn(child, into);
  return into;
}

function without(folder: DriveNode, ids: Set<string>): DriveNode {
  if (!folder.children) return folder;
  return { ...folder, children: folder.children.filter((c) => !ids.has(c.id)).map((c) => without(c, ids)) };
}

/**
 * The trees with everything in one of them only: one whose folder is inside
 * another tree is left out, and what an earlier one has is left out of the later.
 */
export function joinTrees(trees: DriveNode[]): DriveNode[] {
  let kept = trees.map((tree) => ({ tree, ids: idsIn(tree) }));
  // From the last, so that of two that hold each other the earlier stays.
  for (const one of [...kept].reverse()) {
    if (kept.some((other) => other !== one && other.ids.has(one.tree.id))) kept = kept.filter((k) => k !== one);
  }
  const seen = new Set<string>();
  return kept.map(({ tree, ids }) => {
    const rest = seen.size === 0 ? tree : without(tree, seen);
    for (const id of ids) seen.add(id);
    return rest;
  });
}
