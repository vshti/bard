import type { Clip, ClipPlayer } from '../types';

/** So near to its end a clip is over: a timer is no more exact. */
const NEAR_MS = 5;

/** Plan 6.3: one more `<audio>`, for a sentence at a time. The player's own never hears of it. */
export class WebClips implements ClipPlayer {
  private el: HTMLAudioElement | null = null;
  private url: string | null = null;
  private finish: ((err?: unknown) => void) | null = null;

  constructor(private readonly createAudio: () => HTMLAudioElement = () => new Audio()) {}

  play({ source: { url }, beginMs, endMs, rate, volume }: Clip): Promise<void> {
    this.stop();
    const el = (this.el ??= this.createAudio());
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const seek = (): void => void (el.currentTime = beginMs / 1000);
      /** `timeupdate` alone comes four times a second: the next sentence would begin. */
      const watch = (): void => {
        clearTimeout(timer);
        const leftMs = endMs - el.currentTime * 1000;
        if (leftMs <= NEAR_MS) finish();
        else if (!el.paused && !el.seeking) timer = setTimeout(watch, Math.max(NEAR_MS, leftMs / rate));
      };
      const onPause = (): void => void (el.paused && finish()); // from outside: the headphones are gone
      const onEnded = (): void => finish();
      const onError = (): void => finish(new Error('the sound could not be read'));
      const heard = { loadedmetadata: seek, timeupdate: watch, playing: watch, seeked: watch, pause: onPause, ended: onEnded, error: onError };
      const finish = (err?: unknown): void => {
        if (this.finish !== finish) return;
        this.finish = null;
        clearTimeout(timer);
        for (const [name, cb] of Object.entries(heard)) el.removeEventListener(name, cb);
        el.pause();
        if (err === undefined) return resolve();
        this.url = null; // to be loaded anew
        reject(err);
      };
      this.finish = finish;
      for (const [name, cb] of Object.entries(heard)) el.addEventListener(name, cb);
      if (this.url !== url) {
        this.url = url;
        el.src = url;
      } else if (el.readyState >= 1) seek();
      el.playbackRate = rate;
      el.volume = volume;
      el.play().catch(finish); // at once, as a browser wants it of a tap
    });
  }

  stop(): void {
    this.finish?.();
  }
}
