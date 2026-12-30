/**
 * Library scanner (plan Task 5 + Addendum A4; several folders: plan 4.1 Task 2).
 *
 * A scan walks a chosen folder breadth-first with a small promise pool. The
 * trees of all chosen folders are kept in one record of a KeyValueStore, with
 * the one changes page token that fits them all.
 * `refresh` replays the changes since that token on every kept tree:
 * removals (A4: `removed: true` OR `file.trashed === true`), renames, moves
 * by `parents`, insertions (walking up with getFile for uncached parents),
 * and drops anything that is no longer under the root. Folders without a tree
 * are scanned.
 */
import { DriveApiError, DriveClient, SyncTokenGoneError } from '../drive/driveClient';
import { extraKind, isEpubName, type DriveNode } from '../types';
import { isBookFile } from './classify';
import type { KeyValueStore } from '../../platform/types';

type ChangeEntry = { fileId: string; removed: boolean; file?: DriveNode };

/** `getFile` answers of one refresh; null: there is no such file for us. */
type Lookups = Map<string, DriveNode | null>;

/** Store key of `KeptTrees`. */
export const TREES_KEY = 'library-trees';
/** Where the one tree and its token were before Bard 4.1. */
export const OLD_TREE_KEY = 'library-tree';
export const OLD_TOKEN_KEY = 'library-changes-token';

export interface KeptTrees {
  /** All trees are as they were at this changes page token. Without one they only show, and are scanned again. */
  token?: string;
  trees: Record<string, DriveNode>;
  /** Folders whose tree is their last known one: it takes no changes, and they are scanned once they answer. */
  gone: string[];
}

/** `gone`: deleted, in the trash, or not shared any more. `later`: any other failure. */
export type FolderProblem = 'gone' | 'later';

export interface ShownTrees {
  /** In the order of the chosen folders; one that was never read is missing. */
  trees: DriveNode[];
  /** The ids of those that are only the last known tree of their folder. */
  old: string[];
}

export interface ScanResult extends ShownTrees {
  /** By the id of the chosen folder. */
  problems: Record<string, FolderProblem>;
  changed: boolean;
}

/** None of the folders could be read, and nothing is kept of them. `cause` is what the first one met. */
export class NothingReadError extends Error {
  constructor(
    readonly problems: ScanResult['problems'],
    override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'NothingReadError';
  }
}

/** Drive says that this file is not there for us. */
function isRefusal(e: unknown): boolean {
  return e instanceof DriveApiError && (e.status === 403 || e.status === 404);
}

export class LibraryScanner {
  private takingOver: Promise<void> | null = null;
  /** One refresh at a time: each goes on from the record that the one before left. */
  private running: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly drive: DriveClient,
    private readonly store: KeyValueStore,
    private readonly concurrency = 4,
  ) {}

  /** The kept trees of these folders. Asks nothing of Drive. */
  async cached(rootIds: string[]): Promise<ShownTrees> {
    const { trees, gone } = await this.kept();
    const shown = rootIds.flatMap((id) => trees[id] ?? []);
    return { trees: shown, old: gone.filter((id) => shown.some((t) => t.id === id)) };
  }

  /** Forgets all trees, once the refreshes that were asked for before are done. */
  clear(): Promise<void> {
    return this.inTurn(async () => {
      await this.kept(); // or the old tree could still be taken over
      for (const key of [TREES_KEY, OLD_TREE_KEY, OLD_TOKEN_KEY]) await this.store.del(key);
    });
  }

  /**
   * Brings the trees of these folders up to date, and drops all others.
   * `onProgress` counts the folders listed by scans. Throws, with nothing
   * stored, when the changes can't be had or applied, or when there is nothing to show at all (`NothingReadError`).
   */
  refresh(rootIds: string[], onProgress?: (foldersDone: number) => void): Promise<ScanResult> {
    return this.inTurn(() => this.refreshNow(rootIds, onProgress));
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.running.then(work);
    this.running = run.catch(() => {});
    return run;
  }

  private async refreshNow(rootIds: string[], onProgress?: (foldersDone: number) => void): Promise<ScanResult> {
    const kept = await this.kept();
    const trees = new Map<string, DriveNode>();
    for (const id of rootIds) if (kept.trees[id]) trees.set(id, kept.trees[id]!);
    const toScan = new Set(rootIds.filter((id) => !trees.has(id) || kept.gone.includes(id)));
    let { token } = kept;
    let changed = false;

    const news = token ? await this.changesSince(token) : null;
    token = news?.newStartPageToken;
    if (news) {
      // First, because the contents of a folder that is gone are reported as removed too.
      for (const c of news.changes) if (trees.has(c.fileId) && (c.removed || c.file?.trashed)) toScan.add(c.fileId);
      const lookups: Lookups = new Map();
      for (const [id, tree] of trees) {
        if (toScan.has(id) || (news.changes.length === 0 && unsizedIn(tree).length === 0)) continue;
        const next = structuredClone(tree); // a failure halfway must not reach the stored one
        if (await this.findSizes(next, lookups)) changed = true;
        if (await this.applyChanges(news.changes, next, lookups)) changed = true;
        trees.set(id, next);
      }
    } else {
      for (const id of rootIds) toScan.add(id);
    }

    const problems: ScanResult['problems'] = {};
    const errors: unknown[] = [];
    const found = new Map<string, DriveNode>();
    for (const id of toScan) {
      try {
        const root = await this.drive.getFile(id);
        if (root.trashed) throw new DriveApiError(404, 'The folder is in the trash');
        found.set(id, root);
      } catch (e) {
        problems[id] = isRefusal(e) ? 'gone' : 'later';
        errors.push(e);
      }
    }
    // A4: before the scans, so that changes made meanwhile get replayed.
    token ||= await this.drive.getStartPageToken();
    const withTree = (ids: Iterable<string>): string[] => [...ids].filter((id) => trees.has(id));
    if (news && found.size > 0 && trees.size > 0) {
      // A first scan can take long, and Bard be closed meanwhile: the other folders have their changes then.
      await this.keep({ token, trees: Object.fromEntries(trees), gone: withTree(toScan) });
    }
    let foldersDone = 0;
    for (const [id, root] of found) {
      try {
        root.children = await this.scanFolder(root.id, () => onProgress?.(++foldersDone));
        trees.set(id, root);
        changed = true;
      } catch (e) {
        problems[id] = 'later';
        errors.push(e);
      }
    }

    const shown = rootIds.flatMap((id) => trees.get(id) ?? []);
    if (shown.length === 0 && errors.length > 0) throw new NothingReadError(problems, errors[0]);
    const old = withTree(Object.keys(problems));
    if (old.some((id) => !kept.gone.includes(id))) changed = true; // it gives way to the others now
    await this.keep({ token, trees: Object.fromEntries(trees), gone: old });
    return { trees: shown, old, problems, changed };
  }

  private async keep(record: KeptTrees): Promise<void> {
    await this.store.set(TREES_KEY, record);
  }

  /** Null when the token is no longer valid: everything is scanned again then (docs/decisions.md, Task 4). */
  private async changesSince(token: string): Promise<{ changes: ChangeEntry[]; newStartPageToken: string } | null> {
    try {
      return await this.drive.listChanges(token);
    } catch (e) {
      if (e instanceof SyncTokenGoneError) return null;
      throw e;
    }
  }

  private async kept(): Promise<KeptTrees> {
    // Once per start, so that it never puts an old tree over a refreshed one.
    await (this.takingOver ??= this.takeOver().catch((e: unknown) => {
      this.takingOver = null;
      throw e;
    }));
    return (await this.store.get<KeptTrees>(TREES_KEY)) ?? { trees: {}, gone: [] };
  }

  /** The first start of 4.1: what the versions before kept becomes the record. */
  private async takeOver(): Promise<void> {
    if (await this.store.get(TREES_KEY)) return;
    const tree = await this.store.get<DriveNode>(OLD_TREE_KEY);
    if (!tree) return;
    const token = await this.store.get<string>(OLD_TOKEN_KEY);
    await this.keep({ token, trees: { [tree.id]: tree }, gone: [] });
    await this.store.del(OLD_TREE_KEY);
    await this.store.del(OLD_TOKEN_KEY);
  }

  /**
   * Breadth-first walk: a small promise pool over a FIFO worklist of folders.
   * `concurrency` workers pull folders in discovery order; each expanded
   * folder's children are appended to the worklist.
   */
  private async scanFolder(
    parentId: string,
    onFolderDone?: () => void,
    visited: Set<string> = new Set([parentId]),
  ): Promise<DriveNode[]> {
    const nodes = await this.admit(await this.drive.listChildren(parentId), visited);
    const worklist: DriveNode[] = nodes.filter((n) => n.isFolder);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < worklist.length) {
        const folder = worklist[cursor++];
        let children: DriveNode[];
        try {
          children = await this.drive.listChildren(folder.id);
        } catch (e) {
          // A shortcut whose target we can't read is an empty folder, not a failed scan.
          if (folder.shortcutId && isRefusal(e)) children = [];
          else throw e;
        }
        folder.children = await this.admit(children, visited);
        for (const child of folder.children) if (child.isFolder) worklist.push(child);
        onFolderDone?.();
      }
    };
    await Promise.all(Array.from({ length: this.concurrency }, worker));
    return nodes;
  }

  /**
   * Plan 1.2 Task 7 (shortcuts): a folder already in the tree (a shortcut
   * cycle, or two shortcuts to one folder) is dropped, so every folder is
   * walked once. A shortcut to a file has no size of its own; it takes the
   * target's size and checksum.
   */
  private async admit(nodes: DriveNode[], visited: Set<string>): Promise<DriveNode[]> {
    const out: DriveNode[] = [];
    for (const n of nodes) {
      if (n.isFolder) {
        if (visited.has(n.id)) continue;
        visited.add(n.id);
      } else if (n.shortcutId && n.size === undefined) {
        const target = await this.lookUp(n.id);
        if (!target) continue;
        takeContent(n, target);
      }
      out.push(n);
    }
    return out;
  }

  /** `getFile`, or null when Drive says that there is no such file for us. */
  private async lookUp(id: string, lookups: Lookups = new Map()): Promise<DriveNode | null> {
    let node = lookups.get(id);
    if (node === undefined) {
      node = await this.drive.getFile(id).catch((e: unknown) => {
        if (isRefusal(e)) return null;
        throw e;
      });
      lookups.set(id, node);
    }
    return node;
  }

  /** Asks again for the targets that didn't answer when their shortcuts came; returns whether one did now. */
  private async findSizes(tree: DriveNode, lookups: Lookups): Promise<boolean> {
    let found = false;
    for (const node of unsizedIn(tree)) {
      const target = await this.lookUp(node.id, lookups).catch(() => null); // the next refresh tries again
      if (target?.size === undefined) continue;
      takeContent(node, target);
      found = true;
    }
    return found;
  }

  /** Applies the changes to a tree; returns whether they changed anything. */
  private async applyChanges(changes: ChangeEntry[], tree: DriveNode, lookups: Lookups): Promise<boolean> {
    const byId = new Map<string, DriveNode>();
    indexTree(tree, byId);
    // Plan 1.2 Task 7: a shortcut that goes (fileId = the shortcut's id) takes
    // the node with it that stands for its target.
    const byShortcut = new Map<string, string>();
    for (const n of byId.values()) if (n.shortcutId) byShortcut.set(n.shortcutId, n.id);
    let changed = false;
    for (const change of changes) {
      if (change.fileId === tree.id) {
        // Of the root itself only the name: a tree is not moved, and one that is gone doesn't come here.
        if (change.file && change.file.name !== tree.name) {
          tree.name = change.file.name;
          changed = true;
        }
        continue;
      }
      const target = byShortcut.get(change.fileId);
      const mapped = target && (!change.file || change.file.trashed) ? { ...change, fileId: target } : change;
      if (await this.applyChange(mapped, tree, byId, lookups)) changed = true;
    }
    return changed;
  }

  /** Applies one change to the cached tree; returns whether it changed anything. */
  private async applyChange(
    change: ChangeEntry,
    root: DriveNode,
    byId: Map<string, DriveNode>,
    lookups: Lookups,
  ): Promise<boolean> {
    // A4: removed: true OR file.trashed === true counts as a removal.
    if (change.removed || change.file?.trashed === true) {
      if (!byId.has(change.fileId)) return false;
      this.removeSubtree(change.fileId, byId);
      return true;
    }
    if (!change.file) return false;
    const file = { ...change.file }; // each tree has its own

    const existing = byId.get(file.id);
    const parentId = file.parentId;
    if (existing?.shortcutId && !file.shortcutId) {
      // The target itself changed. Its real parent is wherever the target
      // lives; in the library it stays under the shortcut, by its name. What
      // is in a folder arrives as changes of its own (parented to the target's id).
      return replaceContent(existing, file);
    }
    // Another shortcut to what is here already: the first way to it counts.
    if (existing && file.shortcutId !== existing.shortcutId) return false;
    if (existing) {
      let changed = false;
      if (file.name !== existing.name) {
        existing.name = file.name; // rename keeps the id
        changed = true;
      }
      if (parentId && parentId !== existing.parentId) {
        const chain = await this.resolveParentPath(parentId, root, byId, lookups);
        if (chain === null) {
          // Moved out from under the root — drop it (plan Task 5).
          this.removeSubtree(existing.id, byId);
          return true;
        }
        changed = true;
        await this.scanMissing(chain, root, byId);
        // Else it came to its place with the folder.
        if (existing.parentId !== parentId) {
          const parent = byId.get(parentId);
          if (!parent) {
            // That folder went elsewhere since.
            this.removeSubtree(existing.id, byId);
            return true;
          }
          this.detach(existing, byId);
          existing.parentId = parentId;
          (parent.children ??= []).push(existing);
        }
      }
      // A shortcut brings its own time and no size: those here are its target's.
      if (!file.shortcutId && replaceContent(existing, file)) changed = true;
      return changed;
    }

    // New file or folder: place it under its parent, walking up if needed (A4).
    if (!parentId) return false;
    const chain = await this.resolveParentPath(parentId, root, byId, lookups);
    if (chain === null) return false; // not under the root — ignore (A4)
    const grew = await this.scanMissing(chain, root, byId);
    const parent = byId.get(parentId);
    if (!parent || byId.has(file.id)) return grew;
    if (file.shortcutId && !file.isFolder) {
      // As in a scan: size, md5 and time are the target's.
      try {
        const real = await this.lookUp(file.id, lookups);
        if (!real) return grew;
        takeContent(file, real);
      } catch {
        // No answer just now. The rest of the changes count, so it is listed without a size until `findSizes` has it.
        file.modifiedTime = ''; // this was the shortcut's own
      }
    }
    if (file.isFolder) {
      // Final review: a folder that appears (a shortcut added, a folder moved
      // in) is walked now. A shortcut's contents never arrive as changes of
      // their own, so an empty node would stay empty until a full rescan.
      // Folders already in the tree are skipped, as in a full scan.
      file.children = await this.scanNewFolder(file, byId);
    }
    (parent.children ??= []).push(file);
    indexTree(file, byId);
    return true;
  }

  /** Lists a newly placed folder's subtree; an unreadable shortcut target is an empty folder. */
  private async scanNewFolder(folder: DriveNode, byId: Map<string, DriveNode>): Promise<DriveNode[]> {
    const visited = new Set<string>([...byId.keys(), folder.id]);
    try {
      return this.withKnown(await this.scanFolder(folder.id, undefined, visited), byId);
    } catch (e) {
      if (folder.shortcutId && isRefusal(e)) return [];
      throw e;
    }
  }

  /**
   * Scanned nodes, with those of files that the tree has already in the place
   * of their new ones. A file is in the tree once, and audio keeps what is known of it.
   */
  private withKnown(scanned: DriveNode[], byId: Map<string, DriveNode>): DriveNode[] {
    return scanned.flatMap((node) => {
      if (node.children) node.children = this.withKnown(node.children, byId);
      const known = node.isFolder ? undefined : byId.get(node.id);
      if (!known) return node;
      if (known.shortcutId !== node.shortcutId) return []; // the first way to it counts
      this.detach(known, byId);
      known.name = node.name;
      known.parentId = node.parentId;
      replaceContent(known, node);
      return known;
    });
  }

  /**
   * A4: for a change whose parent is not in the cached tree, walk up with
   * getFile (cached for the run) until reaching the root id (scan the path)
   * or running out of parents (ignore the file). Returns the chain of folders
   * between the root and `parentId` (inclusive, root-first), or null when the
   * id is not under the root.
   */
  private async resolveParentPath(
    parentId: string,
    root: DriveNode,
    byId: Map<string, DriveNode>,
    lookups: Lookups,
  ): Promise<DriveNode[] | null> {
    const chain: DriveNode[] = [];
    const seen = new Set<string>();
    let current: string | null = parentId;
    while (current) {
      if (seen.has(current)) return null; // cycle guard
      seen.add(current);
      const node: DriveNode | null = byId.get(current) ?? (await this.lookUp(current, lookups));
      if (!node) return null;
      if (node.id === root.id) return chain.reverse();
      chain.push(node);
      current = node.parentId;
    }
    return null; // ran out of parents — not under the root
  }

  /**
   * Scans the first folder of the chain (root-first) that the tree doesn't
   * have, and so all below it. Its own change comes later, finds it here, and
   * would not fetch the files that didn't change. Returns whether there was one.
   */
  private async scanMissing(chain: DriveNode[], root: DriveNode, byId: Map<string, DriveNode>): Promise<boolean> {
    const at = chain.findIndex((n) => !byId.has(n.id));
    if (at < 0) return false;
    const folder = { ...chain[at]! }; // each tree has its own
    folder.children = await this.scanNewFolder(folder, byId);
    const parent = at === 0 ? root : byId.get(chain[at - 1]!.id)!;
    (parent.children ??= []).push(folder);
    indexTree(folder, byId);
    return true;
  }

  private detach(node: DriveNode, byId: Map<string, DriveNode>): void {
    const parentId = node.parentId;
    if (!parentId) return;
    const parent = byId.get(parentId);
    if (parent?.children) {
      parent.children = parent.children.filter((c) => c.id !== node.id);
    }
  }

  private removeSubtree(id: string, byId: Map<string, DriveNode>): void {
    const node = byId.get(id);
    if (!node) return;
    this.detach(node, byId);
    for (const child of node.children ?? []) this.removeSubtree(child.id, byId);
    byId.delete(id);
  }
}

/** Which bytes a file has. */
function takeContent(node: DriveNode, { size, md5, modifiedTime }: DriveNode): void {
  Object.assign(node, { size, md5, modifiedTime });
}

/**
 * An EPUB, a picture or a PDF that has new bytes under its id gets their size, md5 and time;
 * returns whether they are new. Audio keeps those of its scan: its index entry
 * hangs on them, and an existing library must not be read anew because
 * a tag was edited, nor its lengths move under the places in it.
 */
function replaceContent(node: DriveNode, file: DriveNode): boolean {
  if (!isEpubName(node.name) && !extraKind(node)) return false;
  if (node.size === file.size && node.md5 === file.md5 && node.modifiedTime === file.modifiedTime) return false;
  takeContent(node, file);
  return true;
}

/** Files listed through a shortcut whose target didn't answer yet. */
function unsizedIn(node: DriveNode): DriveNode[] {
  if (node.shortcutId && !node.isFolder && node.size === undefined && isBookFile(node.name)) return [node];
  return (node.children ?? []).flatMap(unsizedIn);
}

function indexTree(node: DriveNode, byId: Map<string, DriveNode>): void {
  byId.set(node.id, node);
  for (const child of node.children ?? []) indexTree(child, byId);
}