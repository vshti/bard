/**
 * In-memory Google Drive stand-in (plan 1.1 Task 0; moved to `src/dev` in
 * plan 1.2 Task 1 so demo mode can run the real app against it). Never
 * bundled in production: only `src/dev/demo.ts` imports it, behind
 * `import.meta.env.MODE === 'demo'`, and `build/fakeDriveServer.ts`, which
 * serves it over HTTP from the dev server of `--mode fake-drive`.
 *
 * Implements the subset of Drive v3 + the OAuth token endpoint that
 * `DriveClient` and `WebPkceAuth` actually call, exposed as one `fetch`
 * function so the real clients (not fakes) run against it:
 *
 * - `files.list` — `'x' in parents` queries, folders with `sharedWithMe=true` or by name, `spaces=appDataFolder`, offset paging
 * - `files.get` — metadata, plus `alt=media` with an HTTP `Range` header
 * - `files.delete`
 * - uploads — `uploadType=multipart` create into appDataFolder,
 *   `uploadType=media` PATCH replace, and `uploadType=resumable` into My Drive, piece by piece
 * - new folders, and trashing what Bard has made: as `drive.file` allows. Anything else in My Drive is refused.
 * - `changes.getStartPageToken` / `changes.list` — `pageToken` is required;
 *   anything else (including `syncToken`) gets 400 `Required parameter:
 *   pageToken`, which is what real Drive answers. Unknown tokens get 404.
 *   There is no 410: Drive never answers that here (finding #3/#23).
 * - token endpoint — `authorization_code` and `refresh_token` grants.
 *
 * Global-constraint enforcement: any request URL carrying an issued token
 * throws, and `checkAuthUrl` rejects auth URLs whose `scope` is not the exact
 * full-URI pair (`drive.readonly drive.appdata` shorthand is not enough).
 *
 * Audio content is synthetic: `.mp3` fixture files carry deterministic CBR
 * frames whose byte length equals their declared size, so probing them
 * yields a real duration; m4b fixtures keep their huge declared sizes with
 * no bytes, so probes fall back to the spec's size-based duration estimates
 * (flagged `durationEstimated`). Range reads of unseeded files return zero
 * bytes, never the full multi-hundred-MB size. Sidecars and appData records
 * carry their real text; seed explicit `bytes`/`text` via `addFile` when a
 * test needs real content.
 *
 * The changes log records My Drive mutations only (what the library scanner
 * watches); appDataFolder writes are never logged, because `listChanges`
 * queries My Drive and sync records must not masquerade as library changes.
 * PKCE verifiers are accepted without validation — the fake Google does not
 * implement the code exchange's verifier check.
 */
import type { DriveNode } from '../../src/core/types';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILES_PATH = '/drive/v3/files';
const UPLOAD_PATH = '/upload/drive/v3/files';
/** Refuse unbounded media reads above this size unless explicit bytes exist. */
const MAX_UNRANGED_BYTES = 32 * 1024 * 1024;

/** Global Constraints: exactly these two full-URI scopes, space-separated. */
export const REQUIRED_SCOPES =
  'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.appdata';

/** With the one asked for once the listener wants to add books. */
export const ADD_SCOPES = `${REQUIRED_SCOPES} https://www.googleapis.com/auth/drive.file`;

/** One file in the fake Drive (folders, My Drive files and appData files). */
export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  /** Drive returns `size` as a string; folders carry none. */
  size: string;
  modifiedTime: string;
  createdTime?: string;
  parents: string[];
  trashed: boolean;
  /** Someone else's, shared with this account; its `parents` are empty. */
  sharedWithMe?: boolean;
  md5?: string;
  /** Explicit bytes served by media reads (tests seed these). */
  bytes?: Uint8Array;
  /** Set on a shortcut, which has no size of its own (`size: ''`). */
  shortcutDetails?: { targetId: string; targetMimeType: string };
  /** Text content for sidecars and appData records. */
  text?: string;
}

interface ChangeEntry {
  fileId: string;
  removed: boolean;
  /** Snapshot taken after the mutation; absent for deletions. */
  file?: FakeFile;
}

/** Deterministic timestamps so ordering never depends on wall clocks. */
const BASE_TIME_MS = Date.UTC(2026, 0, 1);

/** The real id FakeDrive reports for the `root` alias (My Drive). */
export const MY_DRIVE_ID = 'f-my-drive';

export class FakeDrive {
  private readonly files = new Map<string, FakeFile>();
  /** Changes log plus page-token → log-position map. */
  private readonly log: ChangeEntry[] = [];
  private readonly changeTokens = new Map<string, number>();
  /** Folders that take nothing from Bard, as one that someone shared to be looked at only. */
  readonly closed = new Set<string>();
  /** What came to My Drive through this API: only this may change. */
  private readonly ownFiles = new Set<string>();
  private readonly uploads = new Map<string, { name: string; mimeType: string; parentId: string; size: number; bytes: Uint8Array; fileId?: string }>();
  /** Bytes that still fit into My Drive. */
  room = Infinity;
  private readonly refreshTokens = new Set<string>();
  private readonly accessTokens = new Set<string>();
  private timeSeq = 0;
  private idSeq = 0;
  private tokenSeq = 0;
  /** Every request seen (after the token-in-URL check), for assertions. */
  readonly requests: Array<{ url: string; method: string }> = [];
  /** When true every request rejects like a dropped network (`TypeError: Failed to fetch`). */
  offline = false;
  /** Plan 1.2 Task 13: when set, the authorization-code grant fails with this OAuth error. */
  tokenError: string | null = null;
  /** The true time, where devices go by it (`core/link/meeting.ts`). */
  clock: (() => number) | null = null;
  /** Demo mode: delay every response by this many ms (0 = answer at once). */
  latencyMs = 0;

  /** `seed`: one or more trees to load (with real bytes per file id), or nothing for an empty Drive. */
  constructor(seed?: { tree: DriveNode | DriveNode[]; bytes?: ReadonlyMap<string, Uint8Array> }) {
    for (const tree of seed ? [seed.tree].flat() : []) this.seedNode(tree, null, seed!.bytes ?? new Map());
  }

  // ------------------------------------------------------------ seeding & mutations

  private seedNode(node: DriveNode, parentId: string | null, seedBytes: ReadonlyMap<string, Uint8Array>): void {
    const bytes = seedBytes.get(node.id);
    this.files.set(node.id, {
      id: node.id,
      name: node.name,
      mimeType: node.mimeType,
      size: node.isFolder ? '' : (node.size ?? ''),
      modifiedTime: node.modifiedTime,
      ...(node.createdTime ? { createdTime: node.createdTime } : {}),
      parents: parentId ? [parentId] : [],
      trashed: false,
      ...(bytes ? { bytes } : {}),
    });
    for (const child of node.children ?? []) this.seedNode(child, node.id, seedBytes);
  }

  private stamp(): string {
    this.timeSeq += 1;
    return new Date(this.clock?.() ?? BASE_TIME_MS + this.timeSeq * 1000).toISOString();
  }

  private nextId(prefix: string): string {
    this.idSeq += 1;
    return `f-${prefix}-${this.idSeq}`;
  }

  addFile(
    parentId: string,
    opts: {
      name: string;
      mimeType?: string;
      size?: number;
      text?: string;
      bytes?: Uint8Array;
      id?: string;
    },
  ): FakeFile {
    const bytes =
      opts.bytes ?? (opts.text !== undefined ? new TextEncoder().encode(opts.text) : undefined);
    const file: FakeFile = {
      id: opts.id ?? this.nextId('file'),
      name: opts.name,
      mimeType: opts.mimeType ?? 'application/octet-stream',
      size: String(opts.size ?? bytes?.length ?? 0),
      modifiedTime: this.stamp(),
      parents: [parentId],
      trashed: false,
      ...(bytes ? { bytes, text: opts.text } : opts.text !== undefined ? { text: opts.text } : {}),
    };
    this.files.set(file.id, file);
    return file;
  }

  addFolder(parentId: string, name: string, id?: string): FakeFile {
    const file: FakeFile = {
      id: id ?? this.nextId('folder'),
      name,
      mimeType: FOLDER_MIME,
      size: '',
      modifiedTime: this.stamp(),
      parents: [parentId],
      trashed: false,
    };
    this.files.set(file.id, file);
    return file;
  }

  moveFile(id: string, parentId: string): void {
    const file = this.files.get(id);
    if (!file) throw new Error(`FakeDrive: no such file: ${id}`);
    file.parents = [parentId];
    file.modifiedTime = this.stamp();
    this.record(id);
  }

  renameFile(id: string, name: string): void {
    const file = this.files.get(id);
    if (!file) throw new Error(`FakeDrive: no such file: ${id}`);
    file.name = name;
    file.modifiedTime = this.stamp();
    this.record(id);
  }

  trashFile(id: string): void {
    const file = this.files.get(id);
    if (!file) throw new Error(`FakeDrive: no such file: ${id}`);
    file.trashed = true;
    file.modifiedTime = this.stamp();
    this.record(id);
  }

  deleteFile(id: string): void {
    if (!this.files.delete(id)) throw new Error(`FakeDrive: no such file: ${id}`);
    this.record(id, true);
  }

  private record(fileId: string, removed = false): void {
    const file = this.files.get(fileId);
    this.log.push({ fileId, removed, file: removed || !file ? undefined : { ...file } });
  }

  // ------------------------------------------------------------ test helpers

  /** Raw record (trashed files included); undefined when the id is gone. */
  getFileRecord(id: string): FakeFile | undefined {
    return this.files.get(id);
  }

  /** Direct read of an appDataFolder file (test assertions); null when absent. */
  appData(name: string): { text: string; version: string } | null {
    for (const f of this.files.values()) {
      if (f.parents.includes('appDataFolder') && f.name === name && !f.trashed) {
        return { text: f.text ?? '', version: f.modifiedTime };
      }
    }
    return null;
  }

  /** The Drive id of an appDataFolder file (tests hold requests for it); null when absent. */
  appDataId(name: string): string | null {
    for (const f of this.files.values()) {
      if (f.parents.includes('appDataFolder') && f.name === name && !f.trashed) return f.id;
    }
    return null;
  }

  /**
   * Simulates another device updating an existing appDataFolder file (new
   * text, new version) while this device's app is running.
   */
  writeAppData(name: string, text: string): void {
    for (const f of this.files.values()) {
      if (f.parents.includes('appDataFolder') && f.name === name && !f.trashed) {
        f.text = text;
        f.bytes = new TextEncoder().encode(text);
        f.size = String(f.bytes.length);
        f.modifiedTime = this.stamp();
        return;
      }
    }
    throw new Error(`FakeDrive: no appData file ${name}`);
  }

  /**
   * Throws unless the auth URL requests exactly the two full-URI scopes, or with `add` the three.
   * Wire this into the sign-in test (plan 1.1 Task 1) — the Task 0 boot test
   * signs in through the still-shorthand SCOPES constant and must not trip it.
   */
  checkAuthUrl(url: string, add = false): void {
    const wanted = add ? ADD_SCOPES : REQUIRED_SCOPES;
    const scope = new URL(url).searchParams.get('scope');
    if (scope !== wanted) {
      throw new Error(
        `auth URL scope must be exactly the full URIs; got ${JSON.stringify(scope)}, want ${JSON.stringify(wanted)}`,
      );
    }
  }

  // ------------------------------------------------------------ fetch endpoint

  /** Completed responses so far (demo e2e: "did the page paint before Drive answered?"). */
  answered = 0;

  /** The `fetch` implementation the harness injects everywhere. */
  readonly fetch: typeof fetch = async (input, init) => {
    const response = await this.handle(input, init);
    this.answered += 1;
    return response;
  };

  private async handle(input: RequestInfo | URL, init: RequestInit | undefined): Promise<Response> {
    const url = this.urlOf(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
    if (this.offline) throw new TypeError('Failed to fetch');
    this.requests.push({ url, method });

    // Global Constraint: tokens never ride in a URL.
    for (const token of this.accessTokens) {
      if (url.includes(token)) throw new Error(`FakeDrive: access token leaked into URL: ${url}`);
    }
    for (const token of this.refreshTokens) {
      if (url.includes(token)) throw new Error(`FakeDrive: refresh token leaked into URL: ${url}`);
    }

    const parsed = new URL(url);
    if (parsed.hostname === 'oauth2.googleapis.com' && parsed.pathname === '/token') {
      return this.tokenEndpoint(init);
    }
    if (parsed.hostname !== 'www.googleapis.com') {
      throw new Error(`FakeDrive: unexpected host ${parsed.hostname}`);
    }
    if (parsed.pathname === FILES_PATH) return method === 'POST' ? this.newFolder(parsed, init) : this.listEndpoint(parsed);
    if (parsed.pathname === '/drive/v3/changes/startPageToken') {
      return this.jsonResponse({ startPageToken: this.issueChangeToken() });
    }
    if (parsed.pathname === '/drive/v3/changes') return this.changesEndpoint(parsed);
    if (parsed.pathname.startsWith(`${FILES_PATH}/`)) {
      const id = decodeURIComponent(parsed.pathname.slice(FILES_PATH.length + 1));
      return this.fileEndpoint(id, parsed, method, init);
    }
    if (parsed.pathname === UPLOAD_PATH && parsed.searchParams.get('uploadType') === 'resumable') return this.resumable(parsed, method, init);
    if (parsed.pathname.startsWith(UPLOAD_PATH)) return this.uploadEndpoint(parsed, method, init);
    throw new Error(`FakeDrive: unexpected path ${parsed.pathname}`);
  }

  private urlOf(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    return input.url;
  }

  // ------------------------------------------------------------ endpoints

  private listEndpoint(parsed: URL): Response {
    const spaces = parsed.searchParams.get('spaces');
    let files: FakeFile[];
    if (spaces === 'appDataFolder') {
      // `appDataList` filters by prefix client-side; the API returns the space.
      const part = /^name contains '([^']+)'$/.exec(parsed.searchParams.get('q') ?? '')?.[1] ?? '';
      files = [...this.files.values()].filter((f) => f.parents.includes('appDataFolder') && !f.trashed && f.name.startsWith(part));
    } else {
      const q = parsed.searchParams.get('q') ?? '';
      const parentMatch = /'([^']+)' in parents/.exec(q);
      const sharedFolders = q.startsWith(`sharedWithMe=true and mimeType='${FOLDER_MIME}'`);
      const named = /^name='((?:[^'\\]|\\.)*)' and mimeType='application\/vnd\.google-apps\.folder'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1');
      if (!parentMatch && !sharedFolders && named === undefined) throw new Error(`FakeDrive: unsupported q: ${q}`);
      const includeTrashed = !q.includes('trashed=false');
      const asked = (f: FakeFile): boolean =>
        named !== undefined ? f.name === named && f.mimeType === FOLDER_MIME : parentMatch ? f.parents.includes(parentMatch[1]) : !!f.sharedWithMe && f.mimeType === FOLDER_MIME;
      files = [...this.files.values()].filter((f) => asked(f) && (includeTrashed || !f.trashed));
    }
    files.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const pageSize = Math.max(1, Number(parsed.searchParams.get('pageSize') ?? 100));
    const pageToken = parsed.searchParams.get('pageToken');
    const offset = pageToken === null ? 0 : Number(pageToken);
    if (!Number.isInteger(offset) || offset < 0 || offset > files.length) {
      return this.jsonResponse({ error: { code: 400, message: `Invalid pageToken ${pageToken}` } }, 400);
    }
    const page = files.slice(offset, offset + pageSize);
    const nextOffset = offset + pageSize;
    const body: Record<string, unknown> = { files: page.map((f) => this.raw(f)) };
    if (nextOffset < files.length) body.nextPageToken = String(nextOffset);
    return this.jsonResponse(body);
  }

  restoreFile(id: string): void {
    const file = this.files.get(id)!;
    file.trashed = false;
    file.modifiedTime = this.stamp();
    this.record(id);
  }

  /** As if Bard had added it, on this device or another. */
  addedByBard(...ids: string[]): void {
    for (const id of ids) this.ownFiles.add(id);
  }

  private fileEndpoint(id: string, parsed: URL, method: string, init: RequestInit | undefined): Response {
    if (id === 'root' && method === 'GET') {
      // Drive resolves the `root` alias to the real My Drive folder id.
      const root = {
        id: MY_DRIVE_ID,
        name: 'My Drive',
        mimeType: FOLDER_MIME,
        size: '',
        parents: [],
        modifiedTime: new Date(BASE_TIME_MS).toISOString(),
        trashed: false,
      };
      return this.resource(root, parsed);
    }
    const file = this.files.get(id);
    if (!file) return this.jsonResponse({ error: { code: 404, message: `File not found: ${id}` } }, 404);
    if (method === 'DELETE') {
      this.files.delete(id);
      this.record(id, true);
      return new Response(null, { status: 204 });
    }
    if (method === 'PATCH') {
      // The app folder is Bard's own.
      if (!this.ownFiles.has(id)) return this.refusal('appNotAuthorizedToFile');
      const change = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (typeof change.trashed !== 'boolean' || Object.keys(change).length > 1) throw new Error(`FakeDrive: Bard changes nothing but this: ${String(init?.body)}`);
      if (change.trashed) this.trashFile(id);
      else this.restoreFile(id);
      return this.resource(file, parsed);
    }
    if (method !== 'GET') {
      return this.jsonResponse({ error: { code: 405, message: 'method not allowed' } }, 405);
    }
    if (parsed.searchParams.get('alt') === 'media') return this.mediaEndpoint(file, init);
    return this.resource(file, parsed);
  }

  private mediaEndpoint(file: FakeFile, init: RequestInit | undefined): Response {
    const size = Number(file.size || 0);
    const content =
      file.bytes ?? (file.text !== undefined ? new TextEncoder().encode(file.text) : undefined);
    const range = getHeader(init, 'range');
    if (!range) {
      // Unranged reads of huge synthetic files would balloon memory; tests
      // that need real bytes seed them via `addFile`.
      if (content === undefined && size > MAX_UNRANGED_BYTES) {
        throw new Error(
          `FakeDrive: refusing unbounded media read of ${file.id} (${size} bytes); seed explicit bytes instead`,
        );
      }
      // `content.slice()` re-wraps seeded bytes as an ArrayBuffer-backed
      // view, which is what `BodyInit` demands (bare `Uint8Array` is
      // `Uint8Array<ArrayBufferLike>` and gets rejected).
      return new Response(content ? content.slice() : new Uint8Array(size), {
        headers: { 'Content-Type': file.mimeType || 'application/octet-stream' },
      });
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(range.trim());
    if (!m) return this.jsonResponse({ error: { code: 400, message: `Invalid Range header: ${range}` } }, 400);
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || end < start) {
      const refused = this.jsonResponse({ error: { code: 416, message: 'Range Not Satisfiable' } }, 416);
      refused.headers.set('Content-Range', `bytes */${size}`);
      return refused;
    }
    const slice = content ? content.slice(start, end + 1) : new Uint8Array(end - start + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'Content-Type': file.mimeType || 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${size}`,
      },
    });
  }

  private changesEndpoint(parsed: URL): Response {
    // Real Drive requires `pageToken` here — `syncToken` is not accepted
    // (plan 1.1 Task 1); anything else is a 400, never a 410.
    const pageToken = parsed.searchParams.get('pageToken');
    if (!pageToken) {
      return this.jsonResponse({ error: { code: 400, message: 'Required parameter: pageToken' } }, 400);
    }
    const position = this.changeTokens.get(pageToken);
    if (position === undefined) {
      return this.jsonResponse({ error: { code: 404, message: `Invalid page token: ${pageToken}` } }, 404);
    }
    const changes = this.log.slice(position).map((entry) => ({
      fileId: entry.fileId,
      ...(entry.removed ? { removed: true } : {}),
      ...(entry.file ? { file: this.raw(entry.file) } : {}),
    }));
    return this.jsonResponse({ changes, newStartPageToken: this.issueChangeToken() });
  }

  private issueChangeToken(): string {
    this.tokenSeq += 1;
    const token = `ct-${this.tokenSeq}`;
    this.changeTokens.set(token, this.log.length);
    return token;
  }

  private uploadEndpoint(parsed: URL, method: string, init: RequestInit | undefined): Response {
    const uploadType = parsed.searchParams.get('uploadType');
    if (method === 'PATCH' && uploadType === 'media') {
      const id = decodeURIComponent(parsed.pathname.slice(UPLOAD_PATH.length + 1));
      const file = this.files.get(id);
      if (!file) return this.jsonResponse({ error: { code: 404, message: `File not found: ${id}` } }, 404);
      const text = String(init?.body ?? '');
      const bytes = new TextEncoder().encode(text);
      file.text = text;
      file.bytes = bytes;
      file.size = String(bytes.length);
      file.modifiedTime = this.stamp();
      return this.resource(file, parsed);
    }
    if (method === 'POST' && uploadType === 'multipart') {
      const contentType = getHeader(init, 'content-type') ?? '';
      const boundary = /boundary=([^;]+)/.exec(contentType)?.[1]?.trim().replace(/^"|"$/g, '');
      if (!boundary) return this.jsonResponse({ error: { code: 400, message: 'multipart upload without boundary' } }, 400);
      const body = String(init?.body ?? '');
      const parts = body.split(`--${boundary}`);
      // ['', '\r\n<headers>\r\n\r\n<meta json>\r\n', '\r\n<headers>\r\n\r\n<text>\r\n', '--']
      if (parts.length < 3) return this.jsonResponse({ error: { code: 400, message: 'malformed multipart body' } }, 400);
      const metaBody = partBody(parts[1]);
      const contentBody = partBody(parts[2]);
      let meta: { name?: string; parents?: string[] };
      try {
        meta = JSON.parse(metaBody) as { name?: string; parents?: string[] };
      } catch {
        return this.jsonResponse({ error: { code: 400, message: 'multipart metadata is not JSON' } }, 400);
      }
      if (!meta.name) return this.jsonResponse({ error: { code: 400, message: 'multipart metadata has no name' } }, 400);
      const text = contentBody.endsWith('\r\n') ? contentBody.slice(0, -2) : contentBody;
      const bytes = new TextEncoder().encode(text);
      const file: FakeFile = {
        id: this.nextId('app'),
        name: meta.name,
        mimeType: 'application/octet-stream',
        size: String(bytes.length),
        modifiedTime: this.stamp(),
        parents: [...(meta.parents ?? ['appDataFolder'])],
        trashed: false,
        text,
        bytes,
      };
      this.files.set(file.id, file);
      return this.resource(file, parsed);
    }
    return this.jsonResponse({ error: { code: 400, message: 'unsupported upload' } }, 400);
  }

  private refusal(reason: string): Response {
    return this.jsonResponse({ error: { code: 403, errors: [{ reason }], message: reason } }, 403);
  }

  /** Why nothing new may go into this folder. */
  private refusesNew(parentId: string | undefined): Response | null {
    const there = parentId === 'root' || parentId === MY_DRIVE_ID || this.files.get(parentId ?? '')?.mimeType === FOLDER_MIME;
    if (!there) return this.jsonResponse({ error: { code: 404, message: `File not found: ${parentId}` } }, 404);
    return this.closed.has(parentId!) ? this.refusal('insufficientFilePermissions') : null;
  }

  private newFolder(parsed: URL, init: RequestInit | undefined): Response {
    const { name, mimeType, parents } = JSON.parse(String(init?.body)) as { name: string; mimeType: string; parents: string[] };
    if (mimeType !== FOLDER_MIME) throw new Error('FakeDrive: only folders are made without an upload');
    const refused = this.refusesNew(parents[0]);
    if (refused) return refused;
    const folder = this.addFolder(parents[0]!, name);
    this.ownFiles.add(folder.id);
    this.record(folder.id);
    return this.resource(folder, parsed);
  }

  private async resumable(parsed: URL, method: string, init: RequestInit | undefined): Promise<Response> {
    if (method === 'POST') {
      const meta = JSON.parse(String(init?.body)) as { name: string; mimeType: string; parents: string[] };
      const size = Number(getHeader(init, 'x-upload-content-length'));
      const refused = this.refusesNew(meta.parents[0]) ?? (size > this.room ? this.refusal('storageQuotaExceeded') : null);
      if (refused) return refused;
      const id = this.nextId('upload');
      this.uploads.set(id, { name: meta.name, mimeType: meta.mimeType, parentId: meta.parents[0]!, size, bytes: new Uint8Array() });
      parsed.searchParams.set('upload_id', id);
      return new Response(null, { headers: { Location: parsed.href } });
    }
    const upload = this.uploads.get(parsed.searchParams.get('upload_id') ?? '');
    if (method !== 'PUT' || !upload) return this.jsonResponse({ error: { code: 404, message: 'No such upload' } }, 404);
    const range = /^bytes (?:\*|(\d+)-(\d+))\/(\d+)$/.exec(getHeader(init, 'content-range') ?? '');
    if (!range || Number(range[3]) !== upload.size) return this.jsonResponse({ error: { code: 400, message: 'Bad Content-Range' } }, 400);
    if (range[1] !== undefined && upload.fileId === undefined) {
      const piece = new Uint8Array(await new Response(init?.body).arrayBuffer());
      const from = Number(range[1]);
      const isLast = from + piece.length === upload.size;
      if (from !== upload.bytes.length || piece.length !== Number(range[2]) - from + 1 || (!isLast && piece.length % (256 * 1024) !== 0)) {
        return this.jsonResponse({ error: { code: 400, message: 'Not the piece that comes next' } }, 400);
      }
      const all = new Uint8Array(from + piece.length);
      all.set(upload.bytes);
      all.set(piece, from);
      upload.bytes = all;
      if (isLast) {
        const file = this.addFile(upload.parentId, { name: upload.name, mimeType: upload.mimeType, bytes: all });
        this.ownFiles.add(file.id);
        this.record(file.id);
        this.room -= upload.size;
        upload.fileId = file.id;
      }
    }
    if (upload.fileId !== undefined) return this.resource(this.files.get(upload.fileId)!, parsed);
    return new Response(null, { status: 308, headers: upload.bytes.length > 0 ? { Range: `bytes=0-${upload.bytes.length - 1}` } : {} });
  }

  private tokenEndpoint(init: RequestInit | undefined): Response {
    const params = new URLSearchParams(String(init?.body ?? ''));
    const grant = params.get('grant_type');
    if (grant === 'authorization_code') {
      if (this.tokenError) return this.jsonResponse({ error: this.tokenError }, 401);
      if (!params.get('code')) {
        return this.jsonResponse({ error: 'invalid_grant', error_description: 'missing code' }, 400);
      }
      this.tokenSeq += 1;
      const accessToken = `fake-access-${this.tokenSeq}`;
      const refreshToken = `fake-refresh-${this.tokenSeq}`;
      this.accessTokens.add(accessToken);
      this.refreshTokens.add(refreshToken);
      return this.jsonResponse({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: refreshToken,
      });
    }
    if (grant === 'refresh_token') {
      const refreshToken = params.get('refresh_token');
      if (!refreshToken || !this.refreshTokens.has(refreshToken)) {
        return this.jsonResponse({ error: 'invalid_grant', error_description: 'unknown refresh token' }, 400);
      }
      this.tokenSeq += 1;
      const accessToken = `fake-access-${this.tokenSeq}`;
      this.accessTokens.add(accessToken);
      // Google only issues a refresh token on authorize; the client keeps it.
      return this.jsonResponse({ access_token: accessToken, token_type: 'Bearer', expires_in: 3600 });
    }
    return this.jsonResponse({ error: 'unsupported_grant_type' }, 400);
  }

  // ------------------------------------------------------------ plumbing

  /**
   * One file, as `get`, `create` and `update` answer it: only the `fields`
   * asked for. Without them Drive sends four, and `modifiedTime` is not one.
   */
  private resource(file: FakeFile, parsed: URL): Response {
    const raw: Record<string, unknown> = { kind: 'drive#file', ...this.raw(file) };
    const names = (parsed.searchParams.get('fields') ?? 'kind,id,name,mimeType').replace(/\([^)]*\)/g, '').split(',').map((n) => n.split('/')[0]!);
    return this.jsonResponse(Object.fromEntries(names.filter((n) => n in raw).map((n) => [n, raw[n]])));
  }

  /** Drive's file resource shape, all fields. */
  private raw(file: FakeFile): Record<string, unknown> {
    const out: Record<string, unknown> = {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      modifiedTime: file.modifiedTime,
      parents: file.parents,
      trashed: file.trashed,
      ownedByMe: !this.isOfOthers(file),
      isAppAuthorized: this.ownFiles.has(file.id),
      capabilities: { canAddChildren: !this.closed.has(file.id) && file.mimeType === FOLDER_MIME },
    };
    if (file.createdTime) out.createdTime = file.createdTime;
    if (file.size) out.size = file.size;
    if (file.md5) out.md5Checksum = file.md5;
    if (file.shortcutDetails) out.shortcutDetails = file.shortcutDetails;
    return out;
  }

  /** Shared itself, or somewhere in a folder that is. */
  private isOfOthers(file: FakeFile): boolean {
    if (file.sharedWithMe) return true;
    const parent = this.files.get(file.parents[0] ?? '');
    return !!parent && this.isOfOthers(parent);
  }

  private jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    });
  }
}

/** Read a header from either a `Headers` instance or a plain record. */
function getHeader(init: RequestInit | undefined, name: string): string | undefined {
  const h = init?.headers;
  if (!h) return undefined;
  if (typeof (h as Headers).get === 'function') return (h as Headers).get(name) ?? undefined;
  const rec = h as Record<string, string>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : rec[key];
}

/** The body of one multipart part: everything after the first blank line. */
function partBody(part: string): string {
  const i = part.indexOf('\r\n\r\n');
  return i < 0 ? part : part.slice(i + 4);
}