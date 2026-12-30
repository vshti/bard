/**
 * Plan 6.4: the maps and booklets of an audiobook, fetched when they are looked at. The last ones stay on this device,
 * for listening without a connection.
 */
import type { DriveClient } from '../core/drive/driveClient';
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

/** It can't be shown: `offline`, or not what its name says. */
export class ExtraError extends Error {
  constructor(readonly why: 'offline' | 'damaged') {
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
    const work = async (): Promise<void> => {
      const list = ((await local.get<Kept[]>(EXTRAS_KEY)) ?? []).filter((k) => k.fileId !== extra.fileId);
      if (blob) await local.set(EXTRA_PREFIX + extra.fileId, blob);
      list.unshift({ fileId: extra.fileId, version: extra.version, bytes: blob?.size ?? extra.size ?? 0 });
      let sum = 0;
      const stays = list.filter((k, i) => (sum += k.bytes) <= MOST_KEPT || i === 0);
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
      const pieces: Uint8Array<ArrayBuffer>[] = [];
      try {
        const size = extra.size ?? Number((await drive.getFile(extra.fileId)).size ?? 0);
        for (let at = 0; at < size; at += PIECE) {
          pieces.push(new Uint8Array(await drive.readRange(extra.fileId, at, Math.min(PIECE, size - at), signal)));
          onProgress?.(Math.min(1, (at + PIECE) / size));
        }
      } catch {
        signal.throwIfAborted();
        throw new ExtraError('offline');
      }
      const type = pieces[0] ? typeOf(pieces[0], extra.kind) : null;
      if (!type) throw new ExtraError('damaged');
      const blob = new Blob(pieces, { type });
      keep(extra, blob);
      return blob;
    },
  };
}
