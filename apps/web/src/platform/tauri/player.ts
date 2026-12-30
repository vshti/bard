import { WebPlayer } from '../web/player';
import type { MediaMeta, PlayerActionHandlers, PlayerState } from '../types';
import type { Playback, Press, Shell } from './bridge';

type Calls = Pick<Shell, 'mediaNames' | 'mediaCover' | 'mediaPlaying' | 'mediaPlace'>;

/** The sound comes from another address than the page, and Web Audio may only read it when it was asked for like this. */
function readableAudio(): HTMLAudioElement {
  const audio = new Audio();
  audio.crossOrigin = 'anonymous';
  return audio;
}

/** While a file loads, what was so before goes on: between two files of a book nothing stops. */
const PLAYBACK: Record<PlayerState, Playback | null> = { idle: 'none', loading: null, playing: 'playing', paused: 'paused', ended: 'paused', error: 'paused' };

/**
 * Plan 2.1: the web's player, with Windows' own media controls. The browser in the app has some too, but Windows would
 * show them under the browser's name; they are off.
 */
export class DesktopPlayer extends WebPlayer {
  private handlers: PlayerActionHandlers | null = null;
  private cover: string | null = null;
  private playback: Playback = 'none';

  constructor(private readonly shell: Calls, createAudio: () => HTMLAudioElement = readableAudio) {
    super(createAudio(), { createRoutedElement: createAudio });
    this.tell('none'); // the page before this one may have played
    this.on('state', (s) => {
      const next = PLAYBACK[s] ?? (this.playback === 'none' ? 'paused' : null);
      if (next && next !== this.playback) this.tell(next);
    });
  }

  private tell(playback: Playback): void {
    this.playback = playback;
    void this.shell.mediaPlaying(playback).catch(() => {});
  }

  override setMetadata({ title, artist, album, artworkUrl }: MediaMeta): void {
    void this.shell.mediaNames({ title, artist, album }).catch(() => {});
    const url = artworkUrl ?? '';
    if (url === this.cover) return;
    this.cover = url;
    void (url ? fetch(url).then((r) => r.arrayBuffer()) : Promise.resolve(new ArrayBuffer(0)))
      .then((bytes) => (this.cover === url ? this.shell.mediaCover(new Uint8Array(bytes)) : undefined))
      .catch((e: unknown) => console.warn('bard: Windows shows no cover:', e));
  }

  /** Until the length of the new file is known, that of the one before would be wrong. */
  override async load(...what: Parameters<WebPlayer['load']>): Promise<void> {
    await super.load(...what);
    this.showPlace({ duration: 0, position: 0, playbackRate: 1 });
  }

  override setActionHandlers(h: PlayerActionHandlers): void {
    this.handlers = h;
  }

  /** A media key, or a press on what Windows shows. */
  press(e: Press): void {
    const h = this.handlers;
    if (!h) return;
    switch (e.action) {
      case 'play': return h.play();
      case 'pause': return h.pause();
      case 'seekbackward': return h.seekBackward();
      case 'seekforward': return h.seekForward();
      case 'previoustrack': return h.previousTrack();
      case 'nexttrack': return h.nextTrack();
      case 'seekto': return h.seekTo(e.seekTime * 1000);
    }
  }

  protected override showPlace(place: { duration: number; position: number; playbackRate: number }): void {
    void this.shell.mediaPlace({ position: place.position, duration: place.duration, rate: place.playbackRate }).catch(() => {});
  }
}
