/**
 * Plan 3.1 Task 4: a scripted native part, and the player it shares with the
 * screens. It keeps the rules of `BardNative` in `bridge.ts`; `attempt` decides
 * what it sends. `FakeBard` puts the bridge of Capacitor before it, as the real app has it.
 */
import type { BardNative, GivenBack, Handoff, KeptPlace, NativeReturn, PhoneSettings, Progress, Trouble } from '../../src/platform/capacitor/bridge';
import type { PlayerState, PlaySource } from '../../src/platform/types';
import { Narration } from '../../src/core/reading/narration';
import { filePlaceOf, type FilePlace } from '../../src/core/sync/place';
import { listenedAtOf, type ConflictEntry, type ProgressRecord } from '../../src/core/sync/records';
import { attempt } from '../core/sync/nativePart';
import type { FakeDrive } from '../integration/fakeDrive';
import { FakePlayer } from './fakePlayer';

const isPlaceOf = (e: ConflictEntry, r: ProgressRecord): boolean =>
  e.deviceId === r.deviceId && Date.parse(e.listenedAt) === Date.parse(listenedAtOf(r)) &&
  e.partFileId === r.partFileId && e.partOffsetMs === r.partOffsetMs;

/** A player that goes on whether or not a page is there to hear of it. */
export class SharedPlayer extends FakePlayer {
  /** Told of every command of the screens before it is carried out. */
  onCommand: (command: string) => void = () => {};
  /** Told when one that the owner saves on is done. */
  onDone: () => void = () => {};

  override async load(sources: PlaySource[], partIndex: number, offsetMs: number): Promise<void> {
    this.onCommand('load');
    await super.load(sources, partIndex, offsetMs);
    this.emitState('loading');
    this.emitState('paused');
  }
  override async play(): Promise<void> {
    this.onCommand('play');
    await super.play();
    this.emitState('playing');
  }
  override pause(): void {
    this.onCommand('pause');
    super.pause();
    if (this.state !== 'playing') return;
    this.onDone();
    this.emitPosition(this.loaded!.partIndex, this.loaded!.offsetMs); // where it stopped, before the word of it
    this.emitState('paused');
  }
  override async seek(partIndex: number, offsetMs: number): Promise<void> {
    this.onCommand('seek');
    await super.seek(partIndex, offsetMs);
    this.onDone();
  }
  override setRate(rate: number): void {
    this.onCommand('rate');
    super.setRate(rate);
  }
  override setVolume(v: number): void {
    this.onCommand('volume');
    super.setVolume(v);
  }
  /** Sound reaches this offset. */
  reach(offsetMs: number, partIndex = 0): void {
    Object.assign(this.loaded!, { partIndex, offsetMs });
    this.emitPosition(partIndex, offsetMs);
  }
}

type Event = { shown: boolean; atMs: number } | 'given';
/** What `packNarration` wrote. The lengths of the sounds are in the hand-off, and nobody asks here when a sentence ends. */
export function unpackNarration(text: string): { key: string; narration: Narration } {
  const { key, chapters, files, count, rows } = JSON.parse(text) as { key: string; chapters: { fileId: string; units: number }[]; files: string[]; count: number; rows: string };
  const bytes = new DataView(Uint8Array.from(atob(rows), (c) => c.charCodeAt(0)).buffer);
  const [chapter, from, file, begin] = [0, 1, 2, 3].map((k) => Uint32Array.from({ length: count }, (_, i) => bytes.getUint32((k * count + i) * 4, true))) as [Uint32Array, Uint32Array, Uint32Array, Uint32Array];
  const pathOf = (fileId: string): string => fileId.slice(fileId.indexOf('!') + 1);
  const audio = files.map((f) => ({ path: pathOf(f), durationMs: 0, at: 0, packed: 0, size: 0, method: 0 as const }));
  const epubId = files[0]!.slice(0, files[0]!.indexOf('!'));
  return { key, narration: new Narration(epubId, { v: 1, chapters: chapters.map((c) => ({ path: pathOf(c.fileId), units: c.units })), audio, chapter, from, to: from, file, begin, end: begin, contents: [] }) };
}

type Call = 'letGo' | 'setSleep' | 'putNarration' | 'putHandoff' | 'putProgress' | 'leave' | 'mayWrite' | 'takeBack' | 'returned' | 'pause' | 'setPhone';

export class FakeNative implements BardNative {
  onScreenNow = true;
  /** What it has on disk. */
  handoff: Handoff | null = null;
  /** On disk, beside the hand-off. */
  phone: PhoneSettings | null = null;
  known: NativeReturn['known'] = null;
  kept: KeptPlace | null = null;
  /** On disk: the highest `goTo.n` it followed, or that is void. */
  private done = 0;
  /** On disk: where it went for a `goTo`, as long as nothing is known since. */
  private followed: Handoff['goTo'] = null;
  /** On disk, per book: the latest time of listening it knows of. */
  private readonly latestMs = new Map<string, number>();
  /** Commands of the screens that came when the player was not theirs. */
  readonly trespasses: string[] = [];
  moved: NativeReturn['moved'] = null;
  sleep: Handoff['sleep'] = null;
  pausedAtMs: number | null = null;
  lookedAtMs: number | null = null;
  /** Why the player stopped by itself: every new page hears it, until it plays on or loads. */
  trouble: Trouble | null = null;
  /** Every call, in order; `mayWrite` and `setPhone` are left out. */
  calls: string[] = [];
  handoffs: Handoff[] = [];
  /** On disk, by the names that hand-offs have for them. */
  readonly tables = new Map<string, Narration>();
  /** Hand-offs that came when the place was native. */
  ignored = 0;
  /** What it wrote to Drive. */
  written: string[] = [];
  /** How often each call fails from now on. */
  readonly fails: Partial<Record<Call, number>> = {};
  /** How long the bridge takes for an answer. */
  latencyMs = 0;
  /** Holds each answer back until the promise resolves. */
  readonly waits: Partial<Record<Call, Promise<void>>> = {};

  /** Play is on its way to the sound, with a look in Drive first: `takeBack` waits for it before it gives anything. */
  looking: Promise<void> | null = null;

  private owner: 'screens' | 'leaving' | 'native' = 'native';
  private leftAtMs = 0;
  /** On disk: an id is never given twice. */
  private lastId = 0;
  /** What was given as `lastId`; gone with the service. */
  private givenLast: { id: number; state: string } | null = null;
  private acceptedId = 0;
  /** `takeBack` was answered since Bard came on screen: its player is on screen too. */
  private given = false;
  /** The page's controller has the player, so it does what a headset asks for. */
  acts = false;
  /** Heard or sought while the screens had the place, and since which forgetting; gone with a load, or a save. */
  private unsaved: { partFileId: string; partOffsetMs: number; under: number } | null = null;
  /** Signed out, with something the screens lack. */
  private forgets = false;
  private listener: ((e: { shown: boolean; atMs: number }) => void) | null = null;
  private givenListener: (() => void) | null = null;
  /** Events the web code has not run yet, while it is frozen. */
  private frozen: Event[] | null = null;
  /** Answers it does not get either until it wakes; they were given long before. */
  private waking: { promise: Promise<void>; resolve: () => void } | null = null;

  constructor(
    readonly player: SharedPlayer,
    readonly drive: Pick<FakeDrive, 'appData' | 'putAppData'>,
  ) {
    player.onCommand = (command) => {
      if (!this.obeys) this.trespasses.push(command);
      if (command === 'load' || command === 'seek') this.settle();
      if (command === 'load') this.unsaved = null;
      if (command === 'load' || command === 'play') this.trouble = null;
    };
    player.onDone = () => {
      if (this.ownsPlace) return this.save();
      const { sources, partIndex, offsetMs } = this.player.loaded!;
      this.unsaved = { partFileId: sources[partIndex]!.fileId, partOffsetMs: offsetMs, under: this.handoff?.forgottenAt ?? 0 };
    };
  }

  get ownsPlace(): boolean {
    if (this.owner === 'leaving' && Date.now() - this.leftAtMs >= 15_000) this.takeOver();
    return this.owner === 'native';
  }
  private takeOver(): void {
    this.owner = 'native';
    const left = this.unsaved;
    this.unsaved = null;
    const { goTo } = this.handoff ?? {};
    if (this.player.state === 'playing') this.follow();
    else if (!goTo || goTo.n <= this.done) this.saveLeft(left);
  }
  /** The screens may have failed to save it. Not when they have it, or the listener forgot the book since. */
  private saveLeft(left: FakeNative['unsaved']): void {
    const { forgottenAt, record } = this.handoff ?? {};
    if (!left || (forgottenAt && left.under !== forgottenAt)) return;
    const there = this.kept ?? this.followed ?? this.known?.record ?? record;
    const first = this.handoff?.book.parts[0]?.fileId; // the start of a book that was reset names no file
    const same = !!there && (there.partFileId || first) === left.partFileId && Math.abs(there.partOffsetMs! - left.partOffsetMs) <= 2_000;
    if (!same) this.save();
  }

  /** `handoff.goTo` was followed, or is void. */
  private settle(): void {
    this.done = Math.max(this.done, this.handoff?.goTo?.n ?? 0);
    this.followed = null;
  }
  private follow(): void {
    const { goTo } = this.handoff ?? {};
    if (!goTo || goTo.n <= this.done) return;
    this.settle();
    this.followed = goTo;
    this.put(goTo);
  }
  private get narration(): Narration | undefined {
    const key = this.handoff?.book.narration;
    return key ? this.tables.get(key) : undefined;
  }
  /** Without its narration an ebook doesn't play, nor from a page after all that is spoken. */
  private get isMute(): boolean {
    const { goTo = null, book, record } = this.handoff!;
    if (!book.narration) return false;
    if (!this.narration) return true;
    const chosen = goTo && goTo.n > this.done ? goTo : null;
    if (!chosen && this.player.loaded) return false;
    const place = chosen ?? this.kept ?? this.followed ?? this.known?.record ?? record;
    return !!place && this.narration.parts.over!(filePlaceOf(place as FilePlace));
  }
  /** Loads the book of the hand-off at this place. */
  private put(place: { partFileId: string; partOffsetMs: number; bookPositionMs?: number }): void {
    const { partFileId, partOffsetMs } = (this.narration?.toAudio(place as FilePlace) ?? place) as FilePlace;
    const { parts } = this.handoff!.book;
    const partIndex = Math.max(0, parts.findIndex((p) => p.fileId === partFileId));
    const loaded = this.player.loaded?.sources[partIndex]?.fileId === parts[partIndex]!.fileId ? this.player.loaded : null;
    if (loaded) Object.assign(loaded, { partIndex, offsetMs: partOffsetMs });
    else this.player.loaded = { sources: parts.map((p) => ({ fileId: p.fileId, url: '', durationMs: p.durationMs })) as PlaySource[], partIndex, offsetMs: partOffsetMs };
  }

  // ---- the phone

  leaveScreen(): void {
    this.onScreenNow = false;
    this.given = false;
    this.leftAtMs = Date.now();
    if (!this.ownsPlace) this.owner = 'leaving';
    this.tell({ shown: false, atMs: this.leftAtMs });
  }
  showAgain(): void {
    this.onScreenNow = true;
    this.tell({ shown: true, atMs: Date.now() });
  }
  /** Stops the web code: `answers` too, or only the events, as when timers that are due run first. */
  freeze({ answers = false } = {}): void {
    this.frozen = [];
    if (!answers) return;
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    this.waking = { promise, resolve };
  }
  thaw(): void {
    this.waking?.resolve();
    this.waking = null;
    const events = this.frozen ?? [];
    this.frozen = null;
    for (const e of events) this.tell(e);
  }
  private tell(e: Event): void {
    if (this.frozen) this.frozen.push(e);
    else if (e === 'given') this.givenListener?.();
    else this.listener?.(e);
  }
  /** The page is gone; the service lives on, and owns the place until the screens take it back. */
  pageDied(): void {
    this.listener = null;
    this.givenListener = null;
    this.frozen = null;
    this.waking = null;
    this.given = false;
    this.acts = false;
    if (!this.ownsPlace) this.takeOver();
  }

  /** Android ended the service, and starts it again: what is on disk is all it has. */
  restart(): void {
    this.unsaved = null;
    this.player.loaded = null;
    this.player.state = 'idle';
    this.owner = 'native';
    this.givenLast = null;
  }

  /** Heard natively up to here, and saved on the phone. */
  hear(offsetMs: number, partIndex = 0): void {
    if (this.frozen) Object.assign(this.player.loaded!, { partIndex, offsetMs });
    else this.player.reach(offsetMs, partIndex);
    this.save();
  }
  play(): void {
    this.trouble = null;
    if (this.isMute) return;
    this.follow();
    const { book, record } = this.handoff!;
    const loaded = this.player.loaded?.sources ?? [];
    const others = loaded.length !== book.parts.length || loaded.some((s, i) => s.fileId !== book.parts[i]!.fileId);
    if (!loaded.length || (others && !this.given)) {
      this.put(this.kept ?? this.followed ?? this.known?.record ?? record ?? { partFileId: '', partOffsetMs: 0, bookPositionMs: 0 });
    }
    this.state('playing');
    this.pausedAtMs = null;
  }
  stop(): void {
    this.state('paused');
    this.pausedAtMs = Date.now();
    this.save();
  }
  /** The headphones are pulled out. */
  unplug(): void {
    if ((this.phone ?? this.handoff!.settings).pauseOnUnplug) this.stop();
  }
  private state(s: PlayerState): void {
    if (this.frozen) this.player.state = s;
    else this.player.emitState(s);
  }
  private save(finished = false): void {
    if (!this.player.loaded || !this.handoff) return;
    const { partIndex, offsetMs, sources } = this.player.loaded!;
    const fileId = sources[partIndex]!.fileId;
    const parts = this.handoff?.book.parts ?? [];
    if (parts[partIndex]?.fileId !== fileId) return; // not the book it was handed
    const listenedAt = this.later();
    this.followed = null;
    this.kept = {
      partFileId: fileId,
      partOffsetMs: offsetMs,
      bookPositionMs: this.narration?.placeAt(partIndex, offsetMs).bookPositionMs ?? parts.slice(0, partIndex).reduce((sum, p) => sum + p.durationMs, 0) + offsetMs,
      speed: this.player.rate,
      finished,
      listenedAt,
      base: this.known?.version ?? this.handoff!.base,
    };
  }
  /** Now, but later than every time it knows for the book. */
  private later(): string {
    const { id } = this.handoff!.book;
    const drive = this.known ? Date.parse(listenedAtOf(this.known.record)) : 0;
    const ms = Math.max(Date.now(), (this.latestMs.get(id) ?? 0) + 1, drive + 1);
    this.latestMs.set(id, ms);
    return new Date(ms).toISOString();
  }
  /** One attempt to send, as on pause. */
  send(): string {
    if (!this.handoff || !this.ownsPlace) return 'nothing';
    const name = `progress/${this.handoff.book.id}.json`;
    const { action, ...rest } = attempt(this.handoff, this.known, this.kept, this.drive.appData(name), new Date().toISOString());
    if ('record' in rest) {
      const text = JSON.stringify(rest.record);
      this.drive.putAppData(name, text);
      this.written.push(text);
      const heard = this.kept !== null || (this.known?.heard ?? false);
      this.known = { record: rest.record, version: this.drive.appData(name)!.version, heard };
      this.kept = null;
    }
    return action;
  }

  // ---- BardNative

  private async answer(call: Call, entry: string = call): Promise<void> {
    if (call !== 'mayWrite' && call !== 'setPhone') this.calls.push(entry);
    const failing = this.fails[call] ?? 0;
    if (failing > 0) this.fails[call] = failing - 1;
    if (this.latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    await this.waits[call];
    await this.waking?.promise;
    if (failing > 0) throw new Error(`${call} failed`);
  }
  async putNarration(table: string): Promise<void> {
    await this.answer('putNarration');
    const { key, narration } = unpackNarration(table);
    this.tables.set(key, narration);
  }
  async putHandoff(handoff: Handoff): Promise<void> {
    await this.answer('putHandoff');
    if (this.ownsPlace) {
      this.ignored++;
      return;
    }
    // As the native part checks it.
    for (const { inside: s } of handoff.book.parts) if (s && s.at + (s.packed ?? s.size) > s.of) throw new Error('at');
    if (this.handoff?.goTo?.n !== handoff.goTo?.n) this.settle();
    this.shelve(handoff.book.id);
    this.handoff = structuredClone(handoff);
    this.followed = null;
    const { id } = handoff.book;
    this.latestMs.set(id, Math.max(this.latestMs.get(id) ?? 0, handoff.latestAt ? Date.parse(handoff.latestAt) : 0));
    this.handoffs.push(this.handoff);
  }
  async setPhone(phone: PhoneSettings): Promise<void> {
    await this.answer('setPhone');
    this.phone = { ...phone };
  }
  async putProgress(bookId: string, progress: Progress): Promise<void> {
    await this.answer('putProgress');
    const h = this.handoff;
    const shelved = this.shelf.find((b) => b.handoff!.book.id === bookId);
    if (!this.ownsPlace && shelved) {
      if (progress.record) shelved.handoff = { ...shelved.handoff!, ...structuredClone(progress) };
      else this.shelf = this.shelf.filter((b) => b !== shelved);
    }
    if (this.ownsPlace || h?.book.id !== bookId) return;
    const { record, forgottenAt, latestAt } = progress;
    const mine = h.unsent ? h.record : null;
    const theirs = record ? Date.parse(listenedAtOf(record)) : forgottenAt!;
    if (mine && Date.parse(listenedAtOf(mine)) > theirs && !record?.pendingConflict?.some((e) => isPlaceOf(e, mine))) return;
    if (latestAt) this.latestMs.set(bookId, Math.max(this.latestMs.get(bookId) ?? 0, Date.parse(latestAt)));
    const loaded = this.player.loaded?.sources.map((s) => s.fileId).join() === h.book.parts.map((p) => p.fileId).join();
    if (!record && !loaded) this.settle();
    this.handoff = record || loaded ? { ...h, ...structuredClone(progress), question: h.question || progress.question } : null;
  }
  async leave(): Promise<void> {
    if (!this.onScreenNow) this.takeOver();
    await this.answer('leave');
  }
  async mayWrite(): Promise<boolean> {
    const screens = !this.ownsPlace; // as it is now, whenever the answer arrives
    await this.answer('mayWrite');
    return screens;
  }
  async takeBack(): Promise<GivenBack> {
    await this.looking;
    if (!this.onScreenNow) {
      await this.answer('takeBack', 'takeBack!');
      throw new Error('not on screen');
    }
    this.owner = 'native';
    this.given = true;
    const back = this.give();
    await this.answer('takeBack');
    return back;
  }
  /** On disk: the books that were open before, the last one first. */
  shelf: Array<Pick<FakeNative, 'handoff' | 'known' | 'kept' | 'moved'>> = [];
  private shelve(next: string): void {
    const { handoff, known, kept, moved } = this;
    const others = this.shelf.filter((b) => b.handoff!.book.id !== next);
    this.shelf = handoff && handoff.book.id !== next ? [{ handoff, known, kept, moved }, ...others] : others;
  }
  /** Somebody says "continue …" to the headset: it goes on with that book, as `PlaceStore.switchTo`, from one place to another. */
  goOnWith(bookId: string, fromMs: number, toMs: number, state: 'playing' | 'paused' = 'paused'): void {
    if (this.player.state === 'playing') this.stop();
    const next = this.shelf.find((b) => b.handoff!.book.id === bookId)!;
    this.shelve(bookId);
    Object.assign(this, next);
    this.player.loaded = { sources: this.handoff!.book.parts.map(({ fileId }) => ({ fileId })) as never, partIndex: 0, offsetMs: fromMs };
    this.player.loaded.offsetMs = toMs;
    this.save();
    this.state(state);
    this.pausedAtMs = state === 'paused' ? Date.now() : null;
  }
  private held(): string {
    return JSON.stringify([this.known, this.kept, this.moved, this.shelf]);
  }
  private give(): GivenBack {
    const id = ++this.lastId;
    this.givenLast = { id, state: this.held() };
    const { handoff, known, kept, moved, player } = this;
    const { loaded } = player;
    const others = this.shelf.flatMap(({ handoff: h, ...b }) => (b.known || b.kept || b.moved ? [{ bookId: h!.book.id, ...b, live: null }] : []));
    const shelf = this.shelf.map((b) => b.handoff!.book.id);
    const place: NativeReturn | null = handoff && {
      bookId: handoff.book.id,
      known,
      kept,
      moved,
      live: loaded && {
        fileIds: loaded.sources.map((s) => s.fileId),
        partIndex: loaded.partIndex,
        offsetMs: loaded.offsetMs,
        playing: player.state === 'playing',
        speed: player.rate,
        finished: kept?.finished ?? known?.record.finished ?? false,
        sleep: this.sleep,
        pausedAtMs: this.pausedAtMs,
        lookedAtMs: this.lookedAtMs,
      },
    };
    this.tell('given');
    return structuredClone({ id, place, ...(others.length > 0 ? { others } : {}), ...(shelf.length > 0 ? { shelf } : {}) });
  }
  /** The next calls of `returned` are carried out, but their answers get lost. */
  lostAnswers = 0;
  async returned(id: number): Promise<GivenBack | null> {
    await this.answer('returned');
    const answer = this.confirm(id);
    if (this.lostAnswers === 0) return answer;
    this.lostAnswers--;
    throw new Error('the answer got lost');
  }
  private confirm(id: number): GivenBack | null {
    if (!this.onScreenNow) throw new Error('not on screen');
    if (!this.ownsPlace && id === this.acceptedId) return null;
    if (id !== this.givenLast?.id || this.givenLast.state !== this.held()) {
      this.owner = 'native';
      this.given = true;
      return this.give();
    }
    const accepted = ({ known, kept, handoff }: Pick<FakeNative, 'handoff' | 'known' | 'kept'>): Handoff | null => {
      if (!handoff || (!kept && !known)) return handoff;
      const { device } = handoff;
      const { base, ...place } = kept ?? { base: known!.version };
      const record = known?.record ?? handoff.record ?? { schemaVersion: 1, bookId: handoff.book.id, updatedAt: kept!.listenedAt };
      const mine = kept ? { ...place, updatedAt: kept.listenedAt, deviceId: device.id, deviceName: device.name } : {};
      return { ...handoff, record: { ...record, ...mine } as ProgressRecord, base, unsent: false };
    };
    this.handoff = accepted(this);
    this.shelf = this.shelf.map((b) => ({ handoff: accepted(b), known: null, kept: null, moved: null }));
    this.kept = this.known = this.moved = null;
    if (this.forgets) this.handoff = null;
    this.forgets = false;
    this.acceptedId = id;
    this.owner = 'screens';
    this.acts = true;
    return null;
  }
  async pause(): Promise<void> {
    await this.answer('pause');
    this.state('paused');
    this.pausedAtMs = Date.now();
    this.save();
  }
  /** Signs out: silent, and nothing is left but places that the screens lack. */
  forget(): void {
    if (this.player.state === 'playing') {
      if (this.ownsPlace) this.stop();
      else this.player.pause();
    }
    if (!this.ownsPlace) {
      this.owner = 'native';
      this.saveLeft(this.unsaved);
    }
    this.unsaved = null;
    this.player.loaded = null;
    this.player.emitState('idle');
    this.sleep = null;
    if (this.known || this.kept || this.moved) this.forgets = true;
    else this.handoff = null;
  }
  async letGo(): Promise<void> {
    this.acts = false;
    await this.answer('letGo');
  }
  async setSleep(sleep: Handoff['sleep']): Promise<void> {
    await this.answer('setSleep');
    if (!this.ownsPlace || this.given) this.sleep = sleep;
  }
  onGiven(cb: () => void): () => void {
    this.givenListener = cb;
    return () => {
      if (this.givenListener === cb) this.givenListener = null;
    };
  }
  /** The screens may command the player: it is theirs, or they are just taking it. */
  get obeys(): boolean {
    return !this.ownsPlace || (this.onScreenNow && this.given);
  }
  onScreen(cb: (e: { shown: boolean; atMs: number }) => void): () => void {
    this.listener = cb;
    return () => {
      if (this.listener === cb) this.listener = null;
    };
  }
}
