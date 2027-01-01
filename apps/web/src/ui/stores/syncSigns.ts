/** Plan 5: of each book that is matched on Hardcover, whether its reading goes there. */
import { derived, readable, type Readable } from 'svelte/store';
import { syncSign, type SyncSign } from '../hardcoverText';
import { getAppContext, countedProgress } from './app';

/** Asks for Bard's Hardcover part when somebody looks: at the start there is none yet. */
export const syncSigns: Readable<Record<string, SyncSign>> = readable({}, (set) => {
  const hardcover = getAppContext()?.hardcover;
  if (!hardcover) return;
  const { account, links, problems } = hardcover;
  return derived([account, links, problems, countedProgress], ([$account, $links, $problems, $progress]) =>
    Object.fromEntries(
      Object.entries($links).flatMap(([bookId, link]) => {
        const sign = syncSign(hardcover.stateOf(link, $progress[bookId]), !!$account, $problems[bookId]);
        return sign ? [[bookId, sign]] : [];
      }),
    ),
  ).subscribe(set);
});
