/**
 * Plan 3.2: downloads on Android. The native part makes them, also with Bard closed, and holds all that is known of
 * them; this is what the screens see of it. It hears of a change only while Bard is on the screen, so it asks for
 * everything whenever Bard is back.
 */
import type { Book } from '../../core/types';
import { downloadOnWifiOnly } from '../../ui/stores/playerPrefs';
import type { DownloadStatus, Downloads } from '../types';
import type { BardPlugin, NativeDownload } from './bridge';
import { inTime, type NativeLink } from './nativeLink';

/** The start of Bard waits for the first answer, so not for ever. */
const ANSWER_MS = 5_000;

const NONE: DownloadStatus = { state: 'none' };

function statusOf({ state, done = 0, total = 0, waits, why }: NativeDownload): DownloadStatus {
  switch (state) {
    case 'downloading':
      return { state, bytesDone: done, bytesTotal: total, ...(waits ? { waits } : {}) };
    case 'done':
      return { state, bytes: total };
    case 'error':
      return { state, message: why ?? 'other', ...(why && why !== 'other' ? { why } : {}) };
    case 'none':
      return NONE;
  }
}

export class NativeDownloads implements Downloads {
  readonly available = true;
  private readonly statuses = new Map<string, DownloadStatus>();
  /** The files of each whole book, and of those asked for from this page. */
  private readonly files = new Map<string, ReadonlySet<string>>();
  private readonly subscribers = new Set<(bookId: string, s: DownloadStatus) => void>();
  private wifiOnly = true;
  /** `wifiOnly` as the native part has it. */
  private told: boolean | null = null;

  constructor(
    private readonly plugin: BardPlugin,
    link: NativeLink,
  ) {
    link.on('download', (e) => {
      this.put(e.bookId, statusOf(e));
      // Asked for by an earlier page: this one doesn't know its files.
      if (e.state === 'done' && !this.files.has(e.bookId)) this.askAgain();
    });
    link.on('screen', ({ shown }) => {
      if (!shown) return;
      this.askAgain();
      this.tellNetwork();
    });
    downloadOnWifiOnly.subscribe((on) => {
      this.wifiOnly = on;
      this.tellNetwork();
    });
  }

  /** Until it is stored there: again whenever Bard is back. */
  private tellNetwork(): void {
    const { wifiOnly } = this;
    if (this.told === wifiOnly) return;
    this.told = wifiOnly;
    this.plugin.setDownloads({ wifiOnly }).catch(() => (this.told = null));
  }

  private put(bookId: string, s: DownloadStatus): void {
    this.statuses.set(bookId, s);
    for (const fn of [...this.subscribers]) fn(bookId, s);
  }

  private askAgain(): void {
    void this.hydrate().catch(() => {});
  }

  async download(book: Book): Promise<void> {
    this.files.set(book.id, new Set(book.parts.map((p) => p.fileId)));
    try {
      await this.plugin.download({
        bookId: book.id,
        title: book.title,
        parts: book.parts.map((p) => ({
          fileId: p.fileId,
          size: p.size,
          ...(p.md5 ? { md5: p.md5 } : {}),
          ...(p.modifiedTime ? { modified: p.modifiedTime } : {}),
        })),
      });
    } catch (e) {
      this.put(book.id, { state: 'error', message: (e as { code?: string }).code ?? 'other' });
      throw e;
    }
  }

  cancel(bookId: string): void {
    void this.plugin.cancelDownload({ bookId }).catch(() => {});
  }

  remove(bookId: string): Promise<void> {
    return this.plugin.removeDownload({ bookId });
  }

  status(bookId: string): DownloadStatus {
    return this.statuses.get(bookId) ?? NONE;
  }

  subscribe(fn: (bookId: string, s: DownloadStatus) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  isDownloaded(bookId: string): boolean {
    return this.status(bookId).state === 'done';
  }

  hasPart(bookId: string, fileId: string): boolean {
    return this.isDownloaded(bookId) && (this.files.get(bookId)?.has(fileId) ?? false);
  }

  async hydrate(): Promise<void> {
    const { whole, loading } = await inTime(this.plugin.downloads(), ANSWER_MS);
    const now = new Map<string, DownloadStatus>();
    for (const { bookId, fileIds, bytes } of whole) {
      now.set(bookId, { state: 'done', bytes });
      this.files.set(bookId, new Set(fileIds));
    }
    for (const d of loading) now.set(d.bookId, statusOf(d));
    for (const [bookId, s] of this.statuses) if (!now.has(bookId) && s.state !== 'none') now.set(bookId, NONE);
    for (const [bookId, s] of now) this.put(bookId, s);
  }

  async usage(): Promise<{ perBook: Record<string, number>; totalBytes: number; quotaBytes: number | null }> {
    const { whole, loading, freeBytes } = await inTime(this.plugin.downloads(), ANSWER_MS);
    const totalBytes = whole.reduce((n, w) => n + w.bytes, 0) + loading.reduce((n, d) => n + (d.done ?? 0), 0);
    return {
      perBook: Object.fromEntries(whole.map((w) => [w.bookId, w.bytes])),
      totalBytes,
      quotaBytes: totalBytes + freeBytes,
    };
  }
}
