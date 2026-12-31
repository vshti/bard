// @vitest-environment jsdom
/**
 * Plan 1.2 Task 6 (I4): WebPlayer and the effects rig swapping elements.
 *
 * The stub element behaves like a browser's: setting `src` starts a new load
 * (currentTime back to 0, no metadata), a seek before metadata is dropped,
 * and `loadedmetadata` fires when the test calls `loaded()`. pause()/play()
 * fire their events.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { WebPlayer } from '../../../src/platform/web/player';
import type { PlayerState } from '../../../src/platform/types';

class El extends EventTarget {
  private _src = '';
  private _t = 0;
  readyState = 0;
  paused = true;
  ended = false;
  playbackRate = 1;
  duration = 600;
  volume = 1;
  get src(): string {
    return this._src;
  }
  set src(v: string) {
    this._src = v;
    this._t = 0;
    this.readyState = 0;
  }
  get currentTime(): number {
    return this._t;
  }
  set currentTime(v: number) {
    if (this.readyState >= 1) this._t = v; // dropped before metadata
  }
  loaded(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('loadedmetadata'));
  }
  play(): Promise<void> {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
  advance(sec: number): void {
    this._t += sec;
  }
}

/**
 * A context with a real `state` (fix F1/F2): `suspend()` is what the browser
 * does behind our back; `resume()` only wakes it while `canResume` is true.
 */
function fakeCtx() {
  const ctx = {
    state: 'running' as string,
    canResume: true,
    destination: {},
    createMediaElementSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createGain: vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() })),
    createDynamicsCompressor: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createAnalyser: vi.fn(() => ({ fftSize: 2048, getFloatTimeDomainData: () => {}, connect: vi.fn(), disconnect: vi.fn() })),
    close: vi.fn(async () => {}),
    suspend: () => {
      ctx.state = 'suspended';
    },
    resume: vi.fn(async () => {
      if (!ctx.canResume) throw new Error('InvalidStateError');
      ctx.state = 'running';
    }),
  };
  return ctx;
}

/** Lets the rig's `resume().then(…)` settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

function setup(ios = false) {
  const ctx = fakeCtx();
  const plain = new El();
  const routed = new El();
  const player = new WebPlayer(plain as unknown as HTMLAudioElement, {
    iosHandover: ios,
    createAudioContext: () => ctx as unknown as AudioContext,
    createRoutedElement: () => routed as unknown as HTMLAudioElement,
  });
  const states: PlayerState[] = [];
  player.on('state', (s) => states.push(s));
  const positions: Array<[number, number]> = [];
  player.on('position', (p, o) => positions.push([p, o]));
  return { plain, routed, player, states, positions, ctx };
}

const SOURCES = [
  { fileId: 'p1', url: 'https://app.test/p1.mp3' },
  { fileId: 'p2', url: 'https://app.test/p2.mp3' },
];

function setVisibility(v: 'hidden' | 'visible'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
});

it('toggling skip silence mid-playback keeps position and playing state', async () => {
  const { plain, routed, player, states } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  expect(plain.currentTime).toBe(72);
  await player.play();
  plain.advance(30); // listened to 102 s
  states.length = 0;

  player.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false }); // playing: the toggle is the gesture
  routed.loaded();

  expect(routed.currentTime).toBe(102);
  expect(routed.paused).toBe(false);
  expect(plain.paused).toBe(true);
  expect(states).toEqual([]); // never reported paused or loading because of a swap
});

it('a swap in an MP3 whose times are guesses keeps the place', async () => {
  const { plain, routed, player } = setup();
  const uneven = { durationMs: 600_000, guessMs: 200_000, at: [0.1] };
  Object.assign(plain, { duration: 1200 });
  Object.assign(routed, { duration: 1200 });
  await player.load([{ ...SOURCES[0]!, uneven }], 0, 300_000);
  plain.loaded();
  expect(plain.currentTime).toBeCloseTo(120);
  await player.play();
  plain.advance(75);
  player.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false });
  routed.loaded();
  expect(player.where()!.offsetMs).toBeCloseTo(375_000);
  expect(routed.currentTime).toBeCloseTo(390);
});

it('iOS handover swap after a part boundary keeps position and playing state', async () => {
  const { plain, routed, player, states } = setup(true);
  await player.load(SOURCES, 0, 0);
  plain.loaded();
  player.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false });
  await player.play();
  routed.loaded();
  // Part 1 ends; part 2 starts on the routed element at 0, then plays on.
  routed.ended = true;
  routed.dispatchEvent(new Event('ended'));
  routed.ended = false;
  routed.loaded();
  await Promise.resolve();
  expect(routed.paused).toBe(false);
  routed.advance(40);
  states.length = 0;

  setVisibility('hidden');
  plain.loaded();

  expect(plain.src).toBe(SOURCES[1]!.url);
  expect(plain.currentTime).toBe(40);
  expect(plain.paused).toBe(false);
  expect(states).toEqual([]);
});

it('a seek before first play survives building the graph', async () => {
  const { plain, routed, player } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  player.setEffects({ skipSilence: true, volumeBoost: false, calmLoud: false }); // paused: deferred to play
  await player.seek(0, 50_000);
  await player.play();
  routed.loaded();
  expect(routed.currentTime).toBe(50);
  expect(routed.paused).toBe(false);
});

it('the save ticker keeps running across an effects swap', async () => {
  vi.useFakeTimers();
  const { plain, routed, player, positions } = setup();
  await player.load(SOURCES, 0, 0);
  plain.loaded();
  await player.play();
  vi.advanceTimersByTime(1000);
  const before = positions.length;
  player.setEffects({ skipSilence: false, volumeBoost: true, calmLoud: false });
  routed.loaded();
  routed.advance(5);
  vi.advanceTimersByTime(3000);
  expect(positions.length).toBeGreaterThanOrEqual(before + 3);
  expect(positions.at(-1)![1]).toBe(5000);
});

it('opening the player mid-playback (visualizer on) keeps the position and the 20 s save cadence', async () => {
  vi.useFakeTimers();
  const { plain, routed, player, states, positions } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  expect(plain.currentTime).toBe(72);
  await player.play();
  plain.advance(30); // listened to 102 s
  states.length = 0;

  // The visualizer turns on mid-playback: exactly one swap, position kept.
  player.setVisualizer?.(true);
  routed.loaded();

  expect(routed.currentTime).toBe(102);
  expect(routed.paused).toBe(false);
  expect(plain.paused).toBe(true);
  expect(states).toEqual([]); // never reported paused or loading because of a swap

  // The 20 s save cadence survives: position events keep flowing.
  const before = positions.length;
  routed.advance(5);
  vi.advanceTimersByTime(3000);
  expect(positions.length).toBeGreaterThanOrEqual(before + 3);
  expect(positions.at(-1)![1]).toBe(107_000);

  // A second open does not swap again.
  player.setVisualizer?.(true);
  routed.loaded();
  expect(routed.currentTime).toBe(107);
});

it('play after closing the player resumes a suspended context', async () => {
  const { plain, routed, player, ctx } = setup();
  await player.load(SOURCES, 0, 0);
  plain.loaded();
  player.setVisualizer(true); // the player opens
  await player.play();
  routed.loaded();
  player.setVisualizer(false); // and closes
  player.pause();
  ctx.suspend(); // the browser suspends an idle context

  await player.play(); // the mini player's play button
  await settle();

  expect(routed.paused).toBe(false);
  expect(ctx.state).toBe('running');
});

/** iPad, visualizer on, playing at 40 s, then locked: iOS suspends the context. */
async function lockedWhilePlaying() {
  const s = setup(true);
  await s.player.load(SOURCES, 0, 0);
  s.plain.loaded();
  s.player.setVisualizer(true);
  await s.player.play();
  s.routed.loaded();
  s.routed.advance(40);
  setVisibility('hidden');
  s.plain.loaded();
  s.ctx.suspend();
  s.plain.advance(5); // the lock screen plays on to 45 s
  s.states.length = 0;
  return s;
}

it('unlock resumes the context before swapping back', async () => {
  const { plain, routed, ctx, states } = await lockedWhilePlaying();
  let stateAtSwap = '';
  routed.addEventListener('play', () => (stateAtSwap = ctx.state));

  setVisibility('visible');
  await settle();
  routed.loaded();

  expect(stateAtSwap).toBe('running');
  expect(routed.paused).toBe(false);
  expect(routed.currentTime).toBe(45);
  expect(plain.paused).toBe(true);
  expect(states).toEqual([]);
});

it('unlock stays on the plain element when the context will not resume', async () => {
  const { plain, routed, ctx, states } = await lockedWhilePlaying();
  ctx.canResume = false;

  setVisibility('visible');
  await settle();

  expect(ctx.resume).toHaveBeenCalled();
  expect(plain.paused).toBe(false);
  expect(plain.currentTime).toBe(45);
  expect(routed.paused).toBe(true);
  expect(states).toEqual([]);
});

it('a resume that lands after locking again does not swap back', async () => {
  const { plain, routed, ctx } = await lockedWhilePlaying();
  let land = (): void => {};
  ctx.resume.mockImplementationOnce(
    () =>
      new Promise<void>((r) => {
        land = () => {
          ctx.state = 'running';
          r();
        };
      }),
  );

  setVisibility('visible');
  setVisibility('hidden');
  land();
  await settle();

  expect(plain.paused).toBe(false);
  expect(routed.paused).toBe(true);
});

it('the next play returns to the routed element after a failed unlock', async () => {
  const { plain, routed, player, ctx } = await lockedWhilePlaying();
  ctx.canResume = false;
  setVisibility('visible');
  await settle();
  player.pause();
  ctx.canResume = true; // a tap is a gesture: iOS allows the resume now

  await player.play();
  await settle();
  routed.loaded();

  expect(routed.paused).toBe(false);
  expect(routed.currentTime).toBe(45);
  expect(plain.paused).toBe(true);
});

it('volume survives an element swap', async () => {
  const { plain, routed, player } = setup(true);
  await player.load(SOURCES, 0, 0);
  plain.loaded();
  player.setVolume(0.2); // the desktop bar, before the player opens
  await player.play();
  let volumeAtPlay = -1;
  routed.addEventListener('play', () => (volumeAtPlay = routed.volume));

  player.setVisualizer(true); // plain → routed
  routed.loaded();
  expect(volumeAtPlay).toBe(0.2); // never a moment at full volume

  player.setVolume(0.1); // a sleep fade, say
  setVisibility('hidden'); // routed → plain
  expect(plain.volume).toBe(0.1);
});

it('swapping again before the new element has loaded keeps the position', async () => {
  const { plain, routed, player } = setup(true);
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  await player.play();
  plain.advance(30); // 102 s

  player.setVisualizer(true); // plain → routed, whose metadata is still loading
  setVisibility('hidden'); // locked right away: routed → plain

  expect(routed.readyState).toBe(0);
  expect(plain.currentTime).toBe(102);
  expect(plain.paused).toBe(false);
});

it('no position is reported as 0 while the swapped-in element is still loading', async () => {
  vi.useFakeTimers();
  const { plain, player, positions } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  await player.play();
  positions.length = 0;

  player.setVisualizer(true); // the routed element takes 3 s to load
  vi.advanceTimersByTime(3000);

  expect(positions.length).toBe(3);
  expect(positions.every(([, ms]) => ms === 72_000)).toBe(true);
});

it('a seek while the swapped-in element is loading wins over the old position', async () => {
  const { plain, routed, player } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  await player.play();
  player.setVisualizer(true);
  await player.seek(0, 200_000);
  routed.loaded();
  expect(routed.currentTime).toBe(200);
});

it('a seek past the end of the file while the swapped-in element is loading: shortly before the end', async () => {
  const { plain, routed, player } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  await player.play();
  player.setVisualizer(true);
  Object.assign(routed, { duration: 100 });
  await player.seek(0, 200_000);
  routed.loaded();
  expect(routed.currentTime).toBe(90);
});

it('opening the player mid-playback stays on the plain element until the context runs', async () => {
  const { plain, routed, player, ctx } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  await player.play();
  ctx.suspend(); // a new context starts suspended outside a tap
  ctx.canResume = false;

  player.setVisualizer(true);
  await settle();
  expect(plain.paused).toBe(false); // sound goes on, the wave stays flat
  expect(routed.paused).toBe(true);

  ctx.canResume = true;
  await player.play(); // the next tap wakes it
  await settle();
  expect(routed.paused).toBe(false);
  expect(plain.paused).toBe(true);
});

it('a routed element the browser refuses to start hands back to the plain one', async () => {
  const { plain, routed, player, states } = setup();
  await player.load(SOURCES, 0, 72_000);
  plain.loaded();
  await player.play();
  plain.advance(30); // 102 s
  routed.play = () => Promise.reject(new DOMException('no gesture', 'NotAllowedError'));
  states.length = 0;

  player.setVisualizer(true);
  await settle();

  expect(plain.paused).toBe(false);
  expect(plain.currentTime).toBe(102);
  expect(states).toEqual([]); // the app never saw a pause or an error
});

/** As a browser's: play() waits for the data, and a pause meanwhile ends it. */
function slow(el: El): void {
  let waits: { yes: () => void; no: (e: unknown) => void } | null = null;
  const { pause, loaded } = el;
  el.play = () => {
    el.paused = false;
    el.dispatchEvent(new Event('play'));
    return el.readyState >= 1 ? Promise.resolve() : new Promise<void>((yes, no) => (waits = { yes, no }));
  };
  el.pause = () => {
    pause.call(el);
    waits?.no(new DOMException('interrupted by pause()', 'AbortError'));
    waits = null;
  };
  el.loaded = () => {
    loaded.call(el);
    if (!el.paused) waits?.yes();
    waits = null;
  };
}

it('the player opening while a book is still about to start takes over, and it counts as playing', async () => {
  const { plain, routed, player, states } = setup();
  slow(plain);
  slow(routed);
  await player.load(SOURCES, 0, 72_000);
  const started = player.play(); // its file is on its way
  player.setVisualizer(true);
  await settle();
  expect(plain.paused).toBe(true);
  routed.loaded();
  await started;

  expect(routed.paused).toBe(false);
  expect(routed.currentTime).toBe(72);
  expect(states.at(-1)).toBe('playing');
});

it('a pause while the taken over start is on its way ends it', async () => {
  const { plain, routed, player, states } = setup();
  slow(plain);
  slow(routed);
  await player.load(SOURCES, 0, 0);
  const started = player.play().catch((e: DOMException) => e.name);
  player.setVisualizer(true);
  await settle();
  player.pause();
  routed.loaded();
  expect(await started).toBe('AbortError');
  expect(routed.paused).toBe(true);
  expect(states.at(-1)).toBe('paused');
});

it('refused while it takes over a start: the plain one starts after all', async () => {
  const { plain, routed, player, states } = setup();
  slow(plain);
  routed.play = () => Promise.reject(new DOMException('no gesture', 'NotAllowedError'));
  await player.load(SOURCES, 0, 0);
  const started = player.play();
  player.setVisualizer(true);
  await settle();
  plain.loaded();
  await started;
  expect(plain.paused).toBe(false);
  expect(states.at(-1)).toBe('playing');
});
