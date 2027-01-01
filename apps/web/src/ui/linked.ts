/** How a linked device is called on the screen: one that was never given a name is known by what it is. */
import type { LinkedDevice } from '../app/links';

export const nameOfDevice = ({ name, eInk }: Pick<LinkedDevice, 'name' | 'eInk'>): string =>
  name === 'Android' ? (eInk ? 'Your e-reader' : 'Your phone') : name === 'Windows' ? 'Your PC' : name === 'Browser' ? 'Another browser' : name || 'Another device';

/** The same in the middle of a sentence. */
export const inSentence = (name: string): string => name.replace(/^(Your|Another|The) /, (w) => w.toLowerCase());
