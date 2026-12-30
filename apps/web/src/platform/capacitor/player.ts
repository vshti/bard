import type { SleepTimer } from '../../core/player/rules';
import type { MediaMeta, PlatformPlayer, PlayerActionHandlers, PlayerState, PlaySource, Silence } from '../types';
import { tintOfBlob } from '../../ui/theme/coverTint';
import type { CoverTint, Handoff, NativeEvent, Trouble } from './bridge';
import type { NativeLink } from './nativeLink';

type PositionCb = (partIndex: number, offsetMs: number, atMs?: number) => void;
type StateCb = (s: PlayerState) => void;
type PartCb = (partIndex: number) => void;

/** As base64, the only way over the bridge. */
export async function readImage(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** The colours the player shows for it; null when they can't be told. */
export async function readTint(url: string, bookId: string): Promise<CoverTint | null> {
  const tint = await tintOfBlob(await (await fetch(url)).blob(), bookId);
  return tint && { tint1: tint.tint1, tint2: tint.tint2, accent: tint.accent, accentOn: tint.accentOn };
}

/**
 * Plan 3.1: the player of the Android app. The native part plays; this only passes commands and events on. One
 * that comes when the player is not the screens' does nothing, and nothing is heard of it. Only `load` and `seek`
 * reject, when they went wrong otherwise: the player is not where they lead.
 */
export class NativePlayer implements PlatformPlayer {
  /** Android has its own volume keys. */
  readonly canSetVolume = false;
  readonly canFade = true;
  readonly canVisualize = false;

  private readonly positionCbs = new Set<PositionCb>();
  private readonly stateCbs = new Set<StateCb>();
  private readonly partEndedCbs = new Set<PartCb>();
  private readonly troubleCbs = new Set<(t: Trouble | null) => void>();
  private readonly silenceCbs = new Set<(why: Silence | null) => void>();
  private handlers: PlayerActionHandlers | null = null;
  private last: PlayerState = 'idle';
  private spot: { partIndex: number; offsetMs: number } | null = null;
  /** Moves of the screens under way: where they lead is known from them, and not listening yet. */
  private moving = 0;
  private effects: { skipSilence: boolean; volumeBoost: boolean } | null = null;
  /** The cover that the native part has, or is about to get: the book and the address. */
  private cover = '';

  constructor(
    private readonly link: NativeLink,
    private readonly read: (url: string) => Promise<string> = readImage,
    private readonly tint: (url: string, bookId: string) => Promise<CoverTint | null> = readTint,
  ) {
    link.on('position', ({ partIndex, offsetMs, atMs }) => {
      this.spot = { partIndex, offsetMs };
      if (this.moving === 0) for (const cb of this.positionCbs) cb(partIndex, offsetMs, atMs);
    });
    link.on('state', (e) => this.onState(e));
    link.on('trouble', ({ trouble }) => this.troubleCbs.forEach((cb) => cb(trouble)));
    link.on('silence', ({ why }) => this.silenceCbs.forEach((cb) => cb(why)));
    link.on('partEnded', ({ partIndex }) => this.partEndedCbs.forEach((cb) => cb(partIndex)));
    link.on('action', (e) => this.onAction(e));
    // Until then it had those of the last hand-off.
    link.on('taken', () => this.sendEffects());
  }

  private onState({ state, wants, trouble }: Extract<NativeEvent, { type: 'state' }>): void {
    // A pause while it opens a file: the controller would take the opening for playing on.
    if ((state === 'loading' || state === 'idle') && !wants && this.last === 'playing') this.tellState('paused');
    this.tellState(state);
    for (const cb of this.troubleCbs) cb(trouble);
  }
  private tellState(s: PlayerState): void {
    this.last = s;
    for (const cb of this.stateCbs) cb(s);
  }

  private onAction(e: Extract<NativeEvent, { type: 'action' }>): void {
    const h = this.handlers;
    if (!h) return;
    if (e.action === 'play') h.play();
    else if (e.action === 'pause') h.pause();
    else if (e.action === 'back') h.seekBackward();
    else if (e.action === 'forward') h.seekForward();
    else if (e.action === 'seek') h.seekTo(e.offsetMs, e.partIndex);
    else if (e.action === 'extendSleep') h.extendSleep?.();
    else h.setSleep?.(timerOf(e.sleep));
  }

  async load(sources: PlaySource[], partIndex: number, offsetMs: number): Promise<void> {
    if (!sources[partIndex]) throw new RangeError(`no part at index ${partIndex}`);
    this.spot = null;
    const sounds = sources.flatMap(({ fileId, inside }) => (inside ? [[fileId, inside] as const] : []));
    const inside = sounds.length > 0 ? { inside: Object.fromEntries(sounds) } : {};
    const guessed = sources.flatMap(({ fileId, uneven }) => (uneven ? [[fileId, uneven] as const] : []));
    const uneven = guessed.length > 0 ? { uneven: Object.fromEntries(guessed) } : {};
    await this.move('load', this.link.command('load', { fileIds: sources.map((s) => s.fileId), partIndex, offsetMs, ...inside, ...uneven }));
  }
  async seek(partIndex: number, offsetMs: number): Promise<void> {
    await this.move('seek', this.link.command('seek', { partIndex, offsetMs }));
  }
  private async move(what: string, done: ReturnType<NativeLink['command']>): Promise<void> {
    this.moving++;
    try {
      if ((await done) === 'failed') throw new Error(`${what} failed`);
    } finally {
      this.moving--;
    }
  }
  async play(): Promise<void> {
    await this.link.command('play');
  }
  /** Resolves once the place it stopped at was told. */
  async pause(): Promise<void> {
    await this.link.command('pause');
  }
  where(): { partIndex: number; offsetMs: number } | null {
    return this.spot;
  }
  async setRate(rate: number): Promise<void> {
    await this.link.command('setRate', { rate });
  }
  /** Only the sleep timer uses it. */
  async setVolume(volume: number): Promise<void> {
    await this.link.command('setVolume', { volume });
  }
  setEffects(effects: { skipSilence: boolean; volumeBoost: boolean }): void {
    this.effects = effects;
    this.sendEffects();
  }
  private sendEffects(): void {
    if (this.effects) void this.link.command('setEffects', this.effects);
  }

  /** The names come with the hand-off. The cover goes by itself: once per book, and after an edit. */
  setMetadata({ bookId, artworkUrl }: MediaMeta): void {
    if (bookId === undefined) return;
    const had = this.cover.startsWith(`${bookId}\n`);
    if (!artworkUrl && !had) return; // it may still come
    const cover = `${bookId}\n${artworkUrl ?? ''}`;
    if (cover === this.cover) return;
    this.cover = cover;
    void this.sendCover(cover, bookId, artworkUrl);
  }
  private async sendCover(cover: string, bookId: string, url: string | undefined): Promise<void> {
    try {
      const base64 = url ? await this.read(url) : null;
      const tint = url ? await this.tint(url, bookId).catch(() => null) : null;
      if (this.cover === cover) await this.link.putCover(bookId, base64, tint);
    } catch {
      if (this.cover === cover) this.cover = ''; // the next change of chapter tries again
    }
  }

  setActionHandlers(h: PlayerActionHandlers): void {
    this.handlers = h;
  }

  /** Why it stopped by itself, with each state; null when it did not. */
  onTrouble(cb: (t: Trouble | null) => void): () => void {
    this.troubleCbs.add(cb);
    return () => this.troubleCbs.delete(cb);
  }

  onSilence(cb: (why: Silence | null) => void): () => void {
    this.silenceCbs.add(cb);
    return () => this.silenceCbs.delete(cb);
  }

  on(ev: 'position', cb: PositionCb): () => void;
  on(ev: 'state', cb: StateCb): () => void;
  on(ev: 'partEnded', cb: PartCb): () => void;
  on(ev: 'position' | 'state' | 'partEnded', cb: PositionCb | StateCb | PartCb): () => void {
    const all = (ev === 'position' ? this.positionCbs : ev === 'state' ? this.stateCbs : this.partEndedCbs) as Set<unknown>;
    all.add(cb);
    return () => all.delete(cb);
  }
}

function timerOf(sleep: Handoff['sleep']): SleepTimer {
  if (sleep?.kind !== 'minutes') return sleep;
  return { kind: 'minutes', minutes: Math.max(1, Math.round((sleep.endsAtMs - Date.now()) / 60_000)) };
}
