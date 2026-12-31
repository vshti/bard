/**
 * Web Audio effects glue (plan Task 18, addendum A16): skip-silence,
 * volume-boost and calmer loud scenes for the web player.
 *
 * `createMediaElementSource` permanently routes an element through Web Audio,
 * and iOS suspends Web Audio in the background — which would stop playback on
 * a locked screen. So effects run on a **separate** routed element while the
 * page is visible; on `visibilitychange → hidden` (iOS only) playback hands
 * over to the plain, unrouted element at the same position and rate, and
 * hands back when visible again, once the context is running.
 *
 * Silence detection taps an `AnalyserNode` (fftSize 2048) **before** the gain
 * stage: boosting must not turn silence into signal. Every 50 ms the buffer
 * is classified by `isSilent` and fed to `SilenceSkipper`; once silence has
 * lasted long enough the routed element runs at `userRate × 2.5` until sound
 * returns.
 */

import calmScript from './calm.worklet?worker&url';

/** Playback multiplier applied while a silence pause is being skipped. */
export const FAST_FACTOR = 2.5;

/** Silence sampling period (A16). */
const SAMPLE_INTERVAL_MS = 50;

/** Default silence floor in dBFS, per the plan. */
const DEFAULT_THRESHOLD_DB = -45;

/**
 * True when the frame is below `thresholdDb` (dBFS). Digital zero is −∞ dB,
 * hence silently true; an empty frame counts as silence.
 */
export function isSilent(samples: Float32Array, thresholdDb = DEFAULT_THRESHOLD_DB): boolean {
  if (samples.length === 0) return true;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  const rms = Math.sqrt(sum / samples.length);
  if (rms <= 1e-7) return true;
  return 20 * Math.log10(rms) < thresholdDb;
}

/**
 * Remembers when the current silence run started; returns `'fast'` once the
 * run has lasted at least `minSilenceMs`, `'normal'` before that and after
 * sound returns.
 */
export class SilenceSkipper {
  private silenceStartMs: number | null = null;

  constructor(private readonly minSilenceMs = 600) {}

  feed(silent: boolean, nowMs: number): 'normal' | 'fast' {
    if (!silent) {
      this.silenceStartMs = null;
      return 'normal';
    }
    if (this.silenceStartMs === null) this.silenceStartMs = nowMs;
    return nowMs - this.silenceStartMs >= this.minSilenceMs ? 'fast' : 'normal';
  }
}

export interface EffectsSettings {
  skipSilence: boolean;
  volumeBoost: boolean;
  calmLoud: boolean;
}

export interface RigDeps {
  createAudioContext?: () => AudioContext;
  createRoutedElement?: () => HTMLAudioElement;
  createCalm?: (ctx: AudioContext) => Promise<AudioWorkletNode>;
  /** Override the iOS detection (tests); default is the plan's UA + touch rule. */
  iosHandover?: boolean;
  /**
   * Notified whenever the active playback element changes. Plan 1.2 Task 6:
   * with a handler, the rig only mirrors src/time/rate; the handler owns the
   * play state (`wasPlaying`) and the position once the target has loaded.
   */
  onSwap?: (active: HTMLAudioElement, wasPlaying: boolean, atSec: number) => void;
}

async function createCalm(ctx: AudioContext): Promise<AudioWorkletNode> {
  await ctx.audioWorklet.addModule(calmScript);
  return new AudioWorkletNode(ctx, 'bard-calm');
}

/** iOS web detection per the plan: iOS-ish UA *and* touch points present. */
function defaultIosHandover(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPad|iPhone|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
}

export class EffectsRig {
  private routed: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private calm: AudioWorkletNode | null = null;
  /** The context whose calm part is on its way, or is there. */
  private calmAsked: AudioContext | null = null;
  private calmLoud = false;
  private analyser: AnalyserNode | null = null;
  private loop: ReturnType<typeof setInterval> | null = null;
  private readonly skipper = new SilenceSkipper();
  private userRate = 1;
  private enabled = false;
  private boost = false;
  private skipSilence = false;
  /** Plan 1.3 Task 4: the visualizer reason to keep the graph alive. */
  private visualizerRequested = false;
  /** True once the graph has been built for the visualizer; never torn down. */
  private visualizerGraphUsed = false;
  private activeEl: HTMLAudioElement;

  constructor(
    private readonly plain: HTMLAudioElement,
    private readonly deps: RigDeps = {},
  ) {
    this.activeEl = plain;
    if (this.iosHandover()) {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  // ---------------------------------------------------------------- public

  /**
   * Plan 1.1 Task 6 (#17): an AudioContext made outside a user gesture starts
   * suspended and plays silence. So turning effects on only *records* the
   * wish; the graph is built in `beforePlay()` (called from the user's play)
   * — or right away when audio is already playing, since then the toggle
   * itself was the gesture.
   */
  setEffects(e: EffectsSettings): void {
    const on = e.skipSilence || e.volumeBoost || e.calmLoud;
    this.calmLoud = e.calmLoud;
    this.boost = e.volumeBoost;
    this.skipSilence = e.skipSilence;
    if (on && !this.enabled) {
      this.enabled = true;
      if (!this.activeEl.paused) this.enableGraphMidPlayback();
    } else if (!on && this.enabled) {
      // Plan 1.3 Task 4: keep the graph when the visualizer has used it.
      if (this.visualizerGraphUsed) {
        this.enabled = false;
        // A kept graph must not keep boosting: sync the gain to the settings.
        if (this.gain) this.gain.gain.value = this.boost ? 2 : 1;
        this.updateLoop(false);
        // Do NOT call disableGraph: the graph stays for the visualizer.
      } else {
        this.enabled = false;
        this.disableGraph();
      }
    }
    // Plan 1.3 Task 4: a kept graph can outlive an effects change, so
    // re-sync the gain whenever effects are on and the graph exists.
    if (on && this.gain) this.gain.gain.value = this.boost ? 2 : 1;
    this.updateLoop(e.skipSilence);
    this.updateCalm();
  }

  /**
   * Plan 1.3 Task 4: the visualizer reason to build and keep the graph.
   * Once built for the visualizer, the graph is never torn down — turning
   * the visualizer off just stops reading from it.
   */
  setVisualizer(on: boolean): void {
    this.visualizerRequested = on;
    if (on) {
      this.visualizerGraphUsed = true;
      // Build the graph if not yet built, or if already playing.
      if (!this.ctx) {
        if (!this.activeEl.paused) this.enableGraphMidPlayback();
        // else: deferred to beforePlay()
      }
    }
  }

  /**
   * Plan 1.3 Task 4: fill `into` with the analyser's byte-frequency data and
   * return the context's sampleRate, or 0 when there is no analyser or the
   * active element is the plain one (no graph, or iOS hidden handover).
   */
  readFrequency(into: Uint8Array<ArrayBuffer>): number {
    if (!this.analyser || !this.ctx) return 0;
    if (this.activeEl === this.plain) return 0; // plain element: no Web Audio signal
    this.analyser.getByteFrequencyData(into);
    return this.ctx.sampleRate;
  }

  /**
   * Call synchronously at the start of every user-initiated play(): builds
   * the graph on first use and swaps to the routed element (so its first
   * play() — the A11 unlock — is inside the gesture), and resumes a context
   * the browser suspended.
   *
   * Plan 1.3 fix F1: only *building* depends on the effects or the visualizer
   * being on. A kept graph still carries the sound after both are off, so an
   * existing context is always resumed.
   */
  beforePlay(): void {
    if (this.ctx) this.resumeRouted();
    else if (this.enabled || this.visualizerRequested) this.enableGraph();
  }

  /** The browser refused to start the routed element: go back to the plain one. */
  fallBackToPlain(): void {
    this.swapTo(this.plain);
  }

  /** The controller's current speed; the fast-forward mode multiplies it. */
  setUserRate(rate: number): void {
    this.userRate = rate;
  }

  get active(): HTMLAudioElement {
    return this.activeEl;
  }

  dispose(): void {
    this.updateLoop(false);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.disableGraph();
  }

  // -------------------------------------------------------------- internal

  private iosHandover(): boolean {
    return this.deps.iosHandover ?? defaultIosHandover();
  }

  /** From the user's play(): swap at once, so the routed element is unlocked inside the tap (A11). */
  private enableGraph(): void {
    this.buildGraph();
    void this.ctx?.resume().catch(() => {});
    if (this.routed && !this.hiddenOnIos()) this.swapTo(this.routed);
    this.updateLoop(this.skipSilence);
  }

  /**
   * While a book is already playing (the player opened, or an effect was
   * switched on) we may be outside a tap, where a new context can refuse to
   * start. The plain element keeps the sound until the context really runs.
   */
  private enableGraphMidPlayback(): void {
    this.buildGraph();
    this.resumeRouted();
    this.updateLoop(this.skipSilence);
  }

  private buildGraph(): void {
    if (!this.ctx) {
      const createCtx = this.deps.createAudioContext ?? ((): AudioContext => new AudioContext());
      this.ctx = createCtx();
      const createRouted =
        this.deps.createRoutedElement ?? ((): HTMLAudioElement => document.createElement('audio'));
      this.routed = createRouted();
      const source = (this.source = this.ctx.createMediaElementSource(this.routed));
      this.gain = this.ctx.createGain();
      const compressor = this.ctx.createDynamicsCompressor();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      // Tap before the gain stage: boosting must not mask silence.
      source.connect(this.analyser);
      source.connect(this.gain);
      this.gain.gain.value = this.boost ? 2 : 1;
      this.gain.connect(compressor);
      compressor.connect(this.ctx.destination);
      this.updateCalm();
    }
  }

  /** Before the boost, which is for the quiet parts. Its script is loaded with the first book that wants it. */
  private updateCalm(): void {
    this.calm?.port.postMessage(this.calmLoud);
    const { ctx } = this;
    if (!ctx || !this.calmLoud || this.calmAsked === ctx) return;
    this.calmAsked = ctx;
    void (this.deps.createCalm ?? createCalm)(ctx).then(
      (calm) => {
        if (this.ctx !== ctx || !this.source || !this.gain) return;
        this.calm = calm;
        calm.port.postMessage(this.calmLoud);
        calm.connect(this.gain);
        this.source.connect(calm);
        this.source.disconnect(this.gain);
      },
      (err: unknown) => {
        if (this.calmAsked === ctx) this.calmAsked = null; // the next change tries again
        console.warn('bard: loud scenes stay as they are:', err);
      },
    );
  }

  private disableGraph(): void {
    this.updateLoop(false);
    if (this.activeEl === this.routed && this.routed) this.swapTo(this.plain);
    this.analyser?.disconnect();
    this.gain?.disconnect();
    this.calm?.disconnect();
    this.calm = this.source = this.calmAsked = null;
    this.routed = null;
    this.analyser = null;
    this.gain = null;
    if (this.ctx) {
      void this.ctx.close().catch(() => {
        // Already closed; nothing to do.
      });
      this.ctx = null;
    }
  }

  /** Move playback between the two elements, keeping position and rate. */
  private swapTo(target: HTMLAudioElement): void {
    const from = this.activeEl;
    if (from === target) return;
    const atSec = from.currentTime;
    const wasPlaying = !from.paused;
    // Keep both elements on the same source so the swap is seamless.
    if (target.src !== from.src) target.src = from.src;
    target.currentTime = atSec;
    target.playbackRate = from.playbackRate;
    this.activeEl = target;
    if (this.deps.onSwap) {
      this.deps.onSwap(target, wasPlaying, atSec);
      return;
    }
    if (wasPlaying) {
      from.pause();
      void target.play();
    }
  }

  private readonly onVisibilityChange = (): void => {
    // Plan 1.3 Task 4: a kept graph (visualizer used, effects now off) must
    // hand over too — iOS suspends Web Audio in the background either way.
    if (!this.routed) return;
    if (document.visibilityState === 'hidden') {
      // iOS suspends Web Audio in the background: play plain instead.
      if (this.activeEl === this.routed) this.swapTo(this.plain);
    } else {
      this.resumeRouted();
    }
  };

  /**
   * Plan 1.3 fix F2: wake the context, and hand playback back to the routed
   * element only once it is really running — a suspended one plays silence.
   * If it won't wake, the plain element plays on (a flat wave beats silence)
   * and the next play() tries again from inside the gesture.
   */
  private resumeRouted(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const swapIfRunning = (): void => {
      // The page may have been hidden, or the graph torn down, meanwhile.
      if (this.ctx !== ctx || !this.routed || this.hiddenOnIos()) return;
      if (ctx.state === 'running') this.swapTo(this.routed);
    };
    const resumed = ctx.resume();
    swapIfRunning();
    void resumed.then(swapIfRunning, () => {});
  }

  private hiddenOnIos(): boolean {
    return this.iosHandover() && typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private updateLoop(skipSilence: boolean): void {
    const want = skipSilence && this.enabled && this.analyser !== null;
    if (want && this.loop === null) {
      this.loop = setInterval(this.sample, SAMPLE_INTERVAL_MS);
    } else if (!want && this.loop !== null) {
      clearInterval(this.loop);
      this.loop = null;
    }
  }

  private readonly sample = (): void => {
    if (!this.analyser || !this.routed) return;
    const buf = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    const mode = this.skipper.feed(isSilent(buf), Date.now());
    this.routed.playbackRate = mode === 'fast' ? this.userRate * FAST_FACTOR : this.userRate;
  };
}