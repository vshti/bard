/** What books sound like (`core/library/bookSound.ts`), on this device and in Drive. How: `StampedStore`. */
import { changeSound, mergeSounds, NO_SOUNDS, parseSounds, type BookSounds, type OwnSound } from '../library/bookSound';
import { StampedStore, type StoreDeps } from './stampedStore';

export class SoundStore extends StampedStore<BookSounds> {
  constructor(deps: StoreDeps) {
    super({ what: 'the sound of books', file: 'sound.json', local: 'bard-sound', none: NO_SOUNDS, parse: parseSounds, merge: mergeSounds }, deps);
  }

  /** Resolves once it is stored here. Rejects, with nothing changed, when it can't be, or a newer Bard's is there. */
  change(bookId: string, choices: OwnSound): Promise<void> {
    return this.edit([bookId], (all, now) => changeSound(all, bookId, choices, now));
  }
}
