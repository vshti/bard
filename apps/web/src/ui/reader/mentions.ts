/** Plan 6.3: the earlier mentions of the name that was held last. */
import { writable, type Readable } from 'svelte/store';
import type { EbookFiles } from '../../core/reading/ebookFiles';
import { lookBack, type Asked, type Mention } from '../../core/reading/lookBack';
import type { Chapter } from '../../core/reading/units';

export interface MentionsState {
  /** `unsure`: it may be a name. `none`: it is no name, or nobody asked. */
  state: 'none' | 'unsure' | 'searching' | 'done';
  found: Mention[];
  /** Also those that are too many to show. */
  count: number;
  /** So many chapters before this place aren't on this device. */
  notHere: number;
}
export interface Mentions extends Readable<MentionsState> {
  ask(asked: Asked): void;
  /** Nobody looks any more. What was found stays. */
  stop(): void;
}

export const MOST_SHOWN = 200;
const NOTHING: MentionsState = { state: 'none', found: [], count: 0, notHere: 0 };

export function createMentions(files: EbookFiles, chapters: () => Chapter[]): Mentions {
  let now = NOTHING;
  let running: AbortController | null = null;
  const store = writable(now);
  const set = (change: Partial<MentionsState>): void => store.set((now = { ...now, ...change }));
  const stop = (): void => {
    running?.abort();
    running = null;
  };
  async function look(asked: Asked, { signal }: AbortController): Promise<void> {
    for await (const step of lookBack(files, chapters(), asked, signal)) {
      if (signal.aborted) return;
      if ('isName' in step) set({ state: step.isName ? 'searching' : 'none' });
      else if ('notHere' in step) set({ notHere: now.notHere + 1 });
      else set({ found: [...now.found, ...step.mentions].slice(0, MOST_SHOWN), count: now.count + step.mentions.length });
    }
    if (!signal.aborted && now.state === 'searching') set({ state: 'done' });
  }
  return {
    subscribe: store.subscribe,
    ask(asked) {
      stop();
      set({ ...NOTHING, state: 'unsure' });
      void look(asked, (running = new AbortController()));
    },
    stop,
  };
}
