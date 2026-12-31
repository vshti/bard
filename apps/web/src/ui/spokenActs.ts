/** What can be asked about a line of an audiobook, and about where it was left. */
import { get } from 'svelte/store';
import type { SpokenText } from '../app/spoken';
import type { Explaining } from '../app/explain';
import type { Sentence } from '../core/reading/narration';
import { spokenExplained, type AppContext } from './stores/app';

type Ctx = Pick<AppContext, 'explain' | 'spoken' | 'controller'>;

/** The language of the listener's screen: Bard doesn't know that of a sound. */
const language = (): string => navigator.language || 'en';

async function show(isRecap: boolean, ask: () => Promise<Explaining>): Promise<void> {
  const mine = { explaining: null, isRecap, isMissing: false };
  spokenExplained.set(mine);
  const it = await ask().catch(() => null);
  if (get(spokenExplained) === mine) spokenExplained.set({ ...mine, explaining: it, isMissing: !it });
}

export function explainLine({ explain, spoken, controller }: Ctx, bookId: string, text: SpokenText, s: Sentence): Promise<void> {
  void controller.pausePlaying().catch(() => {});
  // Its second letter: the first can also count for the sentence before it.
  return show(false, () => explain!.open(spoken.asBook(bookId, text), { ...s.place, unit: s.place.unit + Math.min(1, s.units - 1) }, language()));
}

export function tellWhereIWas({ explain, spoken, controller }: Ctx, bookId: string, text: SpokenText, bookMs: number): Promise<void> {
  void controller.pausePlaying().catch(() => {});
  return show(true, () => explain!.recap(spoken.asBook(bookId, text), text.placeAt(bookMs), language()));
}
