// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EffectsRig, SilenceSkipper, isSilent } from '../../../src/platform/web/effects';
import { WebPlayer } from '../../../src/platform/web/player';

/**
 * jsdom has no Web Audio and no media playback, so the rig is driven through
 * stub elements and a fake `AudioContext` whose nodes are recorded mocks.
 */
class StubEl {
  src = '';
  currentTime = 0;
  playbackRate = 1;
  volume = 1;
  paused = true;
  playCalls = 0;
  pauseCalls = 0;

  play(): Promise<void> {
    this.paused = false;
    this.playCalls += 1;
    return Promise.resolve();
  }

  pause(): void {
    this.paused = true;
    this.pauseCalls += 1;
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

interface FakeCtx {
  state: AudioContextState;
  destination: object;
  createMediaElementSource: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
  createDynamicsCompressor: ReturnType<typeof vi.fn>;
  createAnalyser: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
}

function fakeCtx(): FakeCtx {
  return {
    state: 'running',
    destination: {},
    createMediaElementSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createGain: vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() })),
    createDynamicsCompressor: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createAnalyser: vi.fn(() => ({
      fftSize: 2048,
      getFloatTimeDomainData: (a: Float32Array): void => {
        a.fill(0);
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    close: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
  };
}

let rig: EffectsRig | null = null;

afterEach(() => {
  rig?.dispose();
  rig = null;
  vi.unstubAllGlobals();
});

function makeRig(
  plain: StubEl,
  routed: StubEl,
  ctx: FakeCtx,
  iosHandover: boolean,
): EffectsRig {
  rig = new EffectsRig(plain as unknown as HTMLAudioElement, {
    createAudioContext: () => ctx as unknown as AudioContext,
    createRoutedElement: () => routed as unknown as HTMLAudioElement,
    iosHandover,
  });
  return rig;
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('isSilent', () => {
  it('is true for digital silence', () => {
    expect(isSilent(new Float32Array(2048))).toBe(true);
  });

  it('is false for a 0.5-amplitude sine', () => {
    const samples = new Float32Array(2048);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin(i / 8);
    expect(isSilent(samples)).toBe(false);
  });
});

describe('SilenceSkipper', () => {
  it('stays normal for 500 ms of silence, goes fast at 700 ms, normal again on sound', () => {
    const skipper = new SilenceSkipper();
    expect(skipper.feed(true, 0)).toBe('normal');
    expect(skipper.feed(true, 500)).toBe('normal');
    expect(skipper.feed(true, 700)).toBe('fast');
    expect(skipper.feed(false, 800)).toBe('normal');
  });
});

describe('EffectsRig', () => {
  it('hands over to the plain element when the page hides on iOS', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    plain.src = 'https://app.test/f1.m4b';
    routed.src = 'https://app.test/f1.m4b';
    const ctx = fakeCtx();
    makeRig(plain, routed, ctx, true);

    rig!.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false });
    rig!.beforePlay(); // the graph is built in the play gesture (plan 1.1 Task 6)
    // The routed element becomes the active playback element.
    expect(ctx.createMediaElementSource).toHaveBeenCalledWith(routed);
    expect(routed.playbackRate).toBe(1);

    // Simulate playback mid-book on the routed element, then hide the page.
    routed.paused = false;
    routed.currentTime = 12.5;
    setVisibility('hidden');

    expect(plain.currentTime).toBe(12.5);
    expect(plain.playCalls).toBe(1); // the plain element plays on
    expect(routed.paused).toBe(true);

    // Coming back to the foreground hands playback back to the routed element.
    setVisibility('visible');
    expect(routed.currentTime).toBe(12.5);
    expect(routed.playCalls).toBe(1);
    expect(plain.paused).toBe(true);
  });

  it('does not hand over when the iOS flag is off', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    plain.src = 'https://app.test/f1.m4b';
    routed.src = 'https://app.test/f1.m4b';
    makeRig(plain, routed, fakeCtx(), false);

    rig!.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false });
    rig!.beforePlay();
    routed.paused = false;
    routed.currentTime = 9;
    setVisibility('hidden');

    // Web Audio keeps running in the background off iOS: no handover.
    expect(plain.playCalls).toBe(0);
    expect(routed.paused).toBe(false);
  });

  it('creates no AudioContext while effects are off, and gain 2.0 with boost on', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    const ctx = fakeCtx();
    makeRig(plain, routed, ctx, false);

    rig!.setEffects({ skipSilence: false, volumeBoost: false, calmLoud: false });
    expect(ctx.createMediaElementSource).not.toHaveBeenCalled();

    rig!.setEffects({ skipSilence: false, volumeBoost: true, calmLoud: false });
    rig!.beforePlay();
    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
    const gainNode = ctx.createGain.mock.results[0]!.value as { gain: { value: number } };
    expect(gainNode.gain.value).toBe(2);
  });
});

describe('WebPlayer.setEffects', () => {
  it('builds the audio graph only when an effect is enabled, at play()', async () => {
    const ctor = vi.fn(() => fakeCtx() as unknown as AudioContext);
    vi.stubGlobal('AudioContext', ctor);
    const stub = new StubEl();
    const player = new WebPlayer(stub as unknown as HTMLAudioElement);

    player.setEffects({ skipSilence: false, volumeBoost: false, calmLoud: false });
    expect(ctor).not.toHaveBeenCalled();

    player.setEffects({ skipSilence: true, volumeBoost: true, calmLoud: false });
    await player.play();
    expect(ctor).toHaveBeenCalledTimes(1);

    player.setEffects({ skipSilence: false, volumeBoost: false, calmLoud: false });
    expect(ctor).toHaveBeenCalledTimes(1); // turning off disposes, does not rebuild
  });
});
describe('AudioContext and the play gesture (plan 1.1 Task 6, #17)', () => {
  it('enabling effects while paused defers the AudioContext to the next play()', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    const ctx = fakeCtx();
    const create = vi.fn(() => ctx as unknown as AudioContext);
    rig = new EffectsRig(plain as unknown as HTMLAudioElement, {
      createAudioContext: create,
      createRoutedElement: () => routed as unknown as HTMLAudioElement,
      iosHandover: false,
    });
    rig.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false });
    expect(create).not.toHaveBeenCalled(); // not in a gesture yet

    rig.beforePlay(); // called synchronously from the user's play()
    expect(create).toHaveBeenCalledTimes(1);
    expect(ctx.createMediaElementSource).toHaveBeenCalledWith(routed);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(rig.active).toBe(routed as unknown as HTMLAudioElement);
  });

  it('calmer loud scenes go between the book and the boost, once their part is there', async () => {
    const ctx = fakeCtx();
    const calm = { port: { postMessage: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
    const createCalm = vi.fn(async () => calm as unknown as AudioWorkletNode);
    rig = new EffectsRig(new StubEl() as unknown as HTMLAudioElement, {
      createAudioContext: () => ctx as unknown as AudioContext,
      createRoutedElement: () => new StubEl() as unknown as HTMLAudioElement,
      createCalm,
      iosHandover: false,
    });
    const effects = { skipSilence: false, volumeBoost: true, calmLoud: false };
    rig.setEffects(effects);
    rig.beforePlay();
    expect(createCalm).not.toHaveBeenCalled(); // nobody loads it who doesn't want it
    rig.setEffects({ ...effects, calmLoud: true });
    rig.setEffects({ ...effects, calmLoud: true });
    await Promise.resolve();
    const source = ctx.createMediaElementSource.mock.results[0]!.value;
    const gain = ctx.createGain.mock.results[0]!.value;
    expect(createCalm).toHaveBeenCalledTimes(1);
    expect(source.connect).toHaveBeenLastCalledWith(calm);
    expect(calm.connect).toHaveBeenCalledWith(gain);
    expect(source.disconnect).toHaveBeenCalledWith(gain);
    expect(calm.port.postMessage).toHaveBeenLastCalledWith(true);
    rig.setEffects(effects);
    expect(calm.port.postMessage).toHaveBeenLastCalledWith(false);
  });

  it('every play() resumes an existing context (it may have been suspended)', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    const ctx = fakeCtx();
    makeRig(plain, routed, ctx, false);
    rig!.setEffects({ skipSilence: false, volumeBoost: true, calmLoud: false });
    rig!.beforePlay();
    rig!.beforePlay();
    rig!.beforePlay();
    expect(ctx.resume).toHaveBeenCalledTimes(3);
  });

  it('no effects: play() builds nothing', () => {
    const plain = new StubEl();
    const ctx = fakeCtx();
    makeRig(plain, new StubEl(), ctx, false);
    rig!.beforePlay();
    expect(ctx.createMediaElementSource).not.toHaveBeenCalled();
    expect(ctx.resume).not.toHaveBeenCalled();
  });

  it('WebPlayer.play() builds the graph and plays the routed element in the same call', async () => {
    const ctx = fakeCtx();
    const routed = new StubEl();
    vi.stubGlobal('AudioContext', vi.fn(() => ctx as unknown as AudioContext));
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'audio' ? (routed as unknown as HTMLElement) : realCreate(tag)) as typeof document.createElement);
    const plain = new StubEl();
    const player = new WebPlayer(plain as unknown as HTMLAudioElement);
    player.setEffects({ skipSilence: false, volumeBoost: true, calmLoud: false });
    expect(ctx.createMediaElementSource).not.toHaveBeenCalled();

    await player.play();
    expect(ctx.createMediaElementSource).toHaveBeenCalledWith(routed);
    expect(ctx.resume).toHaveBeenCalled();
    expect(routed.playCalls).toBe(1); // the A11 unlock happens inside the gesture
    expect(plain.playCalls).toBe(0);
    vi.restoreAllMocks();
  });
});

/**
 * Plan 1.3 Task 4: the visualizer reason for the graph. The fake context
 * grows a `getByteFrequencyData` and a `sampleRate` so `readFrequency` can
 * be tested against real analyser semantics.
 */
function fakeCtxWithFreq(): FakeCtx & { sampleRate: number; freqBuf: Uint8Array } {
  const base = fakeCtx();
  const freqBuf = new Uint8Array(1024);
  return Object.assign(base, {
    sampleRate: 48_000,
    freqBuf,
  });
}

describe('EffectsRig visualizer (plan 1.3 Task 4)', () => {
  /**
   * A rig whose fake context has sampleRate and a freqBuf. Returns both the
   * rig and the context: the rig's own `ctx` is only filled once the graph
   * is built, so asserting on it before the build would crash — and
   * pre-assigning it would defeat the rig's "build once" guard.
   */
  function rigWithFreq(
    plain: StubEl,
    routed: StubEl,
    iosHandover = false,
  ): { rig: EffectsRig; ctx: FakeCtx & { sampleRate: number; freqBuf: Uint8Array } } {
    const ctx = fakeCtxWithFreq();
    // Give the fake analyser a byte-frequency reader.
    (ctx.createAnalyser as ReturnType<typeof vi.fn>).mockImplementation(() => ({
      fftSize: 2048,
      getFloatTimeDomainData: (a: Float32Array): void => {
        a.fill(0);
      },
      getByteFrequencyData: (a: Uint8Array): void => {
        a.set(ctx.freqBuf.subarray(0, a.length));
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    const r = makeRig(plain, routed, ctx, iosHandover);
    return { rig: r, ctx };
  }

  it('visualizer on while playing builds the graph and swaps once, keeping currentTime and playing', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    plain.src = 'https://app.test/f1.m4b';
    routed.src = 'https://app.test/f1.m4b';
    const { rig: r, ctx } = rigWithFreq(plain, routed);

    // Simulate mid-playback on the plain element.
    plain.paused = false;
    plain.currentTime = 42.5;

    r.setVisualizer(true); // playing: the toggle is the gesture

    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);
    expect(routed.currentTime).toBe(42.5);
    expect(routed.paused).toBe(false);
    expect(plain.paused).toBe(true);

    // A second call does not swap again.
    r.setVisualizer(true);
    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);
  });

  it('visualizer off afterwards does not swap back', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    plain.src = 'https://app.test/f1.m4b';
    routed.src = 'https://app.test/f1.m4b';
    const { rig: r, ctx } = rigWithFreq(plain, routed);

    plain.paused = false;
    plain.currentTime = 10;
    r.setVisualizer(true);
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);

    r.setVisualizer(false);
    // The graph is kept: no swap back to the plain element.
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);
    expect(routed.paused).toBe(false);
    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
  });

  it('turning both effects off keeps the graph while the visualizer has been used', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    plain.src = 'https://app.test/f1.m4b';
    routed.src = 'https://app.test/f1.m4b';
    const { rig: r, ctx } = rigWithFreq(plain, routed);

    plain.paused = false;
    plain.currentTime = 5;
    r.setVisualizer(true);
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);

    // Both effects off: the graph stays (visualizer was used), no swap back.
    r.setEffects({ skipSilence: false, volumeBoost: false, calmLoud: false });
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);
    expect(routed.paused).toBe(false);
    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
  });

  it('readFrequency is 0 before the graph exists and the sampleRate after', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    plain.src = 'https://app.test/f1.m4b';
    routed.src = 'https://app.test/f1.m4b';
    const { rig: r, ctx } = rigWithFreq(plain, routed);

    const buf = new Uint8Array(1024);
    expect(r.readFrequency(buf)).toBe(0); // no graph yet

    // Playing first: the toggle while playing is the gesture that builds.
    plain.paused = false;
    plain.currentTime = 1;
    r.setVisualizer(true);

    expect(r.readFrequency(buf)).toBe(ctx.sampleRate);
  });

  it('iOS: hidden hands over to the plain element and visible hands back, with the visualizer on', () => {
    const plain = new StubEl();
    const routed = new StubEl();
    plain.src = 'https://app.test/f1.m4b';
    routed.src = 'https://app.test/f1.m4b';
    const { rig: r, ctx } = rigWithFreq(plain, routed, true);
    setVisibility('visible'); // a previous test may have left it hidden

    r.setVisualizer(true); // paused: deferred to beforePlay
    expect(ctx.createMediaElementSource).not.toHaveBeenCalled();

    r.beforePlay();
    expect(ctx.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);

    routed.paused = false;
    routed.currentTime = 33;

    setVisibility('hidden');
    expect(r.active).toBe(plain as unknown as HTMLAudioElement);
    expect(plain.currentTime).toBe(33);
    expect(plain.playCalls).toBe(1);

    setVisibility('visible');
    expect(r.active).toBe(routed as unknown as HTMLAudioElement);
    expect(routed.currentTime).toBe(33);
  });
});
