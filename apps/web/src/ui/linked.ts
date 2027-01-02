/** How a linked device is called on the screen: one that was never given a name is known by what it is. */
import type { LinkedDevice } from '../app/links';

export const nameOfDevice = ({ name, eInk, web }: Pick<LinkedDevice, 'name' | 'eInk' | 'web'>): string =>
  name === 'Android' ? (eInk ? 'Your e-reader' : 'Your phone') : name === 'Windows' ? (web ? 'A browser on your PC' : 'Your PC') : name === 'Browser' ? 'Another browser' : name || 'Another device';

/** Where an e-ink screen has a word seen in colour: on the phone, which is at hand, else on any other. */
export const colourScreen = (devices: LinkedDevice[]): LinkedDevice | null =>
  devices.find((d) => !d.eInk && d.name === 'Android') ?? devices.find((d) => !d.eInk) ?? null;

/** The same in the middle of a sentence. */
export const inSentence = (name: string): string => name.replace(/^(Your|Another|The|A) /, (w) => w.toLowerCase());
