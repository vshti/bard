/** Without imports that only Node has: `tests/e2e/androidPage.ts` runs it in a browser. */
import type { MediaMeta, PlatformPlayer, PlayerActionHandlers, PlayerState, PlaySource } from '../../src/platform/types';

/** Recording `PlatformPlayer` stand-in; tests drive it via the emit helpers. */
export class FakePlayer implements PlatformPlayer {
  readonly canSetVolume = true;
  /** Every controller call, in order (e.g. `load`, `play`, `seek:0:15000`). */
  readonly calls: string[] = [];
  loaded: { sources: PlaySource[]; partIndex: number; offsetMs: number } | null = null;
  state: PlayerState = 'idle';
  rate = 1;
  volume = 1;
  metadata: MediaMeta | null = null;
  handlers: PlayerActionHandlers | null = null;
  effects: { skipSilence: boolean; volumeBoost: boolean } | null = null;

  private readonly positionCbs = new Set<(partIndex: number, offsetMs: number) => void>();
  private readonly stateCbs = new Set<(s: PlayerState) => void>();
  private readonly partEndedCbs = new Set<(partIndex: number) => void>();

  async load(sources: PlaySource[], partIndex: number, offsetMs: number): Promise<void> {
    this.calls.push('load');
    this.loaded = { sources, partIndex, offsetMs };
  }
  async play(): Promise<void> {
    this.calls.push('play');
  }
  pause(): void {
    this.calls.push('pause');
  }
  async seek(partIndex: number, offsetMs: number): Promise<void> {
    this.calls.push(`seek:${partIndex}:${offsetMs}`);
    if (this.loaded) {
      this.loaded.partIndex = partIndex;
      this.loaded.offsetMs = offsetMs;
    }
  }
  setRate(rate: number): void {
    this.calls.push(`rate:${rate}`);
    this.rate = rate;
  }
  setVolume(v: number): void {
    this.calls.push(`volume:${v}`);
    this.volume = v;
  }
  setMetadata(m: MediaMeta): void {
    this.metadata = m;
  }
  setActionHandlers(h: PlayerActionHandlers): void {
    this.handlers = h;
  }
  /** Task-18 hook: `bootstrap()` pushes the effect toggles here when present. */
  setEffects(e: { skipSilence: boolean; volumeBoost: boolean }): void {
    this.effects = e;
  }
  on(ev: 'position', cb: (partIndex: number, offsetMs: number) => void): () => void;
  on(ev: 'state', cb: (s: PlayerState) => void): () => void;
  on(ev: 'partEnded', cb: (partIndex: number) => void): () => void;
  on(ev: 'position' | 'state' | 'partEnded', cb: (...args: any[]) => void): () => void {
    if (ev === 'position') {
      const fn = cb as (partIndex: number, offsetMs: number) => void;
      this.positionCbs.add(fn);
      return () => {
        this.positionCbs.delete(fn);
      };
    }
    if (ev === 'state') {
      const fn = cb as (s: PlayerState) => void;
      this.stateCbs.add(fn);
      return () => {
        this.stateCbs.delete(fn);
      };
    }
    const fn = cb as (partIndex: number) => void;
    this.partEndedCbs.add(fn);
    return () => {
      this.partEndedCbs.delete(fn);
    };
  }

  /** Test hooks: simulate the browser's media events. */
  emitState(s: PlayerState): void {
    this.state = s;
    for (const cb of this.stateCbs) cb(s);
  }
  emitPosition(partIndex: number, offsetMs: number): void {
    for (const cb of this.positionCbs) cb(partIndex, offsetMs);
  }
  emitPartEnded(partIndex: number): void {
    for (const cb of this.partEndedCbs) cb(partIndex);
  }
}
