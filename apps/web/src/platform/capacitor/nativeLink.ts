import type { BardNative, BardPlugin, CoverTint, GivenBack, Handoff, NativeCode, NativeEvent, PhoneSettings, Progress } from './bridge';

type Type = NativeEvent['type'];
type EventOf<T extends Type> = Extract<NativeEvent, { type: T }>;
type Command = 'load' | 'play' | 'pause' | 'seek' | 'setRate' | 'setVolume' | 'setEffects' | 'setSleep';

export function codeOf(e: unknown): NativeCode | undefined {
  return (e as { code?: NativeCode } | null)?.code;
}

/** Rejects after `ms`. The bridge itself knows no limit. */
export function inTime<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no answer in time')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** How long a command to the player may take. It only starts something there. */
const COMMAND_MS = 5_000;

/**
 * Plan 3.1: the page's one line to the native part, for the player, the hand-over and the sign-in. Events come in
 * the order in which they were sent, and before an answer that was sent after them.
 */
export class NativeLink implements BardNative {
  private readonly cbs = new Map<Type | 'taken', Set<(e: never) => void>>();
  private lastScreen: EventOf<'screen'> | null = null;

  constructor(private readonly plugin: BardPlugin) {
    plugin
      .listen({}, (e) => {
        if (!e) return;
        if (e.type === 'screen') this.lastScreen = e;
        this.tell(e.type, e);
      })
      // Then the native part keeps the place, and `takeBack` says so.
      .catch(() => {});
  }

  private tell(type: Type | 'taken', e?: NativeEvent): void {
    for (const cb of [...(this.cbs.get(type) ?? [])]) cb(e as never);
  }

  on<T extends Type>(type: T, cb: (e: EventOf<T>) => void): () => void;
  /** The place has just become the screens'. */
  on(type: 'taken', cb: () => void): () => void;
  on(type: Type | 'taken', cb: (e: never) => void): () => void {
    const all = this.cbs.get(type) ?? new Set();
    this.cbs.set(type, all.add(cb));
    return () => all.delete(cb);
  }

  /**
   * A command to the player. Never rejects. Refused, nothing has happened there: the player is not the screens'
   * any more, and their next question whether it is brings the place back. Without an answer in time it can still
   * be carried out: the events tell.
   */
  async command<C extends Command>(command: C, ...options: Parameters<BardPlugin[C]>): Promise<'done' | 'refused' | 'failed'> {
    try {
      const run = this.plugin[command] as (...o: Parameters<BardPlugin[C]>) => Promise<void>;
      await inTime(run.apply(this.plugin, options), COMMAND_MS);
      return 'done';
    } catch (e) {
      return codeOf(e) === 'refused' ? 'refused' : 'failed';
    }
  }

  // ---- BardNative

  putNarration(table: string): Promise<void> {
    return this.plugin.putNarration({ table });
  }
  putHandoff(handoff: Handoff): Promise<void> {
    return this.plugin.putHandoff({ handoff });
  }
  putProgress(bookId: string, progress: Progress): Promise<void> {
    return this.plugin.putProgress({ bookId, progress });
  }
  setPhone(phone: PhoneSettings): Promise<void> {
    return this.plugin.setPhone(phone);
  }
  letGo(): Promise<void> {
    return this.plugin.letGo();
  }
  leave(): Promise<void> {
    return this.plugin.leave();
  }
  async mayWrite(): Promise<boolean> {
    return (await this.plugin.mayWrite()).ours;
  }
  takeBack(): Promise<GivenBack> {
    return this.plugin.takeBack();
  }
  async returned(id: number): Promise<GivenBack | null> {
    const { back } = await this.plugin.returned({ id });
    if (!back) this.tell('taken');
    return back ?? null;
  }
  pause(): Promise<void> {
    return this.plugin.pause();
  }
  setSleep(sleep: Handoff['sleep']): Promise<void> {
    return this.plugin.setSleep({ sleep });
  }
  putCover(bookId: string, base64: string | null, tint: CoverTint | null): Promise<void> {
    return this.plugin.putCover({ bookId, base64, tint });
  }
  onScreen(cb: (e: { shown: boolean; atMs: number }) => void): () => void {
    const stop = this.on('screen', cb);
    // The page can begin off screen, and hear of that before anybody else is there to listen.
    const missed = this.lastScreen;
    if (missed) queueMicrotask(() => cb(missed));
    return stop;
  }
  onGiven(cb: () => void): () => void {
    return this.on('given', cb);
  }
}
