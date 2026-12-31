/**
 * Lifecycle wiring and the refresh schedule (plan 1.2 Task 0, split out of
 * `ui/stores/app.ts`).
 */
import { get } from 'svelte/store';
import { controllerState, libraryFolders, openResult, settings, type AppContext } from '../ui/stores/app';

/** Library refresh cadence while the tab is visible (plan Task 15). */
export const REFRESH_INTERVAL_MS = 15 * 60_000;

/** Final review (R21): how often a paused open book is looked up again while the page is visible. */
export const LOOK_INTERVAL_MS = 60_000;

/**
 * Refreshes the library every `intervalMs` while the document is visible; a
 * refresh that went stale while hidden runs immediately when it becomes
 * visible again. Returns a stop function.
 */
export function startAutoRefresh(
  refresh: () => Promise<void> | void,
  intervalMs: number = REFRESH_INTERVAL_MS,
): () => void {
  let lastMs = 0; // 0 = never refreshed
  const run = (): void => {
    lastMs = Date.now();
    void Promise.resolve(refresh()).catch(() => {
      // Offline or expired token: the next tick (or visibility) retries.
    });
  };
  const timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    run();
  }, intervalMs);
  const onVisibility = (): void => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (Date.now() - lastMs >= intervalMs) run();
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  return () => {
    clearInterval(timer);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
  };
}

/** Looks in Drive for a move of the open book made elsewhere, unless it plays or a question is up. */
export async function recheckOpenBook(ctx: AppContext): Promise<void> {
  const bookId = ctx.controller.currentBookId;
  const st = get(controllerState);
  if (!bookId || !st || st.playing || get(openResult) || ctx.controller.isParked) return;
  if (ctx.auth.state() !== 'signed-in') return;
  if (ctx.handover && !(await ctx.handover.owns())) return;
  // Plan 1.5 Task 2: no prompt, so a closed gate means an answer is on its
  // way; the controller looks again after it.
  if (get(settings).followLastPosition) return ctx.controller.recheck();
  if (st.awaitingDecision) return;
  const token = ctx.controller.decisionToken();
  if (!token) return;
  try {
    const result = await ctx.sync.open(bookId);
    // The user may have switched books or pressed play meanwhile, or a
    // flush may have raised a decision (final review): that one stands.
    const now = get(controllerState);
    if (ctx.controller.currentBookId !== bookId || !now || now.playing) return;
    if (now.awaitingDecision || get(openResult)) return;
    if (result.kind === 'other-device' || result.kind === 'conflict') {
      void ctx.controller.requestDecision(result, token);
    } else if (result.kind === 'ok' && !ctx.controller.isAt(result.record)) {
      // m2: a newer record within the 30 s rule, or from this same device
      // (a second window), never prompts — apply it while paused.
      await ctx.controller.choose({ ...result.record, record: result.record }, token);
    }
  } catch {
    // Offline: nothing to compare against.
  }
}

/**
 * Plan 4.2 Task 4: tells the open ebook when the device may have slept, so that Drive is asked before a page
 * turned now counts more than one read elsewhere.
 */
function watchReading(ctx: AppContext): () => void {
  const { reading } = ctx;
  if (!reading) return () => {};
  /** The window lost the focus. Not to the book's own frame, which the browser tells in the same way. */
  let away = false;
  let checking: ReturnType<typeof setTimeout> | undefined;
  const onVisibility = (): void => (document.visibilityState === 'hidden' ? reading.asleep() : reading.woke());
  const onShow = (e: PageTransitionEvent): void => {
    if (e.persisted) reading.woke();
  };
  const onBlur = (): void => {
    checking = setTimeout(() => (away ||= !document.hasFocus()));
  };
  const onFocus = (): void => {
    clearTimeout(checking);
    if (away) reading.woke();
    away = false;
  };
  const onOnline = (): void => {
    reading.online();
    ctx.downloads?.online?.(); // after it: until then nothing is asked
    ctx.keepCurrent?.online();
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pageshow', onShow);
  window.addEventListener('blur', onBlur);
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onOnline);
  return () => {
    clearTimeout(checking);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pageshow', onShow);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('online', onOnline);
  };
}

/**
 * Plan 1.1 Task 4 (#7): lifecycle wiring. Hiding or leaving the page saves
 * the position and flushes; coming back online flushes; coming back to the
 * foreground re-checks the open (paused) book for moves made elsewhere.
 *
 * Final review (R21): with `followLastPosition` on, so do a returning
 * connection, the window getting focus, and every minute while visible. A
 * window left open would otherwise play on from an old place.
 *
 * Plan 3.1: with a hand-over (Android), leaving and coming back is not the
 * page's business: `ctx.handover` saves, sends and looks at the right moment.
 */
export function installLifecycle(ctx: AppContext): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};
  const save = (): Promise<void> =>
    ctx.controller
      .saveIfChanged()
      .catch(() => {})
      .then(() => ctx.requestFlush());
  const saveAndFlush = (): void => void save();
  /** The re-check under way, so events that come together look once. */
  let looking: Promise<void> | null = null;
  let disposed = false;
  const look = (): void => {
    const run: Promise<void> = recheckOpenBook(ctx)
      .catch(() => {})
      .then(() => {
        if (looking === run) looking = null;
      });
    looking = run;
  };
  const canFollow = (): boolean => get(settings).followLastPosition && document.visibilityState !== 'hidden';
  const lookAgain = (): void => {
    // While the position is being settled, a look is already on its way.
    if (!looking && canFollow() && navigator.onLine !== false && !get(controllerState)?.awaitingDecision) look();
  };
  const onVisibility = (): void => {
    if (document.visibilityState === 'hidden') return saveAndFlush();
    look();
    void ctx.syncEdits();
  };
  const onOnline = (): void => {
    // The flush first: what it uploads would only make the look start over. Not
    // `lookAgain`: a look still waiting for the lost connection doesn't count.
    void ctx.requestFlush().then(() => {
      if (!disposed && canFollow()) look();
    });
    void ctx
      .syncSettings()
      .then(() => {
        if (disposed) return;
        // Plan 4.1 Task 7: chosen on another device, or here while offline.
        for (const { id, root } of get(libraryFolders)) if (!root) void ctx.services.scanLibraryFolder(id);
      })
      .catch(() => {});
    void ctx.syncEdits();
    void ctx.hardcover?.sync();
  };
  // Plan 5: on a phone as well; there the place comes to the page when Bard is back.
  const onLeave = (): void => {
    if (document.visibilityState === 'hidden') ctx.hardcover?.leave();
  };
  document.addEventListener('visibilitychange', onLeave);
  const byPage = !ctx.handover;
  if (byPage) {
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', saveAndFlush);
  }
  window.addEventListener('online', onOnline);
  const stopQuit = ctx.desktop?.beforeQuit(async () => void (await Promise.all([save(), ctx.stats?.leave()])));
  const stopReading = watchReading(ctx);
  window.addEventListener('focus', lookAgain);
  const timer = setInterval(lookAgain, LOOK_INTERVAL_MS);
  return () => {
    disposed = true;
    stopQuit?.();
    stopReading();
    clearInterval(timer);
    window.removeEventListener('focus', lookAgain);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('visibilitychange', onLeave);
    window.removeEventListener('pagehide', saveAndFlush);
    window.removeEventListener('online', onOnline);
  };
}
