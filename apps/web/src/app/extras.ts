/**
 * Plan 6.4: the maps and booklets of an audiobook, fetched when they are looked at. The last ones stay on this device,
 * for listening without a connection.
 */
import { DriveApiError, type DriveClient } from '../core/drive/driveClient';
import type { Extra } from '../core/types';
import { imageMime } from '../core/library/covers';
import type { KeyValueStore } from '../platform/types';

export const EXTRAS_KEY = 'extras';
export const EXTRA_PREFIX = 'extra/';
/** One request of so much at a time. */
const PIECE = 4 * 1024 * 1024;
/** Beyond this the ones looked at longest ago go. */
const MOST_KEPT = 200 * 1024 * 1024;

interface Kept {
  fileId: string;
  version: string;
  bytes: number;
}

/** It can't be shown: `offline`, no longer in Drive for this account, or not what its name says. */
export class ExtraError extends Error {
  constructor(readonly why: 'offline' | 'gone' | 'damaged') {
    super(`This file can't be shown: ${why}`);
    this.name = 'ExtraError';
  }
}

export interface Extras {
  /** Rejects with `ExtraError`, or the signal's reason. `onProgress`: from 0 to 1. */
  open(extra: Extra, how: { signal: AbortSignal; onProgress?(share: number): void }): Promise<Blob>;
}

/** What it is by its first bytes, whatever Drive or its name say: nothing else may come onto the page as a document. */
function typeOf(bytes: Uint8Array, kind: Extra['kind']): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  if (kind === 'pdf') return head.includes('%PDF-') ? 'application/pdf' : null;
  return imageMime(bytes) ?? (/^....ftypavi[fs]/s.test(head) ? 'image/avif' : null);
}

export function createExtras(deps: { local: KeyValueStore; drive: Pick<DriveClient, 'getFile' | 'readRange'> }): Extras {
  const { local, drive } = deps;
  /** One change of the list at a time. */
  let turn: Promise<unknown> = Promise.resolve();

  function keep(extra: Extra, blob: Blob | null): void {
    if (blob && blob.size > MOST_KEPT) return;
    const work = async (): Promise<void> => {
      const list = ((await local.get<Kept[]>(EXTRAS_KEY)) ?? []).filter((k) => k.fileId !== extra.fileId);
      if (blob) await local.set(EXTRA_PREFIX + extra.fileId, blob);
      list.unshift({ fileId: extra.fileId, version: extra.version, bytes: blob?.size ?? extra.size ?? 0 });
      let sum = 0;
      const stays = list.filter((k) => (sum += k.bytes) <= MOST_KEPT);
      await local.set(EXTRAS_KEY, stays);
      for (const k of list) if (!stays.includes(k)) await local.del(EXTRA_PREFIX + k.fileId);
    };
    turn = turn.then(work).catch(() => {}); // without room it is fetched again
  }

  async function kept({ fileId, version }: Extra): Promise<Blob | null> {
    try {
      const list = await local.get<Kept[]>(EXTRAS_KEY);
      if (!list?.some((k) => k.fileId === fileId && k.version === version)) return null;
      return (await local.get<Blob>(EXTRA_PREFIX + fileId)) ?? null;
    } catch {
      return null;
    }
  }

  return {
    async open(extra, { signal, onProgress }) {
      const here = await kept(extra);
      signal.throwIfAborted();
      if (here) {
        keep({ ...extra, size: here.size }, null);
        return here;
      }
      // Blobs, so that the browser may put a large file on the disk while it comes.
      const pieces: Blob[] = [];
      let type: string | null = null;
      try {
        // As it is now: the library may not know yet that it was replaced.
        const size = Number((await drive.getFile(extra.fileId)).size ?? 0);
        signal.throwIfAborted();
        for (let at = 0; at < size; at += PIECE) {
          const bytes = new Uint8Array(await drive.readRange(extra.fileId, at, Math.min(PIECE, size - at), signal));
          if (at === 0 && !(type = typeOf(bytes, extra.kind))) break;
          pieces.push(new Blob([bytes]));
          onProgress?.(Math.min(1, (at + PIECE) / size));
        }
        if (type && pieces.reduce((sum, p) => sum + p.size, 0) !== size) throw new Error('not all of it came');
      } catch (err) {
        signal.throwIfAborted();
        throw new ExtraError(err instanceof DriveApiError && [403, 404].includes(err.status) ? 'gone' : 'offline');
      }
      if (!type) throw new ExtraError('damaged');
      const blob = new Blob(pieces, { type });
      keep(extra, blob);
      return blob;
    },
  };
}
