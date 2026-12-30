/** Plan 6.3: one sentence out of a sound, to its very end and no further. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebClips } from '../../../src/platform/web/clips';

class FakeAudio extends EventTarget {
  paused = true;
  seeking = false;
  readyState = 0;
  currentTime = 0;
  playbackRate = 1;
  volume = 1;
  loads: string[] = [];
  refuse: Error | null = null;
  set src(url: string) {
    this.loads.push(url);
    this.readyState = 0;
    this.currentTime = 0;
    this.playbackRate = 1;
  }
  async play(): Promise<void> {
    if (this.refuse) throw this.refuse;
    this.paused = false;
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    queueMicrotask(() => this.tell('pause'));
  }
  tell(name: string): void {
    this.dispatchEvent(new Event(name));
  }
  ready(): void {
    this.readyState = 4;
    this.tell('loadedmetadata');
    this.tell('playing');
  }
  pass(ms: number): void {
    vi.advanceTimersByTime(0);
    this.currentTime += (ms * this.playbackRate) / 1000;
    vi.advanceTimersByTime(ms);
  }
}

let audio: FakeAudio;
let clips: WebClips;
const clip = (over = {}) => ({ source: { fileId: 'f', url: '/a' }, beginMs: 3_000, endMs: 5_000, rate: 1, volume: 1, ...over });
const track = (p: Promise<void>) => {
  const seen = { how: '' };
  p.then(() => (seen.how = 'over'), () => (seen.how = 'failed'));
  return seen;
};
const turn = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  audio = new FakeAudio();
  clips = new WebClips(() => audio as unknown as HTMLAudioElement);
});
afterEach(() => vi.useRealTimers());

it('starts at its begin and ends at its end, at the speed of the book', async () => {
  const seen = track(clips.play(clip({ rate: 2 })));
  audio.ready();
  expect(audio.currentTime).toBe(3);
  audio.pass(900);
  await turn();
  expect(seen.how).toBe('');
  audio.pass(100);
  await turn();
  expect(seen.how).toBe('over');
  expect(audio.paused).toBe(true);
});

it('the next one ends it, and does not load the same sound again', async () => {
  const first = track(clips.play(clip()));
  audio.ready();
  const second = track(clips.play(clip({ beginMs: 7_000, endMs: 8_000 })));
  await turn();
  expect([first.how, second.how]).toEqual(['over', '']);
  expect(audio.currentTime).toBe(7);
  expect(audio.loads).toEqual(['/a']);
  expect(audio.paused).toBe(false);
  clips.stop();
  await turn();
  expect(second.how).toBe('over');
});

it('a pause from outside ends it', async () => {
  const seen = track(clips.play(clip()));
  audio.ready();
  audio.pause();
  await turn();
  expect(seen.how).toBe('over');
});

it('a sound that cannot be read, or a browser that refuses, is told, and the next try loads it anew', async () => {
  const seen = track(clips.play(clip()));
  audio.tell('error');
  await turn();
  expect(seen.how).toBe('failed');
  audio.refuse = new Error('no');
  const again = track(clips.play(clip()));
  await turn();
  expect(again.how).toBe('failed');
  expect(audio.loads).toEqual(['/a', '/a']);
});
