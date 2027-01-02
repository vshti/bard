/**
 * Plan 3.1 Task 10: the plugin as a page of the real app meets it: `FakeNative` and its player behind Capacitor's
 * bridge. Everything is copied on its way, as text. Events and answers go through one queue, each as a task of its
 * own, in the order in which they were sent; only the answer of `mayWrite` comes at once, before events that were sent
 * earlier, as it comes from a thread of its own. As in `Calls.kt` and `Stage.kt`, commands are refused while the player
 * isn't the page's, and what a headset asks for goes to the page only while its controller has the player.
 *
 * One for each page, on the one `FakeNative` of the phone.
 */
import type { BardPlugin, CoverTint, DownloadWhy, GivenBack, Handoff, NativeCode, DownloadedPart, NativeDownload, NativeDownloads, NativeEvent, NativeHeard, NativeNap, PhoneSettings, Progress, Trouble } from '../../src/platform/capacitor/bridge';
import type { Along, Ears, PhoneAsk, PhoneSpeech, PlayerState, UpdateTrouble, Voice, Watch } from '../../src/platform/types';
import type { MarkThere } from '../../src/app/marksElsewhere';
import type { FakeNative } from './fakeNative';

/** What is the phone's, and outlives a page. */
export interface Account {
  signedIn: boolean;
  /** Since before Bard took keys of the listener's own, and with none yet. */
  old: boolean;
  /** The listener's own Google key. */
  key: { id: string; secret: string } | null;
  /** Bard may add books. */
  adds: boolean;
  /** What Google says next time, and from then on. */
  token: 'ok' | 'needs-ui' | 'network';
  /** What the listener does on Google's screen. */
  grants: boolean;
  covers: Array<{ bookId: string; base64: string | null }>;
  /** Plan 3.2: the books on the phone, and those on their way in their order. `files`: every file of a wanted book. */
  whole: Map<string, { parts: DownloadedPart[]; bytes: number }>;
  loading: Map<string, NativeDownload & { files: string[]; parts?: DownloadedPart[]; title: string; byItself?: boolean }>;
  wifiOnly: boolean;
}
export const newAccount = (): Account => ({
  signedIn: true, old: false, key: { id: '12-abc.apps.googleusercontent.com', secret: 'GOCSPX-a-made-up-secret' }, adds: false, token: 'ok', grants: true, covers: [], whole: new Map(), loading: new Map(), wifiOnly: true,
});

export type Method = keyof BardPlugin;

/** How long the page may take to act on Back. */
const BACK_MS = 1_000;

/** Longer than the page waits for a command. */
export const LATE_MS = 7_000;

const rejection = (code: NativeCode): Error => Object.assign(new Error(code), { code });
const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

export class FakeBard implements BardPlugin {
  /** Each call but `mayWrite` and `getToken`, in order. */
  readonly calls: Method[] = [];
  /** Commands that were refused. */
  readonly refusals: Method[] = [];
  /** What the page heard, answers too, in order. */
  readonly arrived: string[] = [];
  /**
   * Calls that fail like this, that are refused, or that never get an answer. 'late': carried out after `LATE_MS`,
   * when the page has given up on it.
   */
  readonly fails: Partial<Record<Method, NativeCode | 'never' | 'late'>> = {};
  gemini: string | null = null;
  /** Signing out goes wrong before anything is forgotten. */
  signOutFails = false;
  /** Signing out is done, but the phone could not store it. */
  signOutNotStored = false;
  /** How often Back brought Bard to the background without the page. */
  leftAlone = 0;
  private readonly backs = new Map<number, ReturnType<typeof setTimeout>>();
  private lastBack = 0;
  /** The page is there no more: nothing reaches it, and nothing it says is heard. */
  dead = false;

  private cb: ((e: NativeEvent) => void) | null = null;
  private outbox: Array<() => void> = [];
  private stops: Array<() => void> = [];
  /** Where the player got to with the page at rest (off screen, and its controller has let go): the next event takes it along. */
  private late: NativeEvent | null = null;
  /** When the place that it stands on was heard, or sought. */
  private heardAtMs: number | null = null;

  constructor(
    readonly native: FakeNative,
    readonly account: Account,
  ) {}

  private send(what: string, deliver: () => void): void {
    this.outbox.push(() => {
      this.arrived.push(what);
      deliver();
    });
    setImmediate(() => {
      const next = this.outbox.shift()!;
      if (!this.dead) next();
    });
  }
  private event(e: NativeEvent): void {
    const { late } = this;
    this.late = null;
    if (late && e.type !== 'position') this.event(late);
    const sent = copy(e);
    this.send(e.type === 'state' ? e.state : e.type === 'action' ? `action ${e.action}` : e.type, () => this.cb?.(sent));
  }
  private position(partIndex: number, offsetMs: number): void {
    const { native } = this;
    if (native.player.state === 'playing') this.heardAtMs = Date.now();
    const e: NativeEvent = { type: 'position', partIndex, offsetMs, atMs: this.heardAtMs ?? native.pausedAtMs ?? 0 };
    if (!native.onScreenNow && !native.acts) this.late = e;
    else this.event(e);
  }
  private call<T>(method: Method, work: () => T | Promise<T>): Promise<T> {
    if (method !== 'mayWrite' && method !== 'getToken') this.calls.push(method);
    return new Promise((resolve, reject) => {
      if (this.dead) return;
      const fails = this.fails[method];
      const run = async (): Promise<T> => {
        if (fails === 'late') await new Promise((r) => setTimeout(r, LATE_MS));
        else if (fails) throw rejection(fails as NativeCode);
        return work();
      };
      if (fails === 'never') return;
      if (method === 'mayWrite') return void run().then((value) => !this.dead && resolve(copy(value)), (e: { code?: NativeCode }) => reject(rejection(e.code ?? 'failed')));
      // A call is some way to the main thread, and events can be sent meanwhile.
      const there = new Promise<void>((r) => setImmediate(r));
      there.then(run).then(
        (value) => this.send(`${method}.`, () => resolve(copy(value))),
        (e: { code?: NativeCode }) => this.send(`${method}!`, () => reject(rejection(e.code ?? 'failed'))),
      );
    });
  }
  private command(method: Method, work: () => unknown): Promise<void> {
    return this.call(method, async () => {
      if (!this.native.obeys) {
        this.refusals.push(method);
        throw rejection('refused');
      }
      await work();
    });
  }

  /** The page's end, whatever ended it. */
  end(): void {
    this.dead = true;
    this.dropBacks();
    for (const stop of this.stops) stop();
    this.native.pageDied();
  }

  /** The player stops by itself. */
  stopFor(trouble: Trouble): void {
    if (this.native.player.state === 'playing') this.native.player.pause();
    this.native.trouble = trouble;
    this.event({ type: 'state', state: 'paused', wants: false, trouble });
  }

  /** What the listener hears of a playing book, or not. */
  silence(why: 'waiting' | 'held' | null): void {
    this.event({ type: 'silence', why });
  }
  /** What native knew before there was a page. */
  troubleBefore(trouble: Trouble): void {
    this.native.trouble = trouble;
    this.event({ type: 'trouble', trouble });
  }
  /** The widget was tapped. */
  tapWidget(bookId: string): void {
    this.event({ type: 'openPlayer', bookId });
  }
  /** One of the last books in the menu of Bard's icon was tapped. */
  tapLastBook(bookId: string): void {
    this.event({ type: 'openBook', bookId });
  }
  /** Somebody asked for that book by voice, while the page has the player. */
  askFor(bookId: string): void {
    this.event({ type: 'startBook', bookId });
  }
  /** Shaken, while the page has the player. */
  shake(): void {
    this.event({ type: 'action', action: 'extendSleep', atMs: Date.now() });
  }
  /** The notification of a download was tapped. */
  tapDownload(): void {
    this.event({ type: 'openDownloads' });
  }
  /** Bard's website handed over a key. */
  openSetup(code: string): void {
    this.event({ type: 'openSetup', code });
  }

  // ---- downloads (plan 3.2): the test says how they go; with the page away it hears nothing of it

  private tellDownload(e: NativeDownload): void {
    if (this.native.onScreenNow) this.event({ type: 'download', bookId: e.bookId, state: e.state, done: e.done, total: e.total, waits: e.waits, why: e.why });
  }
  downloadGoes(bookId: string, done: number, waits: NativeDownload['waits'] = null): void {
    const now = Object.assign(this.account.loading.get(bookId)!, { state: 'downloading', done, waits });
    this.tellDownload(now);
  }
  downloadFails(bookId: string, why: DownloadWhy): void {
    const { files, parts, title, total } = this.account.loading.get(bookId)!;
    this.account.loading.set(bookId, { bookId, state: 'error', why, files, parts, title, total });
    this.tellDownload({ bookId, state: 'error', why });
  }
  downloadEnds(bookId: string): void {
    const { parts = [], total } = this.account.loading.get(bookId)!;
    this.account.loading.delete(bookId);
    this.account.whole.set(bookId, { parts, bytes: total! });
    this.tellDownload({ bookId, state: 'done', total });
  }
  download({ bookId, title, parts, byItself }: Parameters<BardPlugin['download']>[0]): Promise<void> {
    return this.call('download', () => {
      const total = parts.reduce((n, p) => n + p.size, 0);
      this.account.loading.set(bookId, {
        bookId, title, ...(byItself ? { byItself } : {}), state: 'downloading', done: 0, total, waits: null, files: parts.map((p) => p.fileId),
        parts: parts.map(({ md5 = null, modified = null, ...p }) => ({ ...p, md5, modified })),
      });
      this.account.whole.delete(bookId);
      this.downloadGoes(bookId, 0);
    });
  }
  private dropDownload(bookId: string): void {
    this.account.loading.delete(bookId);
    this.account.whole.delete(bookId);
    this.tellDownload({ bookId, state: 'none' });
  }
  cancelDownload({ bookId }: { bookId: string }): Promise<void> {
    return this.call('cancelDownload', () => this.dropDownload(bookId));
  }
  removeDownload({ bookId }: { bookId: string }): Promise<void> {
    return this.call('removeDownload', () => this.dropDownload(bookId));
  }
  setDownloads({ wifiOnly }: { wifiOnly: boolean }): Promise<void> {
    return this.call('setDownloads', () => void (this.account.wifiOnly = wifiOnly));
  }
  /** What can listen on this phone: nothing, as long as a test doesn't say so. */
  ears: Ears['ears'] = [];
  scribe(): Promise<Ears> {
    return Promise.resolve({ card: null, ears: this.ears });
  }
  loadModel(_options: object, cb: Parameters<BardPlugin['loadModel']>[1]): Promise<string> {
    cb({ over: true, why: 'failed' });
    return Promise.resolve('1');
  }
  writeDown(_options: object, cb: Parameters<BardPlugin['writeDown']>[1]): Promise<string> {
    cb({ over: true, why: 'failed' });
    return Promise.resolve('1');
  }
  lineUp = (): Promise<void> => Promise.resolve();
  stopWriting = (): Promise<void> => Promise.resolve();
  restScribe = (): Promise<void> => Promise.resolve();
  removeModel = (): Promise<void> => Promise.resolve();
  downloads(): Promise<NativeDownloads> {
    return this.call('downloads', () => ({
      whole: [...this.account.whole].map(([bookId, w]) => ({ bookId, ...w })),
      loading: [...this.account.loading.values()].map(({ files: _, parts: ___, title: __, byItself: ____, ...d }) => d),
      freeBytes: 5_000_000_000,
    }));
  }

  /** Android's Back. */
  back(): void {
    const id = ++this.lastBack;
    const limit = setTimeout(() => {
      this.dropBacks();
      this.leftAlone++;
    }, BACK_MS);
    this.backs.set(id, limit);
    this.event({ type: 'back', id });
  }
  private dropBacks(): void {
    for (const limit of this.backs.values()) clearTimeout(limit);
    this.backs.clear();
  }
  actOnBack({ id }: { id: number }): Promise<{ act: boolean }> {
    return this.call('actOnBack', () => {
      clearTimeout(this.backs.get(id));
      return { act: this.backs.delete(id) };
    });
  }

  /** A button of a headset or the notification. */
  press(action: 'play' | 'pause' | 'forward'): void {
    const { native } = this;
    const { player } = native;
    if (action === 'pause' && player.state === 'playing') player.pause(); // silence waits for nobody
    if (!this.dead && this.cb && native.acts && !native.ownsPlace) return this.event({ type: 'action', action, atMs: Date.now() });
    if (action === 'play') native.play();
    else if (action === 'forward') native.hear(player.loaded!.offsetMs + 30_000, player.loaded!.partIndex);
  }

  async listen(_: Record<string, never>, cb: (e: NativeEvent | null) => void): Promise<string> {
    this.calls.push('listen');
    this.cb = cb;
    const { native } = this;
    const { player } = native;
    this.stops = [
      player.on('position', (partIndex, offsetMs) => this.position(partIndex, offsetMs)),
      player.on('state', (state: PlayerState) => this.event({ type: 'state', state, wants: state === 'playing', trouble: null })),
      player.on('partEnded', (partIndex) => this.event({ type: 'partEnded', partIndex })),
      native.onScreen((e) => this.event({ type: 'screen', ...e })),
      native.onGiven(() => this.event({ type: 'given' })),
    ];
    if (!native.onScreenNow) this.event({ type: 'screen', shown: false, atMs: Date.now() });
    if (native.trouble) this.event({ type: 'trouble', trouble: native.trouble });
    return 'callback';
  }

  load(o: Parameters<BardPlugin['load']>[0]): Promise<void> {
    const { fileIds, partIndex, offsetMs, inside } = copy(o);
    return this.command('load', () => {
      this.heardAtMs = null;
      return this.native.player.load(fileIds.map((fileId) => ({ fileId, url: '', inside: inside?.[fileId] })), partIndex, offsetMs);
    });
  }
  play(): Promise<void> {
    return this.command('play', () => this.native.player.play());
  }
  pause(): Promise<void> {
    return this.command('pause', () => (this.native.ownsPlace ? this.native.pause() : this.native.player.pause()));
  }
  seek({ partIndex, offsetMs }: { partIndex: number; offsetMs: number }): Promise<void> {
    return this.command('seek', async () => {
      await this.native.player.seek(partIndex, offsetMs);
      this.heardAtMs = Date.now();
      this.native.player.emitPosition(partIndex, offsetMs);
    });
  }
  setRate({ rate }: { rate: number }): Promise<void> {
    return this.command('setRate', () => this.native.player.setRate(rate));
  }
  setVolume({ volume }: { volume: number }): Promise<void> {
    return this.command('setVolume', () => this.native.player.setVolume(volume));
  }
  setEffects(e: { skipSilence: boolean; volumeBoost: boolean; calmLoud: boolean }): Promise<void> {
    return this.command('setEffects', () => this.native.player.setEffects(copy(e)));
  }
  setSleep({ sleep }: { sleep: Handoff['sleep'] }): Promise<void> {
    return this.command('setSleep', () => this.native.setSleep(copy(sleep)));
  }

  mayWrite(): Promise<{ ours: boolean }> {
    return this.call('mayWrite', async () => ({ ours: await this.native.mayWrite() }));
  }
  putHandoff({ handoff }: { handoff: Handoff }): Promise<void> {
    return this.call('putHandoff', () => (this.account.signedIn ? this.native.putHandoff(copy(handoff)) : undefined));
  }
  putNarration({ table }: { table: string }): Promise<void> {
    return this.call('putNarration', () => (this.account.signedIn ? this.native.putNarration(table) : undefined));
  }
  putProgress({ bookId, progress }: { bookId: string; progress: Progress }): Promise<void> {
    return this.call('putProgress', () => (this.account.signedIn ? this.native.putProgress(bookId, copy(progress)) : undefined));
  }
  setPhone(phone: PhoneSettings): Promise<void> {
    return this.call('setPhone', () => this.native.setPhone(copy(phone)));
  }
  letGo(): Promise<void> {
    return this.call('letGo', () => this.native.letGo());
  }
  leave(): Promise<void> {
    return this.call('leave', () => this.native.leave());
  }
  leaveScreen(): Promise<void> {
    return this.call('leaveScreen', () => {});
  }
  private offScreen(e: unknown): never {
    throw this.native.onScreenNow ? e : rejection('not-on-screen');
  }
  takeBack(): Promise<GivenBack> {
    return this.call('takeBack', () => this.native.takeBack().catch((e) => this.offScreen(e)));
  }
  returned({ id }: { id: number }): Promise<{ back: GivenBack | null }> {
    return this.call('returned', async () => ({ back: await this.native.returned(id).catch((e) => this.offScreen(e)) }));
  }
  putCover(o: { bookId: string; base64: string | null; tint: CoverTint | null }): Promise<void> {
    return this.call('putCover', () => void this.account.covers.push(copy(o)));
  }

  /** Plan 4b. Not in `calls`: they have no part in what the player does. */
  maker = 'Google';
  takesPageKeys = false;
  geminiKey(): Promise<{ key: string | null }> {
    return this.call('geminiKey', () => ({ key: this.gemini }));
  }
  setGeminiKey({ key }: { key: string | null }): Promise<void> {
    return this.call('setGeminiKey', () => void (this.gemini = key));
  }
  async device(): Promise<{ maker: string }> {
    return { maker: this.maker };
  }
  /** Plan 6.2: what the sleep timer left while native had the place. */
  /** Plan 6.3: the clip that plays; the test says when it is over. */
  clip: (Parameters<BardPlugin['playClip']>[0] & { over(): void }) | null = null;
  playClip(clip: Parameters<BardPlugin['playClip']>[0]): Promise<void> {
    void this.stopClip();
    return new Promise((resolve) => (this.clip = { ...copy(clip), over: () => ((this.clip = null), resolve()) }));
  }
  async stopClip(): Promise<void> {
    this.clip?.over();
  }
  nap: NativeNap | null = null;
  async takeNap(): Promise<{ nap: NativeNap | null }> {
    const nap = this.nap;
    this.nap = null;
    return { nap };
  }
  /** Plan 9: what native heard while it had the place. */
  heardThere: NativeHeard[] = [];
  async heard(): Promise<{ heard: NativeHeard[]; upTo: number }> {
    return { heard: [...this.heardThere], upTo: this.heardThere.length };
  }
  async dropHeard({ upTo }: { upTo: number }): Promise<void> {
    this.heardThere.splice(0, upTo);
  }
  /** What a watch set a bookmark at. */
  marksThere: MarkThere[] = [];
  async marks(): Promise<{ marks: MarkThere[]; upTo: number }> {
    return { marks: copy(this.marksThere), upTo: this.marksThere.at(-1)?.id ?? 0 };
  }
  async dropMarks({ upTo }: { upTo: number }): Promise<void> {
    this.marksThere = this.marksThere.filter((m) => m.id > upTo);
  }
  /** A watch sets a bookmark. */
  watchMarks(mark: MarkThere): void {
    this.marksThere.push(mark);
    this.event({ type: 'marks' });
  }
  readonly garmin: Watch = { on: false, watches: 0, code: null };
  async watch(): Promise<Watch> {
    return copy(this.garmin);
  }
  async setWatch({ on }: { on: boolean }): Promise<void> {
    this.garmin.on = on;
  }
  async allowWatch({ code }: { code: string }): Promise<{ allowed: boolean }> {
    const allowed = this.garmin.code === code;
    if (allowed) Object.assign(this.garmin, { watches: this.garmin.watches + 1, code: null });
    return { allowed };
  }
  async forgetWatches(): Promise<void> {
    this.garmin.watches = 0;
  }
  readonly ear: Voice = { can: true, on: false, allowed: false, learns: false, speech: 'ready', key: null, device: null, listens: false, last: null };
  /** What the listener says when Android asks. */
  allowsMicrophone = true;
  async voice(): Promise<Voice> {
    return copy(this.ear);
  }
  async setVoice({ on }: { on: boolean }): Promise<void> {
    Object.assign(this.ear, { on, learns: on && this.ear.key === null, last: null });
  }
  async learnPress(): Promise<void> {
    Object.assign(this.ear, { learns: true, last: null });
  }
  async allowMicrophone(): Promise<{ allowed: boolean }> {
    this.ear.allowed = this.allowsMicrophone;
    return { allowed: this.ear.allowed };
  }
  /** Plan 6.4: two pages of any PDF, each this small picture. */
  readonly pdf = { bytes: 0, open: false };
  async putPdf({ first, base64 }: { doc: number; first: boolean; base64: string }): Promise<void> {
    this.pdf.bytes = (first ? 0 : this.pdf.bytes) + atob(base64).length;
  }
  async openPdf(_options: { doc: number }): Promise<{ pages: number }> {
    this.pdf.open = true;
    return { pages: 2 };
  }
  async pdfPage({ page }: { doc: number; page: number; width: number }): Promise<{ base64: string }> {
    const colour = page ? 'NQWpUGQQx4WQAb5w5ZrrHVhg' : 'NYlaYEQQx4WQAldw5ZjhiLyA';
    return { base64: `iVBORw0KGgoAAAANSUhEUgAAAAMAAAAECAIAAADETxJQAAAAEElEQVR4nG${colour}AAAABJRU5ErkJggg==` };
  }
  async closePdf(_options: { doc: number }): Promise<void> {
    this.pdf.open = false;
  }
  lastBooks: Array<{ bookId: string; title: string; base64: string | null }> = [];
  async putLastBooks({ books }: { books: Array<{ bookId: string; title: string; base64: string | null }> }): Promise<void> {
    this.lastBooks = copy(books);
  }
  /** The listener says yes. */
  async addPlayButton(): Promise<{ added: boolean | null }> {
    return { added: true };
  }
  /** A version that is newer, and what goes wrong with it. */
  update: { version: string | null; fails?: UpdateTrouble; installed?: boolean } = { version: null };
  async version(): Promise<{ version: string }> {
    return { version: '26.1231.525' };
  }
  async checkUpdate(): Promise<{ version: string | null }> {
    return { version: this.update.version };
  }
  async loadUpdate(): Promise<void> {
    if (this.update.fails) throw Object.assign(new Error(this.update.fails), { code: this.update.fails });
    this.event({ type: 'update', part: 0.5 });
  }
  async installUpdate(): Promise<void> {
    this.update.installed = true;
  }
  /** The file that is being saved, and those that were, by name. */
  private pieces = '';
  readonly files: Record<string, string> = {};
  async putFile({ first, base64 }: { first: boolean; base64: string }): Promise<void> {
    this.pieces = (first ? '' : this.pieces) + atob(base64);
  }
  async saveFile({ name }: { name: string; type: string }): Promise<{ saved: boolean }> {
    this.files[name] = this.pieces;
    return { saved: true };
  }
  readonly panels: string[] = [];
  async openPanel({ url }: { url: string; dark: boolean }): Promise<void> {
    this.panels.push(url);
  }
  async setPageKeys({ on }: { on: boolean }): Promise<void> {
    this.takesPageKeys = on;
  }
  /** -1: Android's own, which is a quarter here. */
  light = -1;
  async screenLight(): Promise<{ light: number }> {
    return { light: this.light < 0 ? 0.25 : this.light };
  }
  async setScreenLight({ light }: { light: number }): Promise<void> {
    this.light = light;
  }

  /** Bluetooth, and what Android says when it is asked. */
  readonly bluetooth: Along & { allows: boolean; called: string | null; asked: PhoneAsk[]; opened: string[] } = {
    state: 'on', tells: false, paired: [], allows: true, called: null, asked: [], opened: [],
  };
  async along(): Promise<Along> {
    const { state, tells, paired } = this.bluetooth;
    return { state, tells, paired: state === 'on' ? copy(paired) : [] };
  }
  async setTells({ on }: { on: boolean }): Promise<void> {
    this.bluetooth.tells = on;
  }
  async callPhone({ address }: { address: string }): Promise<void> {
    this.bluetooth.called = address;
  }
  async leavePhone(): Promise<void> {
    this.bluetooth.called = null;
  }
  async askPhone(what: PhoneAsk): Promise<{ asked: boolean }> {
    this.bluetooth.asked.push(copy(what));
    return { asked: this.bluetooth.called !== null };
  }
  /** Linked devices: what was asked of the player here, and whether Android lets Bard talk to them. */
  readonly nearbyDevices = { hears: false, asked: [] as PhoneAsk[], isAllowed: true };
  async hearVoice({ on }: { on: boolean }): Promise<void> {
    this.nearbyDevices.hears = on;
  }
  async askVoice(what: PhoneAsk): Promise<void> {
    this.nearbyDevices.asked.push(copy(what));
  }
  async nearby(): Promise<{ allowed: boolean }> {
    return { allowed: this.nearbyDevices.isAllowed };
  }
  async allowNearby(): Promise<{ allowed: boolean }> {
    return this.nearby();
  }
  async allowPaired(): Promise<{ allowed: boolean }> {
    if (this.bluetooth.state === 'not-allowed' && this.bluetooth.allows) this.bluetooth.state = 'on';
    return { allowed: this.bluetooth.state !== 'not-allowed' };
  }
  async openAndroid({ what }: { what: string }): Promise<void> {
    this.bluetooth.opened.push(what);
  }
  /** The other phone says something, or is gone. */
  phoneSays(said: PhoneSpeech | null): void {
    this.event({ type: 'phone', said });
  }

  isSignedIn() {
    return this.call('isSignedIn', () => {
      const { signedIn, adds, key, old } = this.account;
      return { signedIn, adds, key: key?.id.slice(-4) ?? null, old: signedIn && old };
    });
  }
  setGoogleKey(key: { id: string; secret: string }): Promise<void> {
    return this.call('setGoogleKey', () => {
      if (!this.account.old && this.account.key?.id !== key.id) this.account.signedIn = false;
      this.account.key = key;
    });
  }
  googleKey() {
    return this.call('googleKey', () => this.account.key ?? {});
  }
  openSignInAgain(): Promise<void> {
    return this.call('openSignInAgain', () => {});
  }
  giveUpSignIn(): Promise<void> {
    return this.call('giveUpSignIn', () => {});
  }
  getToken(): Promise<{ token: string }> {
    return this.call('getToken', () => {
      const { signedIn, token } = this.account;
      if (!signedIn || token === 'needs-ui') throw rejection('needs-ui');
      if (token === 'network') throw rejection('network');
      return { token: 'native-token' };
    });
  }
  signIn({ add }: { add: boolean }): Promise<{ granted: boolean; why?: string }> {
    return this.call('signIn', () => {
      if (!this.account.key) return { granted: false, why: 'no_key' };
      if (this.account.grants) {
        Object.assign(this.account, { signedIn: true, old: false, token: 'ok', adds: this.account.adds || add });
        if (this.native.trouble === 'SignInNeeded') this.native.trouble = null;
      }
      return this.account.grants ? { granted: true } : { granted: false, why: 'access_denied' };
    });
  }
  /** What another app has shared last. */
  shared: { id: number; files: Array<{ name: string; bytes: Uint8Array }> } = { id: 0, files: [] };
  share(files: Array<{ name: string; bytes: Uint8Array }>): void {
    this.shared = { id: this.shared.id + 1, files };
    this.event({ type: 'shared' });
  }
  async sharedFiles(): Promise<{ id: number; files: Array<{ name: string; size: number }> }> {
    return { id: this.shared.id, files: this.shared.files.map(({ name, bytes }) => ({ name, size: bytes.length })) };
  }
  async readShared({ file, at, length }: { file: number; at: number; length: number }): Promise<{ base64: string }> {
    const bytes = this.shared.files[file]?.bytes.subarray(at, at + length);
    if (!bytes) throw rejection('failed');
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return { base64: btoa(binary) };
  }
  async dropShared({ id }: { id: number }): Promise<void> {
    if (id === this.shared.id) this.shared.files = [];
  }
  signOut(): Promise<void> {
    return this.call('signOut', () => {
      if (this.signOutFails) throw rejection('failed');
      this.account.signedIn = false;
      this.native.forget();
      this.account.loading.clear();
      this.account.covers.push({ bookId: '', base64: null });
      if (this.signOutNotStored) throw rejection('disk');
    });
  }
}
