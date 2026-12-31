/** Plan 2.4: the lines that are read aloud, for the small player at the tray. A book of sound alone has them once it is written down. */
import { get, readable, type Readable } from 'svelte/store';
import type { Sentence } from '../core/reading/narration';
import { SpokenText, type Lines } from '../core/spoken/text';
import type { TrayLines, TraySaid } from '../platform/types';
import { controllerState, type AppContext } from './stores/app';

/** So many sentences are fetched at a time, and kept on either side. */
const AHEAD = 12;
/** A skip back lands among these. */
const BEHIND = 6;
const KEPT = 30;
/** After words couldn't be had. */
const AGAIN_MS = 30_000;

/** With those that were just said, up to the one that is read. */
export interface TrayWords extends TrayLines {
  said: TraySaid['sentences'];
  failed: boolean;
}

/** The words are on their way: the lines keep their room. */
const COMING: TrayWords = { said: [], failed: false, index: -1, before: '', now: '', after: '', part: 0 };

type Ctx = Pick<AppContext, 'controller' | 'reading'> & Partial<Pick<AppContext, 'spoken'>>;

/** The lines of the book in the player: of a narrated ebook, or of an audiobook that is written down. */
export function linesOf({ reading, spoken }: Omit<Ctx, 'controller'>, bookId: string): Lines | undefined {
  const written = spoken && get(spoken.now);
  return reading.heard(bookId) ?? (written?.bookId === bookId ? written.text : undefined);
}

/** It only looks for words while somebody listens. Null: a book without lines. */
export function trayLines({ controller, reading, spoken }: Ctx, now: () => number = () => performance.now()): Readable<TrayWords | null> {
  // Kept while nobody looks: opened again, it shows its lines at once.
  let bookId: string | null = null;
  let words = new Map<number, string>();
  return readable<TrayWords | null>(null, (set) => {
    let shown = false;
    let fetching = false;
    let notBefore = -Infinity;
    let stopped = false;
    let again: ReturnType<typeof setTimeout> | undefined;

    function show(narration: Lines): void {
      const { partIndex, offsetMs } = controller.exactly();
      const s = narration.at(partIndex, offsetMs);
      const said = s && words.get(s.index);
      if (s) void fetchFrom(narration, s.index);
      if (!s) return;
      if (!said) {
        // The last lines stay for the moment it takes, unless there is trouble.
        if (!shown || now() < notBefore) set({ ...COMING, failed: now() < notBefore });
        return;
      }
      shown = true;
      const part = (offsetMs - s.beginMs) / Math.max(1, s.endMs - s.beginMs);
      const recent = Array.from({ length: BEHIND + 1 }, (_, i) => s.index - BEHIND + i).flatMap((index) => (words.get(index) ? [{ index, text: words.get(index)! }] : []));
      set({ said: recent, failed: false, index: s.index, before: words.get(s.index - 1) ?? '', now: said, after: words.get(s.index + 1) ?? '', part: Math.min(1, Math.max(0, part)) });
    }

    async function fetchFrom(narration: Lines, index: number): Promise<void> {
      const id = bookId;
      // Enough for what was just said, the present line and the next: the rest comes with those after them.
      if (!id || fetching || now() < notBefore || [Math.max(0, index - BEHIND), index, index + 1].every((i) => words.has(i) || !narration.sentence(i))) return;
      const wanted: Sentence[] = [];
      for (let i = Math.max(0, index - BEHIND); i < index + AHEAD; i++) {
        const s = narration.sentence(i);
        if (s && !words.has(i)) wanted.push(s);
      }
      fetching = true;
      try {
        const text = narration instanceof SpokenText ? narration : null;
        const found = text ? text.wordsOf(wanted) : await reading.wordsOf(id, wanted);
        if (id === bookId) {
          wanted.forEach((s, i) => words.set(s.index, found[i]!));
          words = new Map([...words].filter(([i]) => Math.abs(i - index) <= KEPT));
        }
      } catch {
        if (id === bookId) {
          notBefore = now() + AGAIN_MS;
          // Of a paused book nothing else comes that would look again.
          again = setTimeout(look, AGAIN_MS);
        }
      } finally {
        fetching = false;
      }
      look();
    }

    function look(): void {
      const narration = bookId === null ? undefined : linesOf({ reading, spoken }, bookId);
      if (stopped) return;
      if (narration) show(narration);
      else set(null);
    }

    const stop = controllerState.subscribe((st) => {
      if ((st?.bookId ?? null) !== bookId) {
        bookId = st?.bookId ?? null;
        words = new Map();
        shown = false;
        notBefore = -Infinity;
      }
      look();
    });
    return () => {
      stopped = true;
      clearTimeout(again);
      stop();
    };
  });
}
