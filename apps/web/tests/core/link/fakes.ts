import type { CardBox, MakePeer, Peer, PeerEvents } from '../../../src/core/link/meeting';

/** One Drive, whose clock is an hour off. */
export class Box implements CardBox {
  files = new Map<string, { text: string; version: string }>();
  writes = 0;
  lists = 0;
  isDown = false;
  private check(): void {
    if (this.isDown) throw new TypeError('Failed to fetch');
  }
  async list() {
    this.check();
    this.lists++;
    return [...this.files].map(([name, { version }]) => ({ name, version }));
  }
  async get(name: string) {
    this.check();
    return this.files.get(name) ?? null;
  }
  async put(name: string, text: string) {
    this.check();
    this.writes++;
    const version = new Date(Date.now() + 3_600_000).toISOString();
    this.files.set(name, { text, version });
    return { version };
  }
  async del(name: string) {
    this.files.delete(name);
  }
}

/** Lines that open once an answer comes back to the offer it is for. */
export class Net {
  private seq = 0;
  private readonly ends = new Map<string, { on: PeerEvents; isOver: boolean }>();
  canMeet = true;
  offers = 0;
  make: MakePeer = (on) => {
    const end = { on, isOver: false };
    let key = '';
    let other: typeof end | undefined;
    const pair = (mine: string, theirs: string): void => {
      key = mine;
      this.ends.set(mine, end);
      other = this.ends.get(theirs);
    };
    const peer: Peer & { lose(): void } = {
      offer: async () => {
        this.offers++;
        key = `o${++this.seq}`;
        this.ends.set(key, end);
        return key;
      },
      answer: async (offer) => {
        pair(`a${offer}`, offer);
        return key;
      },
      accept: async (answer) => {
        other = this.ends.get(answer);
        if (!other || other.isOver || !this.canMeet) return;
        const to = other;
        queueMicrotask(() => (to.on.onOpen(), on.onOpen()));
      },
      send: (text) => {
        other ??= this.ends.get(`a${key}`);
        if (!other || other.isOver) return false;
        const to = other;
        queueMicrotask(() => !to.isOver && to.on.onText(text));
        return true;
      },
      close: () => {
        if (end.isOver) return;
        end.isOver = true;
        const to = other ?? this.ends.get(`a${key}`);
        if (to && !to.isOver) queueMicrotask(() => !to.isOver && ((to.isOver = true), to.on.onClosed()));
      },
      lose: () => void (end.isOver = true),
    };
    return peer;
  };
}
