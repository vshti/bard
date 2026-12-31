/**
 * Plan 5: hardcover.app for the demo and the tests: a few books, and one reader who has none of them yet. It does what
 * the real one does with a status and a place, and answers by the name of the question.
 */
type Json = Record<string, unknown>;

interface FakeRead {
  id: number;
  started_at: string | null;
  finished_at: string | null;
  edition_id: number | null;
  progress_pages: number | null;
  progress_seconds: number | null;
}
interface FakeEntry {
  id: number;
  book_id: number;
  status_id: number;
  edition_id: number | null;
  rating?: number;
  user_book_reads: FakeRead[];
}

const edition = (id: number, format: 1 | 2 | 4, more: Json): Json & { id: number } => ({
  id,
  title: null,
  pages: null,
  audio_seconds: null,
  release_year: 2023,
  reading_format_id: format,
  cached_image: {},
  language: { language: 'English' },
  publisher: { name: 'Demo House' },
  ...more,
});

export const FAKE_BOOKS: Array<{ document: Json; editions: Array<Json & { id: number }> }> = [
  {
    document: { id: '101', title: 'The Lantern Road', author_names: ['Ada Demo'], release_year: 2021, slug: 'the-lantern-road', has_audiobook: true, has_ebook: true, image: {} },
    editions: [
      edition(1011, 1, { pages: 320 }),
      edition(1012, 2, { audio_seconds: 36_000, cached_image: { url: 'https://assets.hardcover.app/demo/1012.png' }, publisher: { name: 'Demo Audio' } }),
      edition(1013, 4, { pages: 300, cached_image: { url: 'https://assets.hardcover.app/demo/1013.png' } }),
    ],
  },
  {
    document: { id: '102', title: 'Tidewater', author_names: ['Jonas Reed'], release_year: 1999, slug: 'tidewater', has_audiobook: false, has_ebook: true, image: {} },
    editions: [edition(1021, 4, { pages: 200, publisher: null })],
  },
];

FAKE_BOOKS.push({
  document: { id: '103', title: 'Kindling', author_names: ['Mira Holt'], release_year: 2019, slug: 'kindling', has_audiobook: true, has_ebook: true, image: {} },
  editions: [edition(1031, 2, { audio_seconds: 3600 })],
});

const inSeries = (id: number, title: string, position: number | null, more: Json = {}, entry: Json = {}): Json => ({
  position,
  details: position === null ? null : String(position),
  compilation: false,
  book: { id, title, slug: title.toLowerCase().replace(/\W+/g, '-'), release_date: null, release_year: null, is_partial_book: false, compilation: false, cached_image: {}, ...more },
  ...entry,
});
/** The series of `Kindling`, with books that the demo library doesn't have. */
export const FAKE_SERIES: Json & { id: number; book_series: Json[] } = {
  id: 900,
  name: 'The Ember Trilogy',
  slug: 'the-ember-trilogy',
  is_completed: false,
  books_count: 7,
  book_series: [
    inSeries(1030, 'Spark', 0.5, { release_date: '2020-06-01' }),
    inSeries(103, 'Kindling', 1, { release_date: '2019-03-05' }),
    inSeries(1032, 'Embers, Books 1 to 3', 1, { release_date: '2022-10-04' }, { details: '1-3', compilation: true }),
    inSeries(104, 'Flame', 2, { release_date: '2020-03-03' }),
    inSeries(1042, 'La flamme', 2, { release_date: '2021-03-03' }),
    inSeries(105, 'Ash', 3, { release_date: '2021-04-06' }),
    inSeries(106, 'Cinder', 4, { release_date: '2024-05-07' }),
    inSeries(107, 'Phoenix', 5, { release_date: '2030-03-09' }),
    inSeries(108, 'Untitled Ember book', 6),
  ],
};

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export class FakeHardcover {
  entries: FakeEntry[] = [];
  /** The names of what was asked, in order. */
  readonly asked: string[] = [];
  /** What the next questions of a name are answered with. */
  readonly answers = new Map<string, () => Response>();
  offline = false;
  /** How many times the reader's approval is still waited for. */
  pending = 0;
  interval = 5;
  access = '';
  refresh = '';
  /** Used once already: again, and the sign-in is gone. */
  private readonly spent = new Set<string>();
  private count = 0;

  private nextId = (): number => 5000 + ++this.count;
  /** As it is after a sign-in elsewhere. */
  grant(): Json {
    this.access = `access-${++this.count}`;
    this.refresh = `refresh-${this.count}`;
    return { access_token: this.access, refresh_token: this.refresh, expires_in: 604_800, token_type: 'Bearer' };
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    init?.signal?.throwIfAborted();
    if (this.offline) throw new TypeError('Failed to fetch');
    if (url.includes('/oauth2/')) return this.oauth(url.slice(url.lastIndexOf('/') + 1), new URLSearchParams(String(init?.body)));
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${this.access}`) return reply({ error: 'invalid_token' }, 401);
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Json };
    const name = /^(?:query|mutation) (\w+)/.exec(query)![1]!;
    this.asked.push(name);
    const special = this.answers.get(name);
    return special ? special() : reply({ data: this.graph(name, variables) });
  };

  private oauth(path: string, body: URLSearchParams): Response {
    this.asked.push(path);
    if (path === 'device') {
      return reply({ device_code: 'device', user_code: 'DEMO-CODE', verification_uri: 'https://hardcover.app/link', verification_uri_complete: 'https://hardcover.app/link?c=DEMOCODE', expires_in: 900, interval: this.interval });
    }
    if (path === 'revoke') {
      this.access = this.refresh = '';
      return reply({});
    }
    if (body.get('grant_type') !== 'refresh_token') return this.pending-- > 0 ? reply({ error: 'authorization_pending' }, 400) : reply(this.grant());
    const used = body.get('refresh_token')!;
    if (this.spent.has(used) || used !== this.refresh) {
      this.access = this.refresh = '';
      return reply({ error: 'invalid_grant' }, 400);
    }
    this.spent.add(used);
    return reply(this.grant());
  }

  private shown(e: FakeEntry): Json {
    const of = (id: number | null): Json | null => FAKE_BOOKS.flatMap((b) => b.editions).find((x) => x.id === id) ?? null;
    return { ...e, user_book_reads: [...e.user_book_reads].sort((a, b) => b.id - a.id).map((r) => ({ ...r, edition: of(r.edition_id) })) };
  }

  /** What Hardcover does by itself when a status changes. */
  private setStatus(e: FakeEntry, object: Json): void {
    if (typeof object.edition_id === 'number') e.edition_id = object.edition_id;
    if (typeof object.rating === 'number') e.rating = object.rating;
    const status = object.status_id;
    if (typeof status !== 'number') return;
    e.status_id = status;
    const day = (object.user_date as string | undefined) ?? '2026-12-30';
    let open = e.user_book_reads.find((r) => !r.finished_at);
    if ((status === 2 || status === 3) && !open) {
      open = { id: this.nextId(), started_at: status === 2 ? day : ((object.user_start_date as string) ?? null), finished_at: null, edition_id: e.edition_id, progress_pages: null, progress_seconds: null };
      e.user_book_reads.push(open);
    }
    if (status === 3 && open) open.finished_at = day;
  }

  private graph(name: string, v: Json): Json {
    const object = v.object as Json;
    const changed = (e: FakeEntry | undefined): Json => (e ? { error: null, user_book: this.shown(e) } : { error: 'Not found', user_book: null });
    switch (name) {
      case 'BardMe':
        return { me: [{ id: 7, username: 'demo_reader' }] };
      case 'BardSearch': {
        const words = String(v.words).toLowerCase().split(/\W+/).filter(Boolean);
        const hits = FAKE_BOOKS.filter(({ document: d }) => words.some((w) => w !== 'the' && `${String(d.title)} ${String(d.author_names)}`.toLowerCase().includes(w)));
        return { search: { results: { found: hits.length, hits: hits.map(({ document }) => ({ document })) }, error: null } };
      }
      case 'BardEditions':
        return { editions: FAKE_BOOKS.find((b) => b.document.id === String(v.book))?.editions ?? [] };
      case 'BardDetails': {
        const found = FAKE_BOOKS.find((b) => b.document.id === String(v.book));
        const tag = (name: string, count: number): Json => ({ tag: name, count, spoilerRatio: 0 });
        return {
          books_by_pk: found
            ? {
                title: found.document.title,
                cached_contributors: [{ author: { name: (found.document.author_names as string[])[0] }, contribution: null }, { author: { name: 'Tom Translator' }, contribution: 'Translator' }],
                description: `<p>${'A lamp, a long road, and somebody who knows the way. '.repeat(9)}</p><p>Then it gets dark.</p>`,
                release_year: found.document.release_year,
                rating: 4.2,
                ratings_count: 1234,
                cached_tags: { Genre: [tag('Fantasy', 9), tag('Adventure', 5)], Mood: [tag('hopeful', 4), tag('dark', 2)] },
                cached_featured_series: { position: 1, series: { name: 'The Lantern Cycle' } },
              }
            : null,
          editions: [{ cached_contributors: v.edition === 1012 ? [{ author: { name: 'Nia Voice' }, contribution: 'Narrator' }] : [] }],
        };
      }
      case 'BardSeriesOf': {
        const { book_series: all, ...series } = FAKE_SERIES;
        return { book_series: all.filter((e) => (v.books as number[]).includes((e.book as { id: number }).id)).map((e) => ({ book_id: (e.book as { id: number }).id, featured: true, series })) };
      }
      case 'BardSeries':
        return { series: (v.ids as number[]).includes(FAKE_SERIES.id) ? [FAKE_SERIES] : [] };
      case 'BardEntry':
        return { user_books: this.entries.filter((e) => e.book_id === v.book).map((e) => this.shown(e)) };
      case 'BardAdd': {
        const e: FakeEntry = { id: this.nextId(), book_id: object.book_id as number, status_id: 1, edition_id: null, user_book_reads: [] };
        this.entries.push(e);
        this.setStatus(e, object);
        return { insert_user_book: changed(e) };
      }
      case 'BardUpdate': {
        const e = this.entries.find((x) => x.id === v.id);
        if (e) this.setStatus(e, object);
        return { update_user_book: changed(e) };
      }
      case 'BardAddRead': {
        const read: FakeRead = { id: this.nextId(), started_at: null, finished_at: null, edition_id: null, progress_pages: null, progress_seconds: null, ...object };
        this.entries.find((x) => x.id === v.entry)!.user_book_reads.push(read);
        return { insert_user_book_read: { error: null, user_book_read: { id: read.id } } };
      }
      case 'BardRead':
      case 'BardProgress': {
        const read = this.entries.flatMap((e) => e.user_book_reads).find((r) => r.id === v.id);
        if (read) Object.assign(read, object);
        return { update_user_book_read: { error: read ? null : 'Not found', user_book_read: read ? { id: read.id } : null } };
      }
      default:
        throw new Error(`The fake Hardcover has no answer to ${name}`);
    }
  }
}
