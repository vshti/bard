/** Plan 4.2 Task 6: what was searched for in the open book, and what was found. Stays while the book is open. */
import { writable, type Readable } from 'svelte/store';
import { searchBook, type Hit } from '../../core/reading/bookText';
import type { EbookFiles } from '../../core/reading/ebookFiles';
import type { Chapter } from '../../core/reading/units';

export interface SearchState {
  query: string;
  found: Array<{ chapter: number; hits: Hit[] }>;
  /** `short`: too few letters to look for. */
  state: 'short' | 'searching' | 'done';
  /** So many chapters aren't on this device, so nobody looked there. */
  notHere: number;
}
export interface BookSearch extends Readable<SearchState> {
  type(query: string): void;
  /** The sheet closed: nothing is searched any more. */
  pause(): void;
  /** It opened again: what was not finished starts over. */
  resume(): void;
}

const REST_MS = 300;
const SHORTEST = 2;

export function createBookSearch(files: EbookFiles, chapters: () => Chapter[]): BookSearch {
  let now: SearchState = { query: '', found: [], state: 'short', notHere: 0 };
  const store = writable(now);
  let running: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const set = (change: Partial<SearchState>): void => {
    now = { ...now, ...change };
    store.set(now);
  };

  const stop = (): void => {
    clearTimeout(timer);
    running?.abort();
    running = null;
  };
  async function search(): Promise<void> {
    stop();
    const run = (running = new AbortController());
    for await (const hit of searchBook(files, chapters(), now.query, run.signal)) {
      if (run.signal.aborted) return;
      set(hit.notHere ? { notHere: now.notHere + 1 } : { found: [...now.found, hit] });
    }
    if (!run.signal.aborted) set({ state: 'done' });
  }

  return {
    subscribe: store.subscribe,
    type(query) {
      stop();
      const enough = query.trim().length >= SHORTEST;
      set({ query, found: [], notHere: 0, state: enough ? 'searching' : 'short' });
      if (enough) timer = setTimeout(() => void search(), REST_MS);
    },
    pause: stop,
    resume() {
      if (now.state !== 'searching') return;
      set({ found: [], notHere: 0 });
      void search();
    },
  };
}
