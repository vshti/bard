/** The Rust part of the Windows app, as the screens see it. The only import of Tauri. `apps/windows/src/shell.rs` has the same names. */
import { Channel, invoke } from '@tauri-apps/api/core';
import type { SleepTimer } from '../../core/player/rules';
import type { DownloadedPart, NativeDownload, NativeDownloads } from '../capacitor/bridge';
import type { AuthState, DownloadsFolder, Habits, Scribe, WindowAct } from '../types';

/** A media key, or a press on what Windows shows of Bard. */
export type Press = { action: Exclude<MediaSessionAction, 'seekto'> } | { action: 'seekto'; seekTime: number };
export type ShellEvent = ({ type: 'media' } & Press) | ({ type: 'download' } & NativeDownload) | { type: 'window'; maximized: boolean } | { type: 'sleep'; timer: SleepTimer } | { type: 'quit' };
export type Playback = 'none' | 'paused' | 'playing';

export interface Shell {
  /** One page at a time hears of what happens: the one that asked last. */
  listen(cb: (e: ShellEvent) => void): Promise<void>;
  /** `key`: the end of the Client ID. `adds`: Google lets Bard put new files into Drive. */
  account(): Promise<{ state: AuthState; key: string | null; adds: boolean }>;
  setKey(id: string, secret: string): Promise<void>;
  /** For the listener's other devices, when they ask for it. */
  googleKey(): Promise<{ id: string; secret: string } | null>;
  /** Resolves once Google has given access, in the user's own browser. Rejects with a text. `add`: for new files too. */
  signIn(add: boolean): Promise<void>;
  openSignInAgain(): Promise<void>;
  giveUpSignIn(): Promise<void>;
  signOut(): Promise<void>;
  /** `refused`: a token that Drive didn't take. Rejects with `needs-ui` or `network`. */
  token(refused: string | null): Promise<string>;
  mediaNames(names: { title: string; artist: string; album: string }): Promise<void>;
  /** An empty one takes it away. */
  mediaCover(picture: Uint8Array): Promise<void>;
  mediaPlaying(playing: Playback): Promise<void>;
  /** In seconds, of the file that plays. */
  mediaPlace(place: { position: number; duration: number; rate: number }): Promise<void>;
  download(book: { bookId: string; parts: DownloadedPart[] }): Promise<void>;
  /** Also one that is still on its way. */
  removeDownload(bookId: string): Promise<void>;
  downloads(): Promise<NativeDownloads>;
  /** The connection is back. */
  online(): Promise<void>;
  downloadsFolder(): Promise<DownloadsFolder>;
  /** Asks the listener. Resolves with where they lie then, also when nothing was chosen. */
  chooseDownloadsFolder(): Promise<DownloadsFolder>;
  /** From Hardcover's site only. Rejects with the status, or with 0. */
  picture(url: string): Promise<ArrayBuffer>;
  /** Asks the listener where. False: they chose nothing. `name`: plain ASCII. */
  saveFile(name: string, file: Uint8Array): Promise<boolean>;
  /** After `quit`: the place is on its way. */
  quitReady(): Promise<void>;
  actOnWindow(act: WindowAct): Promise<void>;
  /** From the small player at the tray. */
  showBard(): Promise<void>;
  /** The small player stays when something else is clicked, and opens where it was left. */
  pinned(): Promise<boolean>;
  setPinned(on: boolean): Promise<void>;
  /** The small player has room for text or a choice above its controls. */
  sizePlayer(tall: boolean): Promise<void>;
  /** How large it is, in percent: 100 to 200. */
  playerSize(): Promise<number>;
  setPlayerSize(size: number): Promise<void>;
  version(): Promise<string>;
  /** The newer version there is, or null. Rejects with an `UpdateTrouble`, as the next two. */
  checkUpdate(): Promise<string | null>;
  loadUpdate(came: (part: number) => void): Promise<void>;
  /** Bard ends, and its installer starts the new one. */
  installUpdate(): Promise<void>;
  habits(): Promise<Habits>;
  setKeepInTray(on: boolean): Promise<void>;
  setStartWithWindows(on: boolean): Promise<void>;
  /** Plan 8: from the Credential Manager. */
  geminiKey(): Promise<string | null>;
  /** Null: forgets it. */
  setGeminiKey(key: string | null): Promise<void>;
}

type Heard = Parameters<Parameters<Scribe['writeDown']>[1]>[0];

export const shell: Shell = {
  listen: (cb) => invoke('listen', { events: new Channel<ShellEvent>(cb) }),
  account: () => invoke('account'),
  googleKey: () => invoke('google_key'),
  setKey: (id, secret) => invoke('set_key', { id, secret }),
  signIn: (add) => invoke('sign_in', { add }),
  openSignInAgain: () => invoke('open_sign_in_again'),
  giveUpSignIn: () => invoke('give_up_sign_in'),
  signOut: () => invoke('sign_out'),
  token: (refused) => invoke('token', { refused }),
  mediaNames: (names) => invoke('media_names', { names }),
  mediaCover: (picture) => invoke('media_cover', picture),
  mediaPlaying: (playing) => invoke('media_playing', { playing }),
  mediaPlace: (place) => invoke('media_place', { place }),
  download: (book) => invoke('download', { book }),
  removeDownload: (bookId) => invoke('remove_download', { bookId }),
  downloads: () => invoke('downloads'),
  online: () => invoke('online'),
  downloadsFolder: () => invoke('downloads_folder'),
  chooseDownloadsFolder: () => invoke('choose_downloads_folder'),
  picture: (url) => invoke('picture', { url }),
  saveFile: (name, file) => invoke('save_file', file, { headers: { name } }),
  quitReady: () => invoke('quit_ready'),
  actOnWindow: (act) => invoke('act_on_window', { act }),
  showBard: () => invoke('show_bard'),
  pinned: () => invoke('pinned'),
  setPinned: (on) => invoke('set_pinned', { on }),
  sizePlayer: (tall) => invoke('size_player', { tall }),
  playerSize: () => invoke('player_size'),
  setPlayerSize: (size) => invoke('set_player_size', { size }),
  version: () => invoke('version'),
  checkUpdate: () => invoke('check_update'),
  loadUpdate: (came) => invoke('load_update', { came: new Channel<number>(came) }),
  installUpdate: () => invoke('install_update'),
  habits: () => invoke('habits'),
  setKeepInTray: (on) => invoke('set_keep_in_tray', { on }),
  setStartWithWindows: (on) => invoke('set_start_with_windows', { on }),
  geminiKey: () => invoke('gemini_key'),
  setGeminiKey: (key) => invoke('set_gemini_key', { key }),
};

/** `scribe.rs`: the text of an audiobook. */
export const scribe: Scribe = {
  state: () => invoke('scribe'),
  loadModel: (ear, came) => invoke('load_model', { ear, came: new Channel<number>(came) }),
  removeModel: (ear) => invoke('remove_model', { ear }),
  async writeDown(task, heard) {
    // The answer can be here before the last words are: null ends them.
    let over = (): void => {};
    const last = new Promise<void>((done) => (over = done));
    await invoke('write_down', { task, heard: new Channel<Heard | null>((piece) => (piece ? heard(piece) : over())) });
    await last;
  },
  stop: () => void invoke('stop_writing').catch(() => {}),
  rest: () => void invoke('rest_scribe').catch(() => {}),
};
