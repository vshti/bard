/**
 * Library scanner (plan Task 5 + Addendum A4).
 *
 * `fullScan` walks the Drive tree breadth-first with a small promise pool
 * and caches the nested tree plus a changes page token in a KeyValueStore.
 * `refresh` replays changes since that token and patches the cached tree:
 * removals (A4: `removed: true` OR `file.trashed === true`), renames, moves
 * by `parents`, insertions (walking up with getFile for uncached parents),
 * and drops anything that is no longer under the root.
 */
import { DriveApiError, DriveClient, SyncTokenGoneError } from '../drive/driveClient';
import type { DriveNode } from '../types';
import type { KeyValueStore } from '../../platform/types';

type ChangeEntry = { fileId: string; removed: boolean; file?: DriveNode };

/** Store keys for the cached library tree and the changes page token. */
export const TREE_KEY = 'library-tree';
export const TOKEN_KEY = 'library-changes-token';

export class LibraryScanner {
  constructor(
    private readonly drive: DriveClient,
    private readonly store: KeyValueStore,
    private readonly concurrency = 4,
  ) {}

  async fullScan(
    rootId: string,
    onProgress?: (foldersDone: number) => void,
  ): Promise<DriveNode> {
    // A4: resolve the chosen root once and store the real id — never 'root'.
    const root = await this.drive.getFile(rootId);
    // A4: take the start token BEFORE scanning so changes made mid-scan get replayed.
    const startToken = await this.drive.getStartPageToken();
    root.children = await this.scanFolder(root.id, onProgress, new Set([root.id]));
    await this.store.set(TREE_KEY, root);
    await this.store.set(TOKEN_KEY, startToken);
    return root;
  }

  /**
   * Breadth-first walk: a small promise pool over a FIFO worklist of folders.
   * `concurrency` workers pull folders in discovery order; each expanded
   * folder's children are appended to the worklist.
   */
  private async scanFolder(
    parentId: string,
    onProgress?: (foldersDone: number) => void,
    visited: Set<string> = new Set([parentId]),
  ): Promise<DriveNode[]> {
    const nodes = await this.admit(await this.drive.listChildren(parentId), visited);
    const worklist: DriveNode[] = nodes.filter((n) => n.isFolder);
    let cursor = 0;
    let foldersDone = 0;
    const worker = async (): Promise<void> => {
      while (cursor < worklist.length) {
        const folder = worklist[cursor++];
        let children: DriveNode[];
        try {
          children = await this.drive.listChildren(folder.id);
        } catch (e) {
          // A shortcut whose target we can't read is an empty folder, not a failed scan.
          if (folder.shortcutId && e instanceof DriveApiError && (e.status === 403 || e.status === 404)) children = [];
          else throw e;
        }
        folder.children = await this.admit(children, visited);
        for (const child of folder.children) if (child.isFolder) worklist.push(child);
        foldersDone++;
        onProgress?.(foldersDone);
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
        try {
          const target = await this.drive.getFile(n.id);
          n.size = target.size;
          n.md5 = target.md5;
          n.modifiedTime = target.modifiedTime;
        } catch (e) {
          if (e instanceof DriveApiError && (e.status === 403 || e.status === 404)) continue;
          throw e;
        }
      }
      out.push(n);
    }
    return out;
  }

  async refresh(rootId: string): Promise<{ tree: DriveNode; changed: boolean }> {
    const [token, cached] = await Promise.all([
      this.store.get<string>(TOKEN_KEY),
      this.store.get<DriveNode>(TREE_KEY),
    ]);
    if (!token || !cached) {
      return { tree: await this.fullScan(rootId), changed: true };
    }
    let result: { changes: ChangeEntry[]; newStartPageToken: string };
    try {
      result = await this.drive.listChanges(token);
    } catch (e) {
      if (e instanceof SyncTokenGoneError) {
        // A stale token self-heals with a full scan (docs/decisions.md, Task 4).
        return { tree: await this.fullScan(rootId), changed: true };
      }
      throw e;
    }
    const tree = cached;
    const byId = new Map<string, DriveNode>();
    indexTree(tree, byId);
    // Plan 1.2 Task 7: a change to a shortcut file (fileId = the shortcut's
    // id) applies to the node that stands for its target.
    const byShortcut = new Map<string, string>();
    for (const n of byId.values()) if (n.shortcutId) byShortcut.set(n.shortcutId, n.id);
    const runCache = new Map<string, DriveNode>(); // A4: getFile cache for this run
    let changed = false;
    for (const change of result.changes) {
      if (change.fileId === tree.id) continue; // never patch the root itself
      const target = byShortcut.get(change.fileId);
      const mapped = target && !change.file ? { ...change, fileId: target } : change;
      if (await this.applyChange(mapped, tree, byId, runCache)) changed = true;
    }
    await this.store.set(TREE_KEY, tree);
    await this.store.set(TOKEN_KEY, result.newStartPageToken);
    return { tree, changed };
  }

  /** Applies one change to the cached tree; returns whether it changed anything. */
  private async applyChange(
    change: ChangeEntry,
    root: DriveNode,
    byId: Map<string, DriveNode>,
    runCache: Map<string, DriveNode>,
  ): Promise<boolean> {
    // A4: removed: true OR file.trashed === true counts as a removal.
    if (change.removed || change.file?.trashed === true) {
      if (!byId.has(change.fileId)) return false;
      this.removeSubtree(change.fileId, byId);
      return true;
    }
    const file = change.file;
    if (!file) return false;

    const existing = byId.get(file.id);
    const parentId = file.parentId;
    if (existing?.shortcutId && !file.shortcutId) {
      // The target itself changed. Its real parent is wherever the target
      // lives; in the library it stays under the shortcut. Its contents
      // arrive as changes of their own (parented to the target's id).
      return false;
    }
    if (existing) {
      let changed = false;
      if (file.name !== existing.name) {
        existing.name = file.name; // rename keeps the id
        changed = true;
      }
      if (parentId && parentId !== existing.parentId) {
        const chain = await this.resolveParentPath(parentId, root, byId, runCache);
        if (chain === null) {
          // Moved out from under the root — drop it (plan Task 5).
          this.removeSubtree(existing.id, byId);
          return true;
        }
        this.detach(existing, byId);
        this.insertChain(chain, root, byId);
        existing.parentId = parentId;
        const parent = byId.get(parentId)!;
        parent.children = parent.children ?? [];
        parent.children.push(existing);
        changed = true;
      }
      return changed;
    }

    // New file or folder: place it under its parent, walking up if needed (A4).
    if (!parentId) return false;
    const chain = await this.resolveParentPath(parentId, root, byId, runCache);
    if (chain === null) return false; // not under the root — ignore (A4)
    this.insertChain(chain, root, byId);
    if (byId.has(file.id)) return false;
    if (file.isFolder) {
      // Final review: a folder that appears (a shortcut added, a folder moved
      // in) is walked now. A shortcut's contents never arrive as changes of
      // their own, so an empty node would stay empty until a full rescan.
      // Folders already in the tree are skipped, as in a full scan.
      file.children = await this.scanNewFolder(file, byId);
    }
    const parent = byId.get(parentId)!;
    parent.children = parent.children ?? [];
    parent.children.push(file);
    indexTree(file, byId);
    return true;
  }

  /** Lists a newly placed folder's subtree; an unreadable shortcut target is an empty folder. */
  private async scanNewFolder(folder: DriveNode, byId: Map<string, DriveNode>): Promise<DriveNode[]> {
    const visited = new Set<string>([...byId.keys(), folder.id]);
    try {
      return await this.scanFolder(folder.id, undefined, visited);
    } catch (e) {
      if (folder.shortcutId && e instanceof DriveApiError && (e.status === 403 || e.status === 404)) return [];
      throw e;
    }
  }

  /**
   * A4: for a change whose parent is not in the cached tree, walk up with
   * getFile (cached for the run) until reaching the root id (insert the path)
   * or running out of parents (ignore the file). Returns the chain of folders
   * between the root and `parentId` (inclusive, root-first), or null when the
   * id is not under the root.
   */
  private async resolveParentPath(
    parentId: string,
    root: DriveNode,
    byId: Map<string, DriveNode>,
    runCache: Map<string, DriveNode>,
  ): Promise<DriveNode[] | null> {
    const chain: DriveNode[] = [];
    const seen = new Set<string>();
    let current: string | null = parentId;
    while (current) {
      if (seen.has(current)) return null; // cycle guard
      seen.add(current);
      let node: DriveNode | undefined = byId.get(current) ?? runCache.get(current);
      if (!node) {
        try {
          node = await this.drive.getFile(current);
        } catch (e) {
          if (e instanceof DriveApiError && e.status === 404) return null;
          throw e;
        }
        runCache.set(current, node);
      }
      if (node.id === root.id) return chain.reverse();
      chain.push(node);
      current = node.parentId;
    }
    return null; // ran out of parents — not under the root
  }

  /** Attaches chain folders (root-first) under the root, skipping cached ones. */
  private insertChain(
    chain: DriveNode[],
    root: DriveNode,
    byId: Map<string, DriveNode>,
  ): void {
    let parent = root;
    for (const node of chain) {
      if (!byId.has(node.id)) {
        if (node.isFolder) node.children = node.children ?? [];
        byId.set(node.id, node);
        parent.children = parent.children ?? [];
        parent.children.push(node);
      }
      parent = node;
    }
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

function indexTree(node: DriveNode, byId: Map<string, DriveNode>): void {
  byId.set(node.id, node);
  for (const child of node.children ?? []) indexTree(child, byId);
}