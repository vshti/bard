/**
 * Plan 1.2 Task 4: UI tests fake the context's sync/controller surfaces; the
 * real app services run over those fakes, so spies still see what the
 * services call. `withServices` adds them once per fake context.
 */
import { get } from 'svelte/store';
import { createServices } from '../../src/app/services';
import { bookSounds, library, type AppContext } from '../../src/ui/stores/app';

/** Jumps as they are, without a way back. */
export const straight = { by: async (move: () => Promise<unknown>) => void (await move()) } as AppContext['jumps'];

export function withServices<T>(ctx: T): T {
  if (!ctx || typeof ctx !== 'object') return ctx;
  const c = ctx as unknown as AppContext & { services?: unknown };
  if (!c.services) {
    if (!c.requestFlush) c.requestFlush = async () => {};
    // Nothing is edited in these tests: what shows is what was scanned.
    if (!c.books) c.books = { rawLibrary: () => get(library) } as AppContext['books'];
    // One speed per book, and its other choices show at once.
    if (!c.sound) {
      const choose: AppContext['sound']['choose'] = (id, choices) => bookSounds.update((all) => ({ ...all, [id]: { ...all[id], ...choices } }));
      c.sound = { choose, chooseSpeed: () => {} } as unknown as AppContext['sound'];
    }
    c.services = createServices(c);
    if (!c.jumps) c.jumps = straight;
  }
  return ctx;
}
