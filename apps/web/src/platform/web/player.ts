/**
 * Web audio player (Task 12) — one `<audio>` element, no Web Audio (spec §5.3).
 *
 * Per addendum A11 the element is never recreated: on `ended` the `src` is
 * swapped in place (keeping `playbackRate`), and the next part is warmed with
 * a `<link rel="preload">` about 30 s before the current part ends instead of
 * being buffered in a second element. `position` is emitted every second
 * while playing; Media Session metadata, action handlers and
 * `setPositionState` are wired when the browser supports them (A12: volume is
 * not settable on iOS web).
 */
import { shareAt } from '../../core/media/uneven';
import { isIOSWeb } from './ios';
import type {
  MediaMeta,
  PlatformPlayer,
  PlayerActionHandlers,
  PlayerState,
  PlaySource,
} from '../types';
import type { Uneven } from '../../core/media/uneven';
import { EffectsRig, type RigDeps } from './effects';

const POSITION_INTERVAL_MS = 1000;
const PRELOAD_WINDOW_MS = 30_000;

// iOS web keeps `HTMLMediaElement.volume` read-only (A12): see `isIOSWeb`.

/** Read lengths and the audio's own may differ by less than this. */
const PAST_END_MS = 1_000;

/** Where a place past the end of its file goes: this long before the end. */
const BEFORE_END_MS = 10_000;

/** A player whose length for an uneven MP3 is this close to the real one has read all of it: its times are right. */
const SAME_LENGTH = 0.01;

const isRefusal = (err: unknown): boolean => err instanceof DOMException && err.name === 'NotAllowedError';

export class WebPlayer implements PlatformPlayer {
  readonly canSetVolume: boolean;

  private readonly plainAudio: HTMLAudioElement;
  private audio: HTMLAudioElement;
  private rig: EffectsRig | null = null;
  private sources: PlaySource[] = [];
  private partIndex = 0;
  private state: PlayerState = 'idle';
  private rate = 1;
  private metadataReady = false;
  private pendingOffsetMs = 0;
  /**
   * How far the place is ahead of the element's own time. Only in an uneven MP3 it isn't 0: there the element takes a
   * time for a share of the file, so it is sent to where the place really is, and counts on from a time of its own.
   */
  private aheadMs = 0;
  private autoResume = false;
  /**
   * Plan 1.2 Task 6 (I4): each `applySource` load gets a token; only the
   * `loadedmetadata` of the current load seeks to `pendingOffsetMs` and
   * reports state. A load caused by an effects swap carries none.
   */
  private loadToken = 0;
  private pendingLoad: number | null = null;
  /** Where a swapped-in element must start once its metadata is in. */
  private swapSeekSec: number | null = null;
  /** An element that took over while it played, or was about to. */
  private swapStart: { el: HTMLAudioElement; started: Promise<void> } | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private preloadLink: HTMLLinkElement | null = null;

  private readonly positionCbs = new Set<(partIndex: number, offsetMs: number) => void>();
  private readonly stateCbs = new Set<(s: PlayerState) => void>();
  private readonly partEndedCbs = new Set<(partIndex: number) => void>();

  /** `rigDeps`: test seam for the effects rig (AudioContext, routed element, iOS rule). */
  constructor(
    audio?: HTMLAudioElement,
    private readonly rigDeps: Omit<RigDeps, 'onSwap'> = {},
  ) {
    this.plainAudio = audio ?? new Audio();
    this.audio = this.plainAudio;
    this.canSetVolume = !isIOSWeb();
    this.audio.addEventListener('loadedmetadata', this.onLoadedMetadata);
    this.audio.addEventListener('ended', this.onEnded);
    this.audio.addEventListener('error', this.onError);
    this.audio.addEventListener('pause', this.onElementPause);
    this.audio.addEventListener('play', this.onElementPlay);
  }

  // ---------------------------------------------------------------- public

  async load(sources: PlaySource[], partIndex: number, offsetMs: number): Promise<void> {
    const source = sources[partIndex];
    if (!source) throw new RangeError(`no part at index ${partIndex}`);
    this.sources = sources;
    this.partIndex = partIndex;
    this.stopTicker();
    this.applySource(source, offsetMs, false);
  }

  async play(): Promise<void> {
    // Plan 1.1 Task 6: synchronously, inside the gesture, before play().
    this.rig?.beforePlay();
    // Until the file's first data is there, the rig can move this very start to another element (the player opens and
    // wants its wave). That ends it here, and the other one's start is the one that counts.
    let el = this.audio;
    let started = el.play();
    for (;;) {
      try {
        await started;
        break;
      } catch (err) {
        if (this.audio === el && el !== this.plainAudio && this.swapStart?.el === el && isRefusal(err)) this.rig?.fallBackToPlain();
        if (this.audio === el) throw err;
        el = this.audio;
        started = this.swapStart?.el === el ? this.swapStart.started : el.play();
      }
    }
    this.setState('playing');
  }

  pause(): void {
    this.autoResume = false; // or the next file, which may be loading, would play
    this.audio.pause();
    this.setState('paused');
  }

  async seek(partIndex: number, offsetMs: number): Promise<void> {
    const source = this.sources[partIndex];
    if (!source) return; // stale index mid-interaction: ignore
    if (partIndex === this.partIndex && this.metadataReady) {
      // A swapped-in element may still be loading: start it here instead.
      if (this.swapSeekSec !== null) this.swapSeekSec = offsetMs / 1000;
      const at = this.withinAudio(offsetMs);
      // Forward past the end from its last seconds: that must not go back.
      this.goTo(at < offsetMs ? Math.max(at, Math.min(this.where()?.offsetMs ?? at, offsetMs)) : at);
      this.updatePositionState();
      return;
    }
    const wasPlaying = this.state === 'playing';
    this.partIndex = partIndex;
    this.applySource(source, offsetMs, wasPlaying);
  }

  where(): { partIndex: number; offsetMs: number } | null {
    if (!this.metadataReady || this.swapSeekSec !== null) return null;
    return { partIndex: this.partIndex, offsetMs: this.placeMs() };
  }

  setRate(rate: number): void {
    this.rate = rate;
    this.audio.playbackRate = rate;
    this.rig?.setUserRate(rate);
    if (this.metadataReady) this.updatePositionState();
  }

  /**
   * Skip-silence / volume-boost (plan Task 18). The rig builds the Web Audio
   * graph lazily and swaps the active element; `attachElement` moves this
   * player's listeners onto whichever element is playing.
   */
  setEffects(e: { skipSilence: boolean; volumeBoost: boolean }): void {
    if (!this.rig) {
      this.rig = new EffectsRig(this.plainAudio, {
        iosHandover: isIOSWeb(),
        ...this.rigDeps,
        onSwap: (el, wasPlaying, atSec) => this.onSwap(el, wasPlaying, atSec),
      });
    }
    this.rig.setEffects(e);
    this.rig.setUserRate(this.rate);
  }

  /** Plan 1.3 Task 4: turn the visualizer on/off; creates the rig if needed. */
  setVisualizer(on: boolean): void {
    if (!this.rig) {
      this.rig = new EffectsRig(this.plainAudio, {
        iosHandover: isIOSWeb(),
        ...this.rigDeps,
        onSwap: (el, wasPlaying, atSec) => this.onSwap(el, wasPlaying, atSec),
      });
    }
    this.rig.setVisualizer(on);
  }

  /** Plan 1.3 Task 4: fill `into` with frequency data; returns sampleRate or 0. */
  readFrequency(into: Uint8Array<ArrayBuffer>): number {
    if (!this.rig) return 0;
    return this.rig.readFrequency(into);
  }

  setVolume(v: number): void {
    if (!this.canSetVolume) return; // iOS web: volume is read-only (A12)
    this.audio.volume = v;
  }

  setMetadata(m: MediaMeta): void {
    const session = this.mediaSession();
    if (!session || typeof MediaMetadata === 'undefined') return;
    try {
      session.metadata = new MediaMetadata({
        title: m.title,
        artist: m.artist,
        album: m.album,
        artwork: m.artworkUrl ? [{ src: m.artworkUrl }] : [],
      });
    } catch {
      // The UA rejected the payload; lock-screen art is best-effort.
    }
  }

  setActionHandlers(h: PlayerActionHandlers): void {
    const session = this.mediaSession();
    if (!session) return;
    const set = (action: MediaSessionAction, fn: MediaSessionActionHandler): void => {
      try {
        session.setActionHandler(action, fn);
      } catch {
        // Action unsupported by this UA; ignore.
      }
    };
    set('play', () => h.play());
    set('pause', () => h.pause());
    set('seekbackward', () => h.seekBackward());
    set('seekforward', () => h.seekForward());
    set('previoustrack', () => h.previousTrack());
    set('nexttrack', () => h.nextTrack());
    // seekTime is seconds from the start of the current part; book-time
    // translation is the controller's job (Task 13).
    set('seekto', (details) => h.seekTo((details?.seekTime ?? 0) * 1000));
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

  // -------------------------------------------------------------- internal

  /**
   * Plan 1.2 Task 6: the rig moved playback to `el`. Our own state never
   * changes because of a swap: the old element is paused with our listeners
   * already off it, the new one starts where the old one was (or where a
   * load still in flight was going to start) and plays on if it was playing.
   */
  private onSwap(el: HTMLAudioElement, wasPlaying: boolean, atSec: number): void {
    const from = this.audio;
    // F3: the user's level (or a sleep fade) moves along, before any sound.
    el.volume = from.volume;
    this.attachElement(el);
    from.pause();
    if (this.pendingLoad === null) {
      // `from` may itself still be loading after an earlier swap: it reads 0
      // then, and the position it was heading for is the real one.
      this.swapSeekSec ??= atSec + this.aheadMs / 1000;
      if (el.readyState >= 1) this.applySwapSeek();
    }
    el.playbackRate = this.rate;
    this.swapStart = wasPlaying ? { el, started: el.play() } : null;
    this.swapStart?.started.catch((err: unknown) => this.onSwapRefused(el, err));
  }

  /**
   * A browser may refuse to start the routed element outside a tap. The plain
   * one was already playing, so it carries on; the next play() tries again.
   */
  private onSwapRefused(el: HTMLAudioElement, err: unknown): void {
    if (this.audio !== el || this.state !== 'playing') return; // swapped again, or paused meanwhile
    if (!isRefusal(err) || el === this.plainAudio) {
      this.setState('error');
      return;
    }
    this.rig?.fallBackToPlain();
    void this.audio.play().catch(() => this.setState('error'));
  }

  /**
   * Plan 1.6.1: a place past the end of its file, as the file was replaced by
   * a shorter one or its length was a guess: shortly before the end. At the end
   * it would go on to the next file, or finish the book, without being heard.
   */
  private withinAudio(offsetMs: number): number {
    const lengthMs = this.lengthMs();
    if (!(lengthMs > 0 && Number.isFinite(lengthMs)) || offsetMs <= lengthMs + PAST_END_MS) return offsetMs;
    return Math.max(0, lengthMs - BEFORE_END_MS);
  }

  /** Of the file that plays, if its times are guesses to this player. */
  private uneven(): Uneven | null {
    const { uneven } = this.sources[this.partIndex] ?? {};
    if (!uneven) return null;
    // A browser that has read the whole file knows it all. The guess may be near by chance, and then the nearer one tells.
    const [offMs, offGuessMs] = [uneven.durationMs, uneven.guessMs].map((ms) => Math.abs(this.audio.duration * 1000 - ms)) as [number, number];
    return offMs <= uneven.durationMs * SAME_LENGTH && offMs < offGuessMs ? null : uneven;
  }

  private lengthMs(): number {
    return this.uneven()?.durationMs ?? this.audio.duration * 1000;
  }

  private placeMs(): number {
    return this.audio.currentTime * 1000 + this.aheadMs;
  }

  private goTo(placeMs: number): void {
    const uneven = this.uneven();
    const guessMs = this.audio.duration * 1000;
    const timeMs = uneven && guessMs > 0 && Number.isFinite(guessMs) ? shareAt(uneven, placeMs) * guessMs : placeMs;
    this.audio.currentTime = timeMs / 1000;
    this.aheadMs = placeMs - timeMs;
  }

  private applySwapSeek(): void {
    if (this.swapSeekSec === null) return;
    try {
      this.goTo(this.withinAudio(this.swapSeekSec * 1000));
    } catch {
      // Not seekable yet; loadedmetadata retries.
      return;
    }
    this.swapSeekSec = null;
  }

  /** Rebind the media listeners when the rig swaps the active element. */
  private attachElement(el: HTMLAudioElement): void {
    if (el === this.audio) return;
    this.audio.removeEventListener('loadedmetadata', this.onLoadedMetadata);
    this.audio.removeEventListener('ended', this.onEnded);
    this.audio.removeEventListener('error', this.onError);
    this.audio.removeEventListener('pause', this.onElementPause);
    this.audio.removeEventListener('play', this.onElementPlay);
    this.audio = el;
    el.addEventListener('loadedmetadata', this.onLoadedMetadata);
    el.addEventListener('ended', this.onEnded);
    el.addEventListener('error', this.onError);
    el.addEventListener('pause', this.onElementPause);
    el.addEventListener('play', this.onElementPlay);
  }

  private applySource(source: PlaySource, offsetMs: number, autoResume: boolean): void {
    this.metadataReady = false;
    this.pendingOffsetMs = offsetMs;
    this.aheadMs = 0;
    this.autoResume = autoResume;
    this.pendingLoad = ++this.loadToken;
    this.swapSeekSec = null;
    this.removePreload();
    this.setState('loading');
    this.audio.playbackRate = this.rate; // persists across the swap (A11)
    this.audio.src = source.url;
  }

  private readonly onLoadedMetadata = (): void => {
    this.metadataReady = true;
    if (this.pendingLoad === null) {
      // An effects swap's load: start where playback was; state is unchanged.
      this.applySwapSeek();
      return;
    }
    this.pendingLoad = null;
    const offsetMs = this.pendingOffsetMs;
    this.pendingOffsetMs = 0;
    if (offsetMs > 0) {
      try {
        this.goTo(this.withinAudio(offsetMs));
      } catch {
        // Seek before metadata is a no-op in some UAs; drop it.
      }
    }
    this.updatePositionState(); // it may stay paused, and then no tick comes
    if (this.autoResume) {
      this.autoResume = false;
      void this.play().catch(() => this.setState('error'));
    } else if (this.state !== 'playing') {
      this.setState('paused');
    }
  };

  private readonly onEnded = (): void => {
    this.stopTicker();
    this.removePreload();
    const finished = this.partIndex;
    this.emitPartEnded(finished);
    if (finished < this.sources.length - 1) {
      this.partIndex = finished + 1;
      this.applySource(this.sources[this.partIndex], 0, true);
    } else {
      this.setState('ended');
    }
  };

  /**
   * Plan 1.1 Task 7 (#11): the element paused itself or was paused from
   * outside (lock screen, headphones, a phone call). Report it so the
   * controller runs its pause path (save, flush, pause start, ticker stop).
   * The pause that precedes `ended`, and pauses during a source switch, are
   * not user pauses.
   */
  private readonly onElementPause = (): void => {
    if (this.audio.ended || this.state !== 'playing') return;
    this.setState('paused');
  };

  /** The element started playing without `play()` (e.g. a headphone button). */
  private readonly onElementPlay = (): void => {
    if (this.state === 'paused') this.setState('playing');
  };

  private readonly onError = (): void => {
    this.stopTicker();
    this.setState('error');
  };

  private setState(s: PlayerState): void {
    if (this.state === s) return;
    this.state = s;
    this.emitState(s);
    if (s === 'playing') this.startTicker();
    else this.stopTicker();
  }

  private startTicker(): void {
    this.stopTicker();
    this.ticker = setInterval(this.tick, POSITION_INTERVAL_MS);
  }

  private stopTicker(): void {
    if (this.ticker !== null) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  private readonly tick = (): void => {
    if (this.state !== 'playing') return;
    this.emitPosition();
    this.updatePositionState();
    this.maybePreloadNext();
  };

  private emitPosition(): void {
    // While a swapped-in element loads it reads 0; the user is where the swap
    // will start. Never report a position they didn't reach.
    const offsetMs = Math.round(this.swapSeekSec !== null ? this.swapSeekSec * 1000 : this.placeMs());
    for (const cb of [...this.positionCbs]) cb(this.partIndex, offsetMs);
  }

  private emitState(s: PlayerState): void {
    for (const cb of [...this.stateCbs]) cb(s);
  }

  private emitPartEnded(partIndex: number): void {
    for (const cb of [...this.partEndedCbs]) cb(partIndex);
  }

  private updatePositionState(): void {
    const duration = this.lengthMs() / 1000;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const at = this.placeMs() / 1000;
    this.showPlace({ duration, position: this.uneven() ? Math.min(at, duration) : at, playbackRate: this.rate });
  }

  /** Where the system shows it. The Windows app has its own way. */
  protected showPlace(place: { duration: number; position: number; playbackRate: number }): void {
    try {
      this.mediaSession()?.setPositionState(place);
    } catch {
      // Invalid position state (e.g. duration 0 race); skip this tick.
    }
  }

  private maybePreloadNext(): void {
    const next = this.sources[this.partIndex + 1];
    if (!next || this.preloadLink) return;
    const lengthMs = this.lengthMs();
    if (!Number.isFinite(lengthMs) || lengthMs <= 0) return;
    const remainingMs = lengthMs - this.placeMs();
    if (remainingMs > PRELOAD_WINDOW_MS) return;
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'audio';
    link.href = next.url;
    document.head.appendChild(link);
    this.preloadLink = link;
  }

  private removePreload(): void {
    if (this.preloadLink) {
      this.preloadLink.remove();
      this.preloadLink = null;
    }
  }

  private mediaSession(): MediaSession | null {
    if (typeof navigator === 'undefined') return null;
    return navigator.mediaSession ?? null;
  }
}