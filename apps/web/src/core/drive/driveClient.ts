/**
 * Drive client (plan Task 4 + Addendum A3).
 *
 * Global constraints honoured here:
 * - The access token is only ever sent as an `Authorization` header, never in a URL.
 * - Audio detection happens elsewhere (by extension, Task 2); this client never
 *   inspects `mimeType` to classify audio.
 *
 * Behaviour:
 * - 401 → one silent forced refresh (`getToken(true)`) and one retry; a second
 *   consecutive 401 throws `AuthExpiredError` (Review Focus 1).
 * - 403 with `error.errors[0].reason` `rateLimitExceeded`/`userRateLimitExceeded`
 *   (or `error.status === 'RESOURCE_EXHAUSTED'`, or the top-level `reason`) and
 *   429 → exponential backoff, base 1000 ms × 2^n plus 0–250 ms jitter, capped
 *   at 32 s; gives up after 6 attempts with `RateLimitError` (Review Focus 4,
 *   plan 1.1 Task 1 finding #23 — Drive v3 nests the reason under `errors[0]`).
 * - changes.list paging always sends `pageToken`; a 400/404 (or 410) mentioning
 *   the page token raises `SyncTokenGoneError` so the scanner falls back to a
 *   full scan (plan 1.1 Task 1 finding #3 — Drive v3 has no `syncToken`).
 * - Reads of metadata and small texts are given up after a minute per attempt (`inTime`).
 */
import { timeOf } from '../sync/records';
import type { DriveNode } from '../types';
import { inTime } from './timeLimit';

export interface TokenProvider {
  getToken(forceRefresh?: boolean): Promise<string>;
}

export class DriveApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Drive's own word for a refusal (403). */
    readonly reason?: string,
  ) {
    super(message);
    this.name = 'DriveApiError';
  }
}

export class AuthExpiredError extends Error {
  constructor(message = 'Google session expired; sign in again') {
    super(message);
    this.name = 'AuthExpiredError';
  }
}

export class RateLimitError extends Error {
  constructor(
    readonly status: number,
    message = 'Drive rate limit not recovered',
  ) {
    super(message);
    this.name = 'RateLimitError';
  }
}

/**
 * Plan 1.2 Task 7 (m8): a byte-range read that wasn't honoured (no 206, or
 * more bytes than asked). Retryable: callers keep their state and try again.
 */
export class RangeNotHonouredError extends Error {
  constructor(message = 'Drive did not honour the byte range') {
    super(message);
    this.name = 'RangeNotHonouredError';
  }
}

/** Plan 3.1: something else may write now (the native part of the Android app). Nothing was sent; try later. */
export class WriteHeldBackError extends Error {
  constructor() {
    super('Writing is held back');
    this.name = 'WriteHeldBackError';
  }
}

export class SyncTokenGoneError extends Error {
  constructor(message = 'Drive sync token is no longer valid; a full rescan is required') {
    super(message);
    this.name = 'SyncTokenGoneError';
  }
}

const FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const CHANGES_URL = 'https://www.googleapis.com/drive/v3/changes';
/** A3: every file request includes `trashed` in its fields. */
const FILE_FIELDS =
  'id,name,mimeType,size,md5Checksum,modifiedTime,createdTime,parents,trashed,ownedByMe,shortcutDetails(targetId,targetMimeType)';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
/** Plan 1.2 Task 7 (m9): server errors back off like rate limits. */
const RETRY_5XX = new Set([500, 502, 503, 504]);
const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 32_000;
const MAX_ATTEMPTS = 6;
const JITTER_MAX_MS = 250;
const FOLDER_MIME = 'application/vnd.google-apps.folder';

interface RawFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  modifiedTime: string;
  createdTime?: string;
  parents?: string[];
  trashed?: boolean;
  ownedByMe?: boolean;
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
}

type RawFound = Pick<RawFile, 'id' | 'name' | 'mimeType' | 'size' | 'trashed' | 'ownedByMe'> & { isAppAuthorized?: boolean };
const FOUND_FIELDS = 'id,name,mimeType,size,trashed,ownedByMe,isAppAuthorized';

/** A file as it is asked about before it goes to the trash. */
export interface FoundFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  isFolder: boolean;
  isShortcut: boolean;
  isOfOthers: boolean;
  /** Bard added it, on any device: only such ones may Bard change. */
  isAdded: boolean;
}

const toFound = ({ id, name, mimeType, size, ownedByMe, isAppAuthorized }: RawFound): FoundFile => ({
  id, name, mimeType, size: Number(size ?? 0), isFolder: mimeType === FOLDER_MIME, isShortcut: mimeType === SHORTCUT_MIME,
  isOfOthers: ownedByMe === false, isAdded: isAppAuthorized === true,
});

interface RawChange {
  fileId: string;
  removed?: boolean;
  file?: RawFile;
}

interface SendOptions {
  /** Asked before every attempt. */
  mayWrite?: () => Promise<boolean>;
  /** Each attempt comes whole, or is given up after a minute. */
  limited?: boolean;
}

interface AppFileEntry {
  fileId: string;
  modifiedTime?: string;
}

/** A file in Bard's own folder, as it is listed. */
interface ListedFile {
  id: string;
  name: string;
  modifiedTime: string;
}

/**
 * Plan 3.1: Drive allows two files of one name, as when two devices store a new book at once. Every device must then
 * use the same one: the one written last (without a time: the oldest), and of equal ones that with the later id. As
 * in AppFiles.kt.
 */
function byAge(a: ListedFile, b: ListedFile): number {
  return timeOf(a.modifiedTime) - timeOf(b.modifiedTime) || (a.id < b.id ? -1 : 1);
}

function toNode(raw: RawFile): DriveNode {
  // Plan 1.2 Task 7 (owner report): a shortcut stands for its target. The
  // node takes the target's id and type (so it is scanned, played and
  // matched in the changes feed as the target) and keeps the shortcut's own
  // id, name and parent.
  const target = raw.mimeType === SHORTCUT_MIME ? raw.shortcutDetails : undefined;
  if (target?.targetId && target.targetMimeType) {
    return {
      id: target.targetId,
      shortcutId: raw.id,
      name: raw.name,
      mimeType: target.targetMimeType,
      isFolder: target.targetMimeType === FOLDER_MIME,
      modifiedTime: raw.modifiedTime,
      ...(raw.createdTime ? { createdTime: raw.createdTime } : {}),
      parentId: raw.parents?.[0] ?? null,
      trashed: raw.trashed,
    };
  }
  return {
    id: raw.id,
    name: raw.name,
    mimeType: raw.mimeType,
    isFolder: raw.mimeType === FOLDER_MIME,
    size: raw.size,
    md5: raw.md5Checksum,
    modifiedTime: raw.modifiedTime,
    ...(raw.createdTime ? { createdTime: raw.createdTime } : {}),
    parentId: raw.parents?.[0] ?? null,
    trashed: raw.trashed,
    ...(raw.ownedByMe === false ? { ownedByMe: false as const } : {}),
  };
}

const isRateLimited = (status: number, reason: string | undefined): boolean =>
  status === 429 || reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded';

/** A piece of a file that takes longer is asked about, and sent again if it didn't come. */
const PIECE_LIMIT_MS = 180_000;

/** `at`: so many bytes are there; `file` once all are. */
export type Sent = { at: number } | { file: DriveNode };

export class DriveClient {
  private readonly tokens: TokenProvider;
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  /** A3: in-memory name → file map, filled by list/get/put; looked up by put/delete. */
  private readonly appFiles = new Map<string, AppFileEntry>();

  constructor(
    tokens: TokenProvider,
    fetchFn: typeof fetch = fetch,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    this.tokens = tokens;
    // Wrapped so fetch is never called as a method of this object: native
    // window.fetch throws "Illegal invocation" when `this` isn't the window.
    this.fetchFn = (input, init) => fetchFn(input, init);
    this.sleep = sleep;
  }

  // ---------------------------------------------------------------- library

  /** All pages of a folder's non-trashed children. */
  listChildren(folderId: string): Promise<DriveNode[]> {
    return this.listFiles(`'${folderId}' in parents and trashed=false`);
  }

  /** Plan 4.1: the folders that others share with this account. */
  listSharedFolders(): Promise<DriveNode[]> {
    return this.listFiles(`sharedWithMe=true and mimeType='${FOLDER_MIME}' and trashed=false`);
  }

  /** Plan 4.4: folders of this name, wherever they are. */
  findFolders(name: string): Promise<DriveNode[]> {
    return this.listFiles(`name='${name.replace(/[\\']/g, '\\$&')}' and mimeType='${FOLDER_MIME}' and trashed=false`);
  }

  private async listFiles(q: string): Promise<DriveNode[]> {
    const nodes: DriveNode[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        pageSize: '1000',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.json<{ files?: RawFile[]; nextPageToken?: string }>(`${FILES_URL}?${params}`);
      for (const raw of page.files ?? []) nodes.push(toNode(raw));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return nodes;
  }

  async getFile(id: string): Promise<DriveNode> {
    const raw = await this.json<RawFile>(`${FILES_URL}/${id}?fields=${FILE_FIELDS}`);
    return toNode(raw);
  }

  /** Plan 4.2: whether Drive answers now. One small request without second tries, as somebody waits for it. */
  async reachable(signal: AbortSignal): Promise<boolean> {
    try {
      const res = await this.send(`${FILES_URL}/root?fields=id`, { signal }, {});
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Byte-range read; the token rides in the Authorization header, never the URL. */
  async readRange(id: string, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.request(`${FILES_URL}/${id}?alt=media`, {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      ...(signal && { signal }),
    });
    // m8: a 200 is the whole file, and more bytes than asked is a different
    // range; writing either at `offset` would corrupt the copy.
    if (res.status !== 206) throw new RangeNotHonouredError(`Drive ignored the byte range (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > length) throw new RangeNotHonouredError('Drive returned more than the byte range');
    return bytes;
  }

  async readText(id: string): Promise<string> {
    const res = await this.request(`${FILES_URL}/${id}?alt=media`, undefined, { limited: true });
    return res.text();
  }

  // ---------------------------------------------------------------- changes

  async getStartPageToken(): Promise<string> {
    const res = await this.json<{ startPageToken: string }>(`${CHANGES_URL}/startPageToken`);
    return res.startPageToken;
  }

  /**
   * Follows `nextPageToken` internally until a response carries
   * `newStartPageToken` (A3) and returns the merged changes.
   */
  async listChanges(pageToken: string): Promise<{
    changes: Array<{ fileId: string; removed: boolean; file?: DriveNode }>;
    newStartPageToken: string;
  }> {
    const changes: Array<{ fileId: string; removed: boolean; file?: DriveNode }> = [];
    let token = pageToken;
    let newStartPageToken = '';
    for (;;) {
      const params = new URLSearchParams({
        pageSize: '1000',
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
      });
      // Drive v3 requires `pageToken` on every call — the stored token first,
      // then `nextPageToken`; there is no `syncToken` (finding #3).
      params.set('pageToken', token);
      const page = await this.json<{
        changes?: RawChange[];
        nextPageToken?: string;
        newStartPageToken?: string;
      }>(`${CHANGES_URL}?${params}`);
      for (const c of page.changes ?? []) {
        const entry: { fileId: string; removed: boolean; file?: DriveNode } = {
          fileId: c.fileId,
          removed: c.removed === true,
        };
        if (c.file) entry.file = toNode(c.file);
        changes.push(entry);
      }
      if (page.newStartPageToken) newStartPageToken = page.newStartPageToken;
      const next = page.nextPageToken;
      if (!next) break;
      token = next;
    }
    return { changes, newStartPageToken };
  }

  // ---------------------------------------------- new files, with `drive.file`

  /** Whether Drive lets Bard put files into this folder. Only after the listener has allowed it at all. */
  async mayAddTo(folderId: string): Promise<boolean> {
    const { capabilities, trashed } = await this.json<{ capabilities?: { canAddChildren?: boolean }; trashed?: boolean }>(
      `${FILES_URL}/${folderId}?fields=trashed,capabilities/canAddChildren`,
    );
    return !trashed && capabilities?.canAddChildren === true;
  }

  async createFolder(name: string, parentId: string): Promise<string> {
    const res = await this.request(`${FILES_URL}?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    return ((await res.json()) as { id: string }).id;
  }

  /** Begins a new file, which is in Drive once all its pieces are. Resolves with where they go, which holds no token. */
  async startUpload(file: { name: string; parentId: string; size: number; mimeType: string }): Promise<string> {
    const res = await this.request(`${UPLOAD_URL}?uploadType=resumable&fields=${FILE_FIELDS}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': file.mimeType,
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify({ name: file.name, parents: [file.parentId], mimeType: file.mimeType }),
    });
    const where = res.headers.get('Location');
    if (!where?.startsWith(`${UPLOAD_URL}?`)) throw new DriveApiError(res.status, 'Drive named no address for the upload');
    return where;
  }

  /** `piece`: the bytes from `at` on, a multiple of 256 KiB but for the last. Without one it only asks what is there. */
  async sendPiece(where: string, size: number, piece: { at: number; bytes: Blob } | null, signal: AbortSignal): Promise<Sent> {
    const range = piece ? `${piece.at}-${piece.at + piece.bytes.size - 1}` : '*';
    const send = (): Promise<Response> =>
      inTime(async (late) => {
        const stop = new AbortController();
        for (const s of [late, signal]) {
          if (s.aborted) stop.abort();
          s.addEventListener('abort', () => stop.abort(), { once: true });
        }
        const init = { method: 'PUT', headers: { 'Content-Range': `bytes ${range}/${size}` }, signal: stop.signal, ...(piece && { body: piece.bytes }) };
        const res = await this.send(where, init, {});
        return new Response(await res.arrayBuffer(), { status: res.status, headers: res.headers });
      }, PIECE_LIMIT_MS);
    let res = await send();
    if (res.status === 401) {
      await this.tokens.getToken(true);
      res = await send();
      if (res.status === 401) throw new AuthExpiredError();
    }
    // "Go on from here", which says what it has.
    if (res.status === 308) return { at: Number(/-(\d+)$/.exec(res.headers.get('Range') ?? '')?.[1] ?? -1) + 1 };
    if (!res.ok) throw new DriveApiError(res.status, `Drive took no piece (${res.status})`, await this.reasonOf(res));
    return { file: toNode((await res.json()) as RawFile) };
  }

  // ------------------------------------------------------- into the trash

  /** Null: it isn't there, or not any more. */
  async lookAt(id: string): Promise<FoundFile | null> {
    try {
      const raw = await this.json<RawFound>(`${FILES_URL}/${id}?fields=${FOUND_FIELDS}`);
      return raw.trashed ? null : toFound(raw);
    } catch (e) {
      if (e instanceof DriveApiError && e.status === 404) return null;
      throw e;
    }
  }

  /** What lies right in a folder. Shortcuts stay what they are. */
  async lookInto(folderId: string): Promise<FoundFile[]> {
    const found: FoundFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q: `'${folderId}' in parents and trashed=false`, fields: `nextPageToken,files(${FOUND_FIELDS})`, pageSize: '1000' });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.json<{ files?: RawFound[]; nextPageToken?: string }>(`${FILES_URL}?${params}`);
      found.push(...(page.files ?? []).map(toFound));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return found;
  }

  /** Into the trash, where the listener can get it back, and out of it. Drive refuses it for what Bard didn't add. */
  async setTrashed(id: string, trashed: boolean): Promise<void> {
    await this.request(`${FILES_URL}/${id}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed }),
    });
  }

  // ------------------------------------------------------------- app folder

  /**
   * `version` is the file's modifiedTime (plan Task 4). Plan 1.2 Task 7 (m5):
   * the content is read first, then the metadata; if `modifiedTime` moved
   * since the version known before the read, the pair may not match, so it
   * reads once more. m4: a 404 on a cached id re-lists once.
   */
  async appDataGet(name: string): Promise<{ text: string; version: string } | null> {
    return this.withRelist(name, async (entry) => {
      if (!entry) return null;
      let before = entry.modifiedTime;
      for (let attempt = 0; ; attempt++) {
        const text = await this.readText(entry.fileId);
        const meta = await this.json<RawFile>(`${FILES_URL}/${entry.fileId}?fields=${FILE_FIELDS}`);
        this.appFiles.set(name, { fileId: entry.fileId, modifiedTime: meta.modifiedTime });
        if (before === undefined || before === meta.modifiedTime || attempt >= 1) {
          return { text, version: meta.modifiedTime };
        }
        before = meta.modifiedTime;
      }
    });
  }

  /**
   * Creates (POST multipart into appDataFolder) or updates (PATCH) an app file.
   * `mayWrite` is asked before every attempt, as they can be a minute apart; a
   * no throws `WriteHeldBackError`.
   */
  async appDataPut(name: string, text: string, mayWrite?: () => Promise<boolean>): Promise<{ version: string }> {
    return this.withRelist(name, (entry) => this.putEntry(name, text, entry, mayWrite));
  }

  private async putEntry(
    name: string,
    text: string,
    entry: AppFileEntry | undefined,
    mayWrite: (() => Promise<boolean>) | undefined,
  ): Promise<{ version: string }> {
    if (entry) {
      const res = await this.request(`${UPLOAD_URL}/${entry.fileId}?uploadType=media&fields=id,modifiedTime`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: text,
      }, { mayWrite });
      const meta = (await res.json()) as { id: string; modifiedTime: string };
      this.appFiles.set(name, { fileId: meta.id ?? entry.fileId, modifiedTime: meta.modifiedTime });
      return { version: meta.modifiedTime };
    }
    const boundary = `bard-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
    const metadata = JSON.stringify({ name, parents: ['appDataFolder'] });
    const body =
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${text}\r\n` +
      `--${boundary}--`;
    const res = await this.request(`${UPLOAD_URL}?uploadType=multipart&fields=id,modifiedTime`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    }, { mayWrite });
    const meta = (await res.json()) as { id: string; modifiedTime: string };
    this.appFiles.set(name, { fileId: meta.id, modifiedTime: meta.modifiedTime });
    return { version: meta.modifiedTime };
  }

  /**
   * Lists the whole app folder (A3) and filters by `name.startsWith(prefix)` on
   * the client, because Drive's `contains` only matches token prefixes. Each
   * name comes once: of several files of one name the newest counts.
   */
  async appDataList(prefix: string): Promise<Array<{ name: string; version: string }>> {
    return this.newestOf(await this.listAppFolder(), prefix);
  }

  private newestOf(files: ListedFile[], prefix: string): Array<{ name: string; version: string }> {
    const newest = new Map<string, ListedFile>();
    for (const f of files) {
      const other = newest.get(f.name);
      if (!other || byAge(f, other) > 0) newest.set(f.name, f);
    }
    for (const f of newest.values()) this.appFiles.set(f.name, { fileId: f.id, modifiedTime: f.modifiedTime });
    return [...newest.values()]
      .filter((f) => f.name.startsWith(prefix))
      .map((f) => ({ name: f.name, version: f.modifiedTime }));
  }

  /**
   * As `appDataList`, for what is looked at again and again: Drive itself leaves the other files out. `prefix` has to be
   * a whole word, or the start of one, as Drive looks for those.
   */
  async appDataFind(prefix: string): Promise<Array<{ name: string; version: string }>> {
    return this.newestOf(await this.listAppFolder(`name contains '${prefix}'`), prefix);
  }

  /** Every file in the app folder, all pages. */
  private async listAppFolder(q?: string): Promise<ListedFile[]> {
    const out: ListedFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        spaces: 'appDataFolder',
        pageSize: '1000',
        fields: 'nextPageToken,files(id,name,modifiedTime)',
        ...(q ? { q } : {}),
      });
      if (pageToken) params.set('pageToken', pageToken);
      const page = await this.json<{ files?: ListedFile[]; nextPageToken?: string }>(`${FILES_URL}?${params}`);
      out.push(...(page.files ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  /**
   * Deletes every file of this name, or it would be back with the next listing;
   * with `version` only the one that still has it. The newest goes last: should
   * this fail halfway, no older one takes its place. Without `version` also the
   * file known here, should the listing not show it yet.
   * A3: only files whose parent is `appDataFolder` can be deleted — the ids
   * come from a listing of that folder, or from a file created in it.
   */
  async appDataDelete(name: string, version?: string): Promise<void> {
    const files = (await this.listAppFolder()).filter(
      (f) => f.name === name && (version === undefined || f.modifiedTime === version),
    );
    const known = version === undefined ? this.appFiles.get(name) : undefined;
    if (known && !files.some((f) => f.id === known.fileId)) {
      files.push({ id: known.fileId, name, modifiedTime: known.modifiedTime ?? '' });
    }
    for (const { id } of files.sort(byAge)) {
      try {
        await this.request(`${FILES_URL}/${id}`, { method: 'DELETE' });
      } catch (err) {
        if (!(err instanceof DriveApiError && err.status === 404)) throw err; // else it is gone already
      }
      if (this.appFiles.get(name)?.fileId === id) this.appFiles.delete(name);
    }
  }

  /**
   * Plan 1.2 Task 7 (m4): an app-file id from the cache may have been
   * deleted (Forget on another device). A 404 drops the cache entry,
   * re-lists the app folder once and retries with what is there now.
   */
  private async withRelist<T>(name: string, op: (entry: AppFileEntry | undefined) => Promise<T>): Promise<T> {
    const entry = await this.resolveAppFile(name);
    try {
      return await op(entry);
    } catch (err) {
      if (!(entry && err instanceof DriveApiError && err.status === 404)) throw err;
      this.appFiles.delete(name);
      await this.appDataList('');
      return op(this.appFiles.get(name));
    }
  }

  // ---------------------------------------------------------------- plumbing

  /** A3: in-memory name → file lookup; lists the app folder on a miss. */
  private async resolveAppFile(name: string): Promise<AppFileEntry | undefined> {
    const cached = this.appFiles.get(name);
    if (cached) return cached;
    await this.appDataList('');
    return this.appFiles.get(name);
  }

  private async send(url: string, init: RequestInit | undefined, { mayWrite, limited }: SendOptions): Promise<Response> {
    const token = await this.tokens.getToken();
    if (mayWrite && !(await mayWrite())) throw new WriteHeldBackError();
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${token}`);
    if (!limited) return this.fetchFn(url, { ...init, headers });
    return inTime(async (signal) => {
      const res = await this.fetchFn(url, { ...init, headers, signal });
      const { status, statusText } = res;
      return new Response(await res.arrayBuffer(), { status, statusText, headers: res.headers });
    });
  }

  /** Drive v3 nests the reason under error.errors[0] (finding #23); the top-level `reason` is kept for the older shape. */
  private async reasonOf(res: Response): Promise<string | undefined> {
    if (res.status !== 403) return undefined;
    try {
      const { error } = (await res.json()) as {
        error?: { reason?: string; status?: string; errors?: Array<{ reason?: string }> };
      };
      if (error?.status === 'RESOURCE_EXHAUSTED') return 'rateLimitExceeded';
      return error?.errors?.[0]?.reason ?? error?.reason;
    } catch {
      return undefined;
    }
  }

  private async request(url: string, init?: RequestInit, opts: SendOptions = {}): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let res = await this.send(url, init, opts);
      if (res.status === 401) {
        // Review Focus 1: one silent refresh and one retry; a second 401 is fatal.
        await this.tokens.getToken(true);
        res = await this.send(url, init, opts);
        if (res.status === 401) throw new AuthExpiredError();
      }
      if (res.status === 410) throw new SyncTokenGoneError();
      if ((res.status === 400 || res.status === 404) && url.startsWith(`${CHANGES_URL}?`)) {
        // Real Drive rejects a missing or stale pageToken with 400/404, not
        // 410 (finding #3). Only a body that mentions the page token maps to
        // SyncTokenGoneError; other 400/404s stay plain DriveApiError.
        const text = await res.text().catch(() => '');
        if (/page ?token/i.test(text)) throw new SyncTokenGoneError();
      }
      const reason = await this.reasonOf(res);
      if (RETRY_5XX.has(res.status) || isRateLimited(res.status, reason)) {
        if (RETRY_5XX.has(res.status) && attempt >= MAX_ATTEMPTS - 1) {
          throw new DriveApiError(res.status, `Drive request failed (${res.status}): ${url}`);
        }
        if (attempt >= MAX_ATTEMPTS - 1) throw new RateLimitError(res.status);
        const backoff = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt);
        const delay = Math.min(MAX_BACKOFF_MS, backoff + Math.floor(Math.random() * (JITTER_MAX_MS + 1)));
        await this.sleep(delay);
        continue;
      }
      if (!res.ok) throw new DriveApiError(res.status, `Drive request failed (${res.status}): ${url}`, reason);
      return res;
    }
  }

  /** Only for reading. */
  private async json<T>(url: string): Promise<T> {
    const res = await this.request(url, undefined, { limited: true });
    return (await res.json()) as T;
  }
}