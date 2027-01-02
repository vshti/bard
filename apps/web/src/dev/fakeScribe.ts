/** The demo's: it hears made-up words in any file, a minute of them in each half second. */
import type { EpubOptions } from './makeEpub';
import type { EarName, Ears, Scribe, ScribeTrouble } from '../platform/types';

/** What is "said" in a file of the demo. Every eighth of these is the first again, with another number. */
const SAID = [
  'The lamplighter counted the posts along the quay, and at number # he stopped, for the glass had been taken out of it so neatly that at first he only wondered why the wind was louder there than it had been at the other ones.',
  '“Nobody takes the glass and leaves the brass,” said Ilse, who had come up behind him with the ladder on her shoulder, and she held her own lamp into the empty frame as if whoever had done it might still be sitting inside.',
  'There was a feather on the sill, grey and dry, although it had rained since noon and the whole of the harbour was running with water, from the roof of the customs house down to the last of the boats.',
  'He put it into his pocket and said nothing about it, which was his mistake, as she told him many times afterwards, in the kitchen, on the road, and once in front of the magistrate himself.',
  'They lit the rest of the row together, and the light of each lamp reached just as far as the foot of the next, so that anyone who watched from the hill could have counted them, and known that one was missing.',
  'Somebody did watch from the hill, with a lantern of their own under a coat, and when the last lamp was lit they closed the shutter, turned to the north, and began to walk along the old road.',
];
const LINE_MS = 4_000;
const FILE_MS = 180_000;
/** With what the player says of their lengths: the sound of the demo has no words of its own. */
export const saidIn = (from: number, to: number): Array<{ beginMs: number; text: string }> =>
  Array.from({ length: Math.ceil(FILE_MS / LINE_MS) }, (_, i) => ({ beginMs: i * LINE_MS + 200, text: SAID[i % SAID.length]!.replace('#', String(i + 1)) })).filter((l) => l.beginMs >= from && l.beginMs < to);

/** The whole of it, as the Windows app would have written it. */
export const demoTranscript = (bookId: string, fileId: string, size: number): object => ({
  schemaVersion: 1,
  bookId,
  updatedAt: new Date(0).toISOString(),
  parts: [{ fileId, size, toMs: FILE_MS, whole: true, lines: saidIn(0, FILE_MS).map(({ beginMs, text }) => [beginMs, beginMs + LINE_MS - 400, text]) }],
});

/** The ebook that the audiobook is read from. */
export const saidBook = (): Pick<EpubOptions, 'chapters'> => {
  const all = saidIn(0, FILE_MS).map(({ text }) => text);
  return { chapters: ['The Missing Glass', 'A Grey Feather', 'The Old Road'].map((title, c) => ({ title, body: `<h1>${title}</h1>${all.slice(c * 15, c * 15 + 15).map((t) => `<p>${t}</p>`).join('')}` })) };
};

const PIECE_MS = 20_000;
export class FakeScribe implements Scribe {
  private here = new Set<EarName>();
  private turn = 0;
  /** As on a phone: one that listens, and no graphics card. */
  constructor(readonly isMobile?: true) {}
  /** In real time, for a piece. */
  pace = 170;

  private async wait(mine: number, ms: number): Promise<void> {
    await new Promise((done) => setTimeout(done, ms));
    if (mine !== this.turn) throw 'stopped' satisfies ScribeTrouble;
  }
  state = (): Promise<Ears> =>
    Promise.resolve({
      card: this.isMobile ? null : 'NVIDIA GeForce RTX 5090',
      ears: ([['card', 2_352_080_673, 2_400_000_000], ['processor', 514_555_811, 530_000_000], ['parakeet', 488_140_948, 670_000_000]] as const).filter(([name]) => !this.isMobile || name === 'parakeet').map(([name, bytes, room]) => ({ name, bytes, room, isHere: this.here.has(name) })),
    });
  async loadModel(ear: EarName, came: (part: number) => void): Promise<void> {
    const mine = this.turn;
    for (let i = 1; i <= 5; i++) {
      await this.wait(mine, this.pace);
      came(i / 5);
    }
    this.here.add(ear);
  }
  removeModel(ear: EarName): Promise<void> {
    this.here.delete(ear);
    return Promise.resolve();
  }
  async writeDown({ fromMs }: { fromMs: number }, heard: Parameters<Scribe['writeDown']>[1]): Promise<void> {
    const mine = ++this.turn;
    for (let from = fromMs; from < FILE_MS; from += PIECE_MS) {
      await this.wait(mine, this.pace);
      const to = Math.min(FILE_MS, from + PIECE_MS);
      const words = saidIn(from, to).flatMap(({ beginMs, text }) => text.split(' ').map((word, i): [number, string, number] => [beginMs + i * 100, word, 95]));
      heard({ toMs: to, words });
    }
  }
  stop(): void {
    this.turn++;
  }
  rest(): void {}
}
