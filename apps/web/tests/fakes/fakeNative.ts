/**
 * Plan 3.1 Task 4: a scripted native part, and the player it shares with the
 * screens. It keeps the rules of `BardNative` in `bridge.ts`; `attempt` decides
 * what it sends. The real one comes with Task 10.
 */
import type { BardNative, Handoff, KeptPlace, NativeReturn } from '../../src/platform/capacitor/bridge';
import type { PlayerState, PlaySource } from '../../src/platform/types';
import { listenedAtOf } from '../../src/core/sync/records';
import { attempt } from '../core/sync/nativePart';
import type { FakeDrive } from '../integration/fakeDrive';
import { FakePlayer } from '../integration/harness';

/** A player that goes on whether or not a page is there to hear of it. */
export class SharedPlayer extends FakePlayer {
  /** Told of every command of the screens before it is carried out. */
  onCommand: (command: string) => void = () => {};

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
    if (this.state === 'playing') this.emitState('paused');
  }
  override async seek(partIndex: number, offsetMs: number): Promise<void> {
    this.onCommand('seek');
    await super.seek(partIndex, offsetMs);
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

type Call = 'putHandoff' | 'leave' | 'mayWrite' | 'takeBack' | 'returned' | 'pause';

export class FakeNative implements BardNative {
  onScreenNow = true;
  /** What it has on disk. */
  handoff: Handoff | null = null;
  known: NativeReturn['known'] = null;
  /** Per book, a place that was not sent and not acknowledged yet. A new hand-off leaves it. */
  private readonly keptOf = new Map<string, KeptPlace>();
  /** On disk: the highest `goTo.n` it followed, or that is void. */
  private done = 0;
  /** On disk, per book: the latest time of listening it knows of. */
  private readonly latestMs = new Map<string, number>();
  /** Commands of the screens that came when the player was not theirs. */
  readonly trespasses: string[] = [];
  moved: NativeReturn['moved'] = null;
  sleep: Handoff['sleep'] = null;
  pausedAtMs: number | null = null;
  lookedAtMs: number | null = null;
  /** Every call, in order; `mayWrite` is left out. */
  calls: string[] = [];
  handoffs: Handoff[] = [];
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

  private owner: 'screens' | 'leaving' | 'native' = 'native';
  private leftAtMs = 0;
  private lastId = 0;
  /** `takeBack` was answered since Bard came on screen: its player is on screen too. */
  private given = false;
  private givenAt = new Map<number, { kept: KeptPlace | null; known: NativeReturn['known']; moved: NativeReturn['moved'] }>();
  private listener: ((e: { shown: boolean; atMs: number }) => void) | null = null;
  /** Events the web code has not run yet, while it is frozen. */
  private frozen: Array<{ shown: boolean; atMs: number }> | null = null;
  /** Answers it does not get either until it wakes; they were given long before. */
  private waking: { promise: Promise<void>; resolve: () => void } | null = null;

  constructor(
    readonly player: SharedPlayer,
    readonly drive: FakeDrive,
  ) {
    player.onCommand = (command) => {
      if (this.ownsPlace && !(this.onScreenNow && this.given)) this.trespasses.push(command);
      if (command === 'load' || command === 'seek') this.settle();
    };
  }

  get kept(): KeptPlace | null {
    return (this.handoff && this.keptOf.get(this.handoff.book.id)) ?? null;
  }
  set kept(kept: KeptPlace | null) {
    if (kept) this.keptOf.set(this.handoff!.book.id, kept);
    else if (this.handoff) this.keptOf.delete(this.handoff.book.id);
  }

  get ownsPlace(): boolean {
    if (this.owner === 'leaving' && Date.now() - this.leftAtMs >= 15_000) this.takeOver();
    return this.owner === 'native';
  }
  private takeOver(): void {
    this.owner = 'native';
    if (this.player.state === 'playing') this.follow();
  }

  /** `handoff.goTo` was followed, or is void. */
  private settle(): void {
    this.done = Math.max(this.done, this.handoff?.goTo?.n ?? 0);
  }
  private follow(): void {
    const { goTo } = this.handoff ?? {};
    if (!goTo || goTo.n <= this.done) return;
    this.settle();
    this.put(goTo);
  }
  /** Loads the book of the hand-off at this place. */
  private put({ partFileId, partOffsetMs }: { partFileId: string; partOffsetMs: number }): void {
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
  private tell(e: { shown: boolean; atMs: number }): void {
    if (this.frozen) this.frozen.push(e);
    else this.listener?.(e);
  }
  /** The page is gone; the service lives on, and owns the place until the screens take it back. */
  pageDied(): void {
    this.listener = null;
    this.frozen = null;
    this.waking = null;
    this.given = false;
    this.owner = 'native';
  }

  /** Android ended the service, and starts it again: what is on disk is all it has. */
  restart(): void {
    this.player.loaded = null;
    this.player.state = 'idle';
    this.owner = 'native';
  }

  /** Heard natively up to here, and saved on the phone. */
  hear(offsetMs: number, partIndex = 0): void {
    if (this.frozen) Object.assign(this.player.loaded!, { partIndex, offsetMs });
    else this.player.reach(offsetMs, partIndex);
    this.save();
  }
  play(): void {
    this.follow();
    const { book, record } = this.handoff!;
    const loaded = this.player.loaded?.sources ?? [];
    if (loaded.length !== book.parts.length || loaded.some((s, i) => s.fileId !== book.parts[i]!.fileId)) {
      this.put(this.kept ?? this.known?.record ?? record ?? { partFileId: '', partOffsetMs: 0 });
    }
    this.state('playing');
    this.pausedAtMs = null;
  }
  stop(): void {
    this.state('paused');
    this.pausedAtMs = Date.now();
    this.save();
  }
  private state(s: PlayerState): void {
    if (this.frozen) this.player.state = s;
    else this.player.emitState(s);
  }
  private save(finished = false): void {
    const { partIndex, offsetMs, sources } = this.player.loaded!;
    const fileId = sources[partIndex]!.fileId;
    const parts = this.handoff?.book.parts ?? [];
    if (parts[partIndex]?.fileId !== fileId) return; // not the book it was handed
    const listenedAt = this.later();
    this.kept = {
      partFileId: fileId,
      partOffsetMs: offsetMs,
      bookPositionMs: parts.slice(0, partIndex).reduce((sum, p) => sum + p.durationMs, 0) + offsetMs,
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
      this.drive.writeAppData(name, text);
      this.written.push(text);
      this.known = { record: rest.record, version: this.drive.appData(name)!.version };
      this.kept = null;
    }
    return action;
  }

  // ---- BardNative

  private async answer(call: Call, entry: string = call): Promise<void> {
    if (call !== 'mayWrite') this.calls.push(entry);
    const failing = this.fails[call] ?? 0;
    if (failing > 0) this.fails[call] = failing - 1;
    if (this.latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    await this.waits[call];
    await this.waking?.promise;
    if (failing > 0) throw new Error(`${call} failed`);
  }
  async putHandoff(handoff: Handoff): Promise<void> {
    await this.answer('putHandoff');
    if (this.ownsPlace) {
      this.ignored++;
      return;
    }
    if (this.handoff?.goTo?.n !== handoff.goTo?.n) this.settle();
    this.handoff = structuredClone(handoff);
    const { id } = handoff.book;
    this.latestMs.set(id, Math.max(this.latestMs.get(id) ?? 0, handoff.latestAt ? Date.parse(handoff.latestAt) : 0));
    this.handoffs.push(this.handoff);
    this.known = null;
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
  async takeBack(): Promise<{ id: number; place: NativeReturn | null }> {
    if (!this.onScreenNow) {
      await this.answer('takeBack', 'takeBack!');
      throw new Error('not on screen');
    }
    this.owner = 'native';
    this.given = true;
    const id = ++this.lastId;
    const { handoff, known, kept, moved, player } = this;
    this.givenAt.set(id, { kept, known, moved });
    const { loaded } = player;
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
    const text = JSON.stringify(place);
    await this.answer('takeBack');
    return { id, place: JSON.parse(text) as NativeReturn | null };
  }
  async returned(id: number): Promise<void> {
    await this.answer('returned');
    const given = this.givenAt.get(id);
    if (!given) return;
    if (this.kept === given.kept) this.kept = null;
    if (this.moved === given.moved) this.moved = null;
    if (this.onScreenNow && id === this.lastId) this.owner = 'screens';
  }
  async pause(): Promise<void> {
    await this.answer('pause');
    this.state('paused');
    this.pausedAtMs = Date.now();
    this.save();
  }
  onScreen(cb: (e: { shown: boolean; atMs: number }) => void): () => void {
    this.listener = cb;
    return () => {
      if (this.listener === cb) this.listener = null;
    };
  }
}
