/**
 * Cover cache (plan Task 9 + Addendum A8).
 *
 * Covers are cached as Blobs under the KeyValueStore key `cover/<bookId>`
 * (IndexedDB stores Blobs natively). Fill order in `getCover`: local cache →
 * sidecar cover file read through Drive → embedded art previously uploaded to
 * appDataFolder. `AppDataStore` carries text, so uploaded covers ride as
 * base64; `storeEmbedded` uploads once per probe so other devices skip
 * probing entirely (A8).
 */
import type { DriveClient } from '../drive/driveClient';
import type { AppDataStore } from '../sync/syncEngine';
import type { KeyValueStore } from '../../platform/types';
import type { IndexEntry } from './index';

export const COVER_KEY_PREFIX = 'cover/';
/** The shapes and edge colours of the covers on this device, in one record. */
export const COVER_LOOKS_KEY = 'cover-looks';
export const COVER_APPDATA_PREFIX = 'covers/';

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
};

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

export function extForMime(mime: string): string {
  return EXT_BY_MIME[mime.toLowerCase()] ?? 'img';
}

/** What an image is by its first bytes, of the kinds above; null for anything else, also an encrypted one. */
export function imageMime(bytes: Uint8Array): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (/^RIFF.{4}WEBP$/s.test(head)) return 'image/webp';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  return head.startsWith('BM') ? 'image/bmp' : null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export class CoverCache {
  constructor(
    private readonly drive: DriveClient,
    private readonly remote: AppDataStore,
    private readonly local: KeyValueStore,
  ) {}

  /**
   * A8: store probe-found cover bytes — cache locally and upload once to
   * appDataFolder as `covers/<bookId>.<ext>`. Returns the appData file name
   * for `IndexEntry.coverAppDataName`.
   */
  async storeEmbedded(bookId: string, mime: string, data: Uint8Array): Promise<string> {
    const name = `${COVER_APPDATA_PREFIX}${bookId}.${extForMime(mime)}`;
    await this.remote.put(name, bytesToBase64(data));
    // Uploaded is what counts; a copy that can't be kept here is fetched again.
    await this.local.set(this.key(bookId), new Blob([new Uint8Array(data)], { type: mime })).catch(() => {});
    return name;
  }

  /** The original cover as this device keeps it, without asking Drive; null when it has none. */
  async kept(bookId: string): Promise<Blob | null> {
    return (await this.local.get<Blob>(this.key(bookId))) ?? null;
  }

  /** The cover Blob for an entry (cache → sidecar file → uploaded art), or null. */
  async getCover(entry: IndexEntry): Promise<Blob | null> {
    const key = this.key(entry.bookId);
    const cached = await this.kept(entry.bookId);
    if (cached) return cached;

    if (entry.coverFileId) {
      try {
        const node = await this.drive.getFile(entry.coverFileId);
        const size = Number(node.size ?? 0);
        if (Number.isFinite(size) && size > 0) {
          const bytes = await this.drive.readRange(entry.coverFileId, 0, size);
          const blob = new Blob([new Uint8Array(bytes)], { type: node.mimeType || 'image/jpeg' });
          await this.local.set(key, blob);
          return blob;
        }
      } catch {
        // Sidecar cover unreadable — fall through to the uploaded art.
      }
    }

    if (entry.coverAppDataName) {
      try {
        const file = await this.remote.get(entry.coverAppDataName);
        if (file) {
          const name = entry.coverAppDataName;
          const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
          const blob = new Blob([base64ToBytes(file.text)], { type: MIME_BY_EXT[ext] ?? 'image/jpeg' });
          await this.local.set(key, blob);
          return blob;
        }
      } catch {
        // Uploaded art missing — no cover.
      }
    }

    return null;
  }

  /** A8: object URL for the cached cover Blob (Media Session artwork uses the same). */
  async getCoverUrl(bookId: string): Promise<string | null> {
    const blob = await this.kept(bookId);
    return blob ? URL.createObjectURL(blob) : null;
  }

  private key(bookId: string): string {
    return `${COVER_KEY_PREFIX}${bookId}`;
  }
}