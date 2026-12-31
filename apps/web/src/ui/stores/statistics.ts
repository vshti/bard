/** Plan 9: what was counted on all devices, for the screens. It is read once somebody looks, and anew after each change. */
import { readable, type Readable } from 'svelte/store';
import type { Marks } from '../../core/stats/marks';
import { listsOf, type Lists } from '../../core/stats/sums';
import { getAppContext } from './app';

export interface Statistics {
  lists: Lists;
  marks: Marks;
}

/** Null until it has been read. */
export const statistics: Readable<Statistics | null> = readable<Statistics | null>(null, (set) => {
  const stats = getAppContext()?.stats;
  if (!stats) return;
  let isOver = false;
  let isReading = false;
  let isOld = false;
  async function read(): Promise<void> {
    isOld = true;
    if (isReading) return;
    isReading = true;
    while (isOld && !isOver) {
      isOld = false;
      const all = await stats!.store.all().catch(() => null);
      if (all && !isOver) set({ lists: listsOf(all.logs), marks: all.marks });
    }
    isReading = false;
  }
  const stop = stats.changes.subscribe(() => void read()); // calls at once
  return () => {
    isOver = true;
    stop();
  };
});
