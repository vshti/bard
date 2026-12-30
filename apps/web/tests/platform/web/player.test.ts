// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebPlayer } from '../../../src/platform/web/player';
import type { PlaySource, PlayerState } from '../../../src/platform/types';

/**
 * jsdom has no media playback, so the tests drive `WebPlayer` through a stub
 * audio element: `play`/`pause` are recorded, `currentTime`/`duration` are
 * plain fields, and `loadedmetadata`/`ended`/`error` are dispatched manually.
 */
class StubAudio {
  src = '';
  currentTime = 0;
  duration = 0;
  playbackRate = 1;
  volume = 1;
  playCalls = 0;
  pauseCalls = 0;
  playImpl: () => Promise<void> = () => Promise.resolve();

  private readonly handlers = new Map<string, Set<(e: Event) => void>>();

  play(): Promise<void> {
    this.playCalls += 1;
    return this.playImpl();
  }

  pause(): void {
    this.pauseCalls += 1;
  }

  addEventListener(type: string, cb: (e: Event) => void): void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (e: Event) => void): void {
    this.handlers.get(type)?.delete(cb);
  }

  emit(type: string): void {
    for (const cb of [...(this.handlers.get(type) ?? [])]) cb(new Event(type));
  }
}

const sources: PlaySource[] = [
  { fileId: 'f1', url: 'https://app.test/bard/stream/f1?ext=m4b&size=1000' },
  { fileId: 'f2', url: 'https://app.test/bard/stream/f2?ext=m4b&size=1000' },
  { fileId: 'f3', url: 'https://app.test/bard/stream/f3?ext=m4b&size=1000' },
];

const originalUserAgent = navigator.userAgent;
const originalMaxTouchPoints = navigator.maxTouchPoints;

function makeStub(): StubAudio {
  return new StubAudio();
}

function stubMediaSession(): {
  handlers: Map<string, (d?: { seekTime?: number }) => void>;
  setPositionState: ReturnType<typeof vi.fn>;
} {
  const handlers = new Map<string, (d?: { seekTime?: number }) => void>();
  const setPositionState = vi.fn();
  const session = {
    metadata: null as unknown,
    positionState: null as unknown,
    setActionHandler: (action: string, h: ((d?: { seekTime?: number }) => void) | null): void => {
      if (h === null) handlers.delete(action);
      else handlers.set(action, h);
    },
    setPositionState,
  };
  Object.defineProperty(navigator, 'mediaSession', { configurable: true, value: session });
  return { handlers, setPositionState };
}

describe('WebPlayer', () => {
  let player: WebPlayer;
  let stub: StubAudio;

  beforeEach(() => {
    stub = makeStub();
    player = new WebPlayer(stub as unknown as HTMLAudioElement);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).mediaSession;
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: originalUserAgent });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: originalMaxTouchPoints,
    });
    document.head.replaceChildren();
  });

  it('load sets src, applies the offset once metadata arrives, and moves loading → paused', async () => {
    const states: PlayerState[] = [];
    player.on('state', (s) => states.push(s));

    await player.load(sources, 0, 5000);
    expect(stub.src).toBe(sources[0].url);
    expect(states).toEqual(['loading']);
    expect(stub.currentTime).toBe(0); // offset waits for metadata

    stub.emit('loadedmetadata');
    expect(stub.currentTime).toBe(5);
    expect(states).toEqual(['loading', 'paused']);
  });

  describe('an MP3 whose times are guesses', () => {
    // The browser says 1200 s; it is 600 s long, and half of its time is over after a tenth of its bytes.
    const uneven = { durationMs: 600_000, guessMs: 200_000, at: [0.1] };
    const list: PlaySource[] = [{ ...sources[0]!, uneven }, sources[1]!];
    const open = async (offsetMs: number, duration = 1200) => {
      await player.load(list, 0, offsetMs);
      stub.duration = duration;
      stub.emit('loadedmetadata');
    };

    it('is sent to where the place is in the file, and says the place', async () => {
      await open(300_000);
      expect(stub.currentTime).toBeCloseTo(120);
      expect(player.where()).toEqual({ partIndex: 0, offsetMs: expect.closeTo(300_000) });
      stub.currentTime += 30; // it plays on
      expect(player.where()!.offsetMs).toBeCloseTo(330_000);
      await player.seek(0, 450_000);
      expect(stub.currentTime).toBeCloseTo(660);
      expect(player.where()!.offsetMs).toBeCloseTo(450_000);
      await player.seek(0, 0);
      expect(player.where()!.offsetMs).toBe(0);
    });

    it('reports the place each second, and the real length to the system', async () => {
      vi.useFakeTimers();
      const { setPositionState } = stubMediaSession();
      const seen: number[] = [];
      player.on('position', (_, ms) => seen.push(ms));
      await open(300_000);
      await player.play();
      vi.advanceTimersByTime(1000);
      expect(seen).toEqual([300_000]);
      expect(setPositionState).toHaveBeenLastCalledWith({ duration: 600, position: expect.closeTo(300), playbackRate: 1 });
    });

    it('a place past the real end goes shortly before it', async () => {
      await open(900_000);
      expect(player.where()!.offsetMs).toBeCloseTo(590_000);
    });

    it('a browser that knows the real length is believed', async () => {
      await open(300_000, 601);
      expect(stub.currentTime).toBe(300);
      expect(player.where()!.offsetMs).toBe(300_000);
    });

    it('a guess that is near by chance is still a guess', async () => {
      const near = { durationMs: 600_000, guessMs: 603_000, at: [0.1] };
      await player.load([{ ...sources[0]!, uneven: near }], 0, 300_000);
      stub.duration = 603;
      stub.emit('loadedmetadata');
      expect(stub.currentTime).toBeCloseTo(60.3);
    });

    it('the next file has its own times', async () => {
      await open(300_000);
      stub.currentTime = 0;
      stub.emit('ended');
      stub.duration = 100;
      stub.emit('loadedmetadata');
      stub.currentTime = 5;
      expect(player.where()).toEqual({ partIndex: 1, offsetMs: 5_000 });
    });
  });

  it('load rejects an out-of-range part index', async () => {
    await expect(player.load(sources, 9, 0)).rejects.toThrow(RangeError);
  });

  it('at a part’s ended, the next source starts automatically and partEnded fires', async () => {
    const states: PlayerState[] = [];
    const ended: number[] = [];
    player.on('state', (s) => states.push(s));
    player.on('partEnded', (p) => ended.push(p));

    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');
    await player.play();
    expect(states).toEqual(['loading', 'paused', 'playing']);

    stub.emit('ended');
    expect(ended).toEqual([0]);
    expect(stub.src).toBe(sources[1].url);
    expect(states[states.length - 1]).toBe('loading');

    stub.emit('loadedmetadata');
    expect(stub.currentTime).toBe(0);
    expect(stub.playCalls).toBe(2); // auto-resumed
    await Promise.resolve(); // let the auto-resume play() continuation run
    expect(states[states.length - 1]).toBe('playing');
  });

  it('at the last part’s ended, state becomes ended', async () => {
    const states: PlayerState[] = [];
    const ended: number[] = [];
    player.on('state', (s) => states.push(s));
    player.on('partEnded', (p) => ended.push(p));

    await player.load(sources, 2, 0);
    stub.emit('loadedmetadata');
    await player.play();
    stub.emit('ended');

    expect(states).toEqual(['loading', 'paused', 'playing', 'ended']);
    expect(ended).toEqual([2]);
  });

  it('setRate survives a part swap', async () => {
    player.setRate(1.3);
    expect(stub.playbackRate).toBe(1.3);

    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');
    stub.emit('ended');

    expect(stub.playbackRate).toBe(1.3);
  });

  it('seek to a different part loads that source at the given offset', async () => {
    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');

    await player.seek(2, 5000);
    expect(stub.src).toBe(sources[2].url);
    stub.emit('loadedmetadata');
    expect(stub.currentTime).toBe(5);
  });

  it('seek while playing resumes playback once the new part is ready', async () => {
    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');
    await player.play();

    await player.seek(1, 1000);
    stub.emit('loadedmetadata');
    expect(stub.currentTime).toBe(1);
    expect(stub.playCalls).toBe(2);
  });

  it('a pause while the next file loads counts', async () => {
    const states: PlayerState[] = [];
    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');
    await player.play();
    stub.emit('ended'); // and the next file begins to load
    player.on('state', (s) => states.push(s));
    player.pause();
    stub.emit('loadedmetadata');
    expect([stub.playCalls, states]).toEqual([1, ['paused']]);
  });

  it('seek within the current part only moves currentTime', async () => {
    const states: PlayerState[] = [];
    player.on('state', (s) => states.push(s));
    await player.load(sources, 1, 0);
    stub.emit('loadedmetadata');

    await player.seek(1, 3000);
    expect(stub.src).toBe(sources[1].url);
    expect(stub.currentTime).toBe(3);
    expect(states).toEqual(['loading', 'paused']); // no reload
  });

  describe('a place past the end of its file (plan 1.6.1)', () => {
    it.each([
      ['well past it: shortly before the end', 60_000, 30],
      ['within a second of it: as asked, lengths may differ a little', 40_500, 40.5],
      ['before it: as asked', 39_000, 39],
    ])('%s', async (_name, offsetMs, expected) => {
      stub.duration = 40;
      await player.load(sources, 0, offsetMs);
      stub.emit('loadedmetadata');
      expect(stub.currentTime).toBe(expected);

      await player.seek(0, 0);
      await player.seek(0, offsetMs);
      expect(stub.currentTime).toBe(expected);
    });

    it('skipping forward in its last seconds does not go back', async () => {
      stub.duration = 40;
      await player.load(sources, 0, 35_000);
      stub.emit('loadedmetadata');
      await player.seek(0, 65_000);
      expect(stub.currentTime).toBe(35);
      expect(player.where()).toEqual({ partIndex: 0, offsetMs: 35_000 });
    });

    it('a file shorter than that starts at 0', async () => {
      stub.duration = 4;
      await player.load(sources, 0, 60_000);
      stub.emit('loadedmetadata');
      expect(stub.currentTime).toBe(0);
    });
  });

  it('emits position every second while playing and stops on pause', async () => {
    vi.useFakeTimers();
    const positions: Array<[number, number]> = [];
    player.on('position', (p, o) => positions.push([p, o]));

    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');
    await player.play();
    stub.currentTime = 5.2;

    vi.advanceTimersByTime(1000);
    expect(positions).toEqual([[0, 5200]]);
    vi.advanceTimersByTime(2000);
    expect(positions).toHaveLength(3);

    player.pause();
    vi.advanceTimersByTime(5000);
    expect(positions).toHaveLength(3);
  });

  it('preloads the next part with <link rel=preload> within 30 s of the end', async () => {
    vi.useFakeTimers();
    stub.duration = 40; // seconds
    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');
    await player.play();

    stub.currentTime = 5; // 35 s left — outside the window
    vi.advanceTimersByTime(1000);
    expect(document.head.querySelector('link[rel="preload"]')).toBeNull();

    stub.currentTime = 12; // 28 s left — inside the window
    vi.advanceTimersByTime(1000);
    const link = document.head.querySelector<HTMLLinkElement>('link[rel="preload"]');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('href')).toBe(sources[1].url);
  });

  it('an audio error moves the player to error state', async () => {
    const states: PlayerState[] = [];
    player.on('state', (s) => states.push(s));
    await player.load(sources, 0, 0);
    stub.emit('loadedmetadata');
    await player.play();

    stub.emit('error');
    expect(states[states.length - 1]).toBe('error');
  });

  it('registers Media Session handlers when navigator.mediaSession exists', async () => {
    vi.useFakeTimers();
    const { handlers, setPositionState } = stubMediaSession();
    vi.stubGlobal(
      'MediaMetadata',
      class {
        constructor(init: unknown) {
          Object.assign(this, init);
        }
      },
    );
    const actions = {
      play: vi.fn(),
      pause: vi.fn(),
      seekBackward: vi.fn(),
      seekForward: vi.fn(),
      previousTrack: vi.fn(),
      nextTrack: vi.fn(),
      seekTo: vi.fn(),
    };

    player.setMetadata({ title: 'T', artist: 'A', album: 'AL', artworkUrl: 'https://x.test/a.jpg' });
    player.setActionHandlers(actions);

    expect([...handlers.keys()].sort()).toEqual([
      'nexttrack',
      'pause',
      'play',
      'previoustrack',
      'seekbackward',
      'seekforward',
      'seekto',
    ]);
    const meta = (navigator as unknown as { mediaSession: { metadata: { title?: string } } }).mediaSession
      .metadata;
    expect(meta.title).toBe('T');

    handlers.get('seekbackward')?.();
    handlers.get('nexttrack')?.();
    handlers.get('seekto')?.({ seekTime: 42 });
    expect(actions.seekBackward).toHaveBeenCalledTimes(1);
    expect(actions.nextTrack).toHaveBeenCalledTimes(1);
    expect(actions.seekTo).toHaveBeenCalledWith(42_000);

    await player.load(sources, 0, 0);
    stub.duration = 40;
    stub.emit('loadedmetadata');
    await player.play();
    stub.currentTime = 3;
    vi.advanceTimersByTime(1000);
    expect(setPositionState).toHaveBeenCalledWith(
      expect.objectContaining({ duration: 40, position: 3, playbackRate: 1 }),
    );
  });

  it('does not throw when mediaSession is absent', () => {
    expect((navigator as unknown as { mediaSession?: unknown }).mediaSession).toBeUndefined();
    expect(() => {
      player.setMetadata({ title: 'T', artist: 'A', album: 'AL' });
      player.setActionHandlers({
        play: () => {},
        pause: () => {},
        seekBackward: () => {},
        seekForward: () => {},
        previousTrack: () => {},
        nextTrack: () => {},
        seekTo: () => {},
      });
    }).not.toThrow();
  });

  it('canSetVolume is false on iOS web and setVolume applies elsewhere', () => {
    expect(player.canSetVolume).toBe(true); // jsdom UA is not iOS
    player.setVolume(0.4);
    expect(stub.volume).toBe(0.4);

    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    });
    const iphoneStub = makeStub();
    const iphonePlayer = new WebPlayer(iphoneStub as unknown as HTMLAudioElement);
    expect(iphonePlayer.canSetVolume).toBe(false);
    iphonePlayer.setVolume(0.4);
    expect(iphoneStub.volume).toBe(1); // ignored on iOS

    // iPadOS 13+ reports a desktop macOS UA but exposes touch points.
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    });
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
    const padStub = makeStub();
    const padPlayer = new WebPlayer(padStub as unknown as HTMLAudioElement);
    expect(padPlayer.canSetVolume).toBe(false);
  });

  it('on() returns an unsubscribe function', async () => {
    const states: PlayerState[] = [];
    const off = player.on('state', (s) => states.push(s));
    await player.load(sources, 0, 0);
    expect(states).toEqual(['loading']);

    off();
    stub.emit('loadedmetadata');
    expect(states).toEqual(['loading']); // 'paused' never arrives
  });

  describe('pauses and plays that start outside the app (plan 1.1 Task 7, #11)', () => {
    async function playing(): Promise<PlayerState[]> {
      const states: PlayerState[] = [];
      player.on('state', (s) => states.push(s));
      await player.load(sources, 0, 0);
      stub.emit('loadedmetadata');
      await player.play();
      states.length = 0;
      return states;
    }

    it('a pause event the player did not ask for (lock screen, headphones) reports paused', async () => {
      const states = await playing();
      stub.emit('pause');
      expect(states).toEqual(['paused']);
    });

    it('a play event while paused (headphone button) reports playing', async () => {
      const states = await playing();
      stub.emit('pause');
      stub.emit('play');
      expect(states).toEqual(['paused', 'playing']);
    });

    it('the pause event that precedes a part ending is not a user pause', async () => {
      const states = await playing();
      (stub as unknown as { ended: boolean }).ended = true;
      stub.emit('pause');
      expect(states).toEqual([]);
    });

    it('a pause event while switching source is ignored', async () => {
      await player.load(sources, 0, 0);
      stub.emit('loadedmetadata');
      await player.play();
      const states: PlayerState[] = [];
      player.on('state', (s) => states.push(s));
      await player.seek(1, 0); // loading the next part
      stub.emit('pause');
      expect(states).toEqual(['loading']);
    });
  });
});
