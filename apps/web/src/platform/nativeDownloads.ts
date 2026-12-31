/**
 * Plan 3.2: downloads that a native part makes, on Android also with Bard closed, and on Windows (plan 2.2). It holds
 * all that is known of them; this is what the screens see of it. On Android it hears of a change only while Bard is on
 * the screen, so it asks for everything whenever Bard is back.
 */
import { get } from 'svelte/store';
import type { Book, EpubFile, Part } from '../core/types';
import { library } from '../ui/stores/app';
import { downloadOnWifiOnly } from '../ui/stores/playerPrefs';
import type { DownloadStatus, Downloads } from './types';
import { inTime } from '../core/drive/timeLimit';
import type { BardPlugin, DownloadedPart, NativeDownload } from './capacitor/bridge';
import type { NativeLink } from './capacitor/nativeLink';

type Calls = Pick<BardPlugin, 'download' | 'cancelDownload' | 'removeDownload' | 'downloads' | 'setDownloads'>;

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

const downloadedPart = ({ fileId, size, md5, modifiedTime }: Part | EpubFile): DownloadedPart => ({
  fileId, size, md5: md5 ?? null, modified: modifiedTime ?? null,
});

/** Of an ebook the EPUB, narration and all. */
const filesOf = (book: Book): Array<Part | EpubFile> => (book.epub ? [book.epub] : book.parts);

/** Whether Drive has another file under this id now. One that was only touched has the same md5. */
const isOther = (now: Part | EpubFile, was: DownloadedPart | undefined): boolean =>
  !!was &&
  !('sizeUnknown' in now && now.sizeUnknown) &&
  (now.size !== was.size ||
    (now.md5 && was.md5 ? now.md5 !== was.md5 : !!now.modifiedTime && !!was.modified && now.modifiedTime !== was.modified));

export class NativeDownloads implements Downloads {
  readonly available = true;
  readonly narration = true;
  private readonly statuses = new Map<string, DownloadStatus>();
  /** The files of each whole book, and of those asked for from this page. */
  private readonly files = new Map<string, ReadonlyMap<string, DownloadedPart>>();
  private readonly subscribers = new Set<(bookId: string, s: DownloadStatus) => void>();
  /** For each `hydrate` that waits for its answer, what was told of meanwhile: that is newer. */
  private readonly waiting = new Set<Set<string>>();
  private wifiOnly = true;
  /** `wifiOnly` as the native part has it. */
  private told: boolean | null = null;

  constructor(
    private readonly plugin: Calls,
    link: Pick<NativeLink, 'on'>,
  ) {
    link.on('download', (e) => {
      for (const heard of this.waiting) heard.add(e.bookId);
      this.put(e.bookId, statusOf(e));
      // Asked for by an earlier page: this one doesn't know its files.
      if (e.state === 'done' && !this.files.has(e.bookId)) this.askAgain();
    });
    link.on('screen', ({ shown }) => {
      if (!shown) return;
      this.askAgain();
      this.tellNetwork();
    });
    library.subscribe(() => this.loadReplaced());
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

  async download(book: Book, { byItself }: { byItself?: boolean } = {}): Promise<void> {
    const files = filesOf(book);
    if (files.some((p) => ('sizeUnknown' in p && p.sizeUnknown) || (book.epub && !p.size))) {
      const message = 'The size of a file is not known yet';
      this.put(book.id, { state: 'error', message });
      throw new Error(message);
    }
    this.files.set(book.id, new Map(files.map((p) => [p.fileId, downloadedPart(p)])));
    try {
      await this.plugin.download({
        bookId: book.id,
        title: book.title,
        ...(byItself ? { byItself } : {}),
        parts: files.map((p) => ({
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
    const heard = new Set<string>();
    this.waiting.add(heard);
    const { whole, loading } = await inTime(() => this.plugin.downloads(), ANSWER_MS).finally(() => this.waiting.delete(heard));
    const now = new Map<string, DownloadStatus>();
    for (const { bookId, parts, bytes } of whole) {
      now.set(bookId, { state: 'done', bytes });
      this.files.set(bookId, new Map(parts.map((p) => [p.fileId, p])));
    }
    for (const d of loading) now.set(d.bookId, statusOf(d));
    for (const [bookId, s] of this.statuses) if (!now.has(bookId) && s.state !== 'none') now.set(bookId, NONE);
    for (const [bookId, s] of now) if (!heard.has(bookId)) this.put(bookId, s);
    this.loadReplaced();
  }

  /**
   * A downloaded book of which Drive has another file by now is loaded again, and streams meanwhile. The old one
   * can be shorter: played to its end, it would say that the listener finished the book.
   */
  private loadReplaced(): void {
    const { books } = get(library);
    for (const [bookId, had] of this.files) {
      const book = books[bookId];
      if (!book || !this.isDownloaded(bookId) || !filesOf(book).some((p) => isOther(p, had.get(p.fileId)))) continue;
      void this.download(book).catch(() => {});
    }
  }

  async usage(): Promise<{ perBook: Record<string, number>; totalBytes: number; quotaBytes: number | null }> {
    const { whole, loading, freeBytes } = await inTime(() => this.plugin.downloads(), ANSWER_MS);
    const totalBytes = whole.reduce((n, w) => n + w.bytes, 0) + loading.reduce((n, d) => n + (d.done ?? 0), 0);
    return {
      perBook: Object.fromEntries(whole.map((w) => [w.bookId, w.bytes])),
      totalBytes,
      quotaBytes: totalBytes + freeBytes,
    };
  }
}
