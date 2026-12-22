<script lang="ts">
  // Task 16: the Player screen (plan Task 16, Step 1 — layout A from spec §7).
  // Reads everything from the stores; every action goes through the app
  // context's controller / sync surfaces.
  //
  // Plan 1.3 Task 7: the desktop assembly — a centred column (cover, serif
  // title, both progress bars, transport, tool row) and idle-driven auto-hide: the chrome fades after 2.5 s of no movement
  // (4 s on phone), a focus view crossfades chapter + book percentage over
  // the fading controls, and the sidebar follows via playerChromeHidden.
  //
  // Plan 1.3 Task 8: the phone assembly — the player opens in the resting
  // view (cover large and centred, controls gone, hint underneath); a tap
  // anywhere on the scene brings the controls back over a bottom gradient.
  import PlayerMenu from '../components/PlayerMenu.svelte';
  import BookMenu from '../components/BookMenu.svelte';
  import PlayerSheets from '../components/PlayerSheets.svelte';
  import PlayerBackdrop from '../components/player/PlayerBackdrop.svelte';
  import AudioWave from '../components/player/AudioWave.svelte';
  import BookProgress from '../components/player/BookProgress.svelte';
  import ChapterProgress from '../components/player/ChapterProgress.svelte';
  import Transport from '../components/player/Transport.svelte';
  import ToolRow from '../components/player/ToolRow.svelte';
  import Toast from '../components/player/Toast.svelte';
  import ChapterDrawer from '../components/player/ChapterDrawer.svelte';
  import Icon from '../icons/Icon.svelte';
  import { goBack, isWide, playerChromeHidden, playerSheet, sheetAnchor } from '../stores/layout';
  import { animatedPlayer, controlsMode, keepScreenOn, playerBackground, tapHintCount } from '../stores/playerPrefs';
  import { onDestroy } from 'svelte';
  import { get } from 'svelte/store';
  import { createIdleTracker, controlsShown, type IdleTracker } from '../playerIdle';
  import {
    controllerState,
    coverUrls,
    downloadedIds,
    getAppContext,
    indexEntries,
    library,
    progressByBook,
  } from '../stores/app';

  const ctx = getAppContext();
  // Plan 1.1 Task 8: sheets are shared with the desktop player bar.
  const sheet = $derived($playerSheet);
  // Plan 1.3 Task 2: anchor element for the book menu popover.
  let moreBtnEl = $state<HTMLElement | null>(null);

  const st = $derived($controllerState);
  const book = $derived(st?.bookId ? $library.books[st.bookId] : undefined);
  const series = $derived(book?.seriesId ? $library.series[book.seriesId] : undefined);
  const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
  const chapters = $derived(entry?.chapters ?? []);
  const author = $derived(entry?.meta?.author);
  const bookNumber = $derived((() => {
    if (!series || !book) return 1;
    const ordered = [...series.bookIds].sort(
      (a, b) => ($library.books[a]?.seriesIndex ?? 0) - ($library.books[b]?.seriesIndex ?? 0),
    );
    const idx = ordered.indexOf(book.id);
    return idx >= 0 ? idx + 1 : 1;
  })());
  const chIndex = $derived(st?.chapterIndex ?? 0);
  const chStart = $derived(chapters[chIndex]?.startMs ?? 0);
  const chEnd = $derived(chapters[chIndex + 1]?.startMs ?? st?.totalMs ?? 0);
  const chElapsed = $derived(Math.max(0, (st?.bookMs ?? 0) - chStart));
  const coverUrl = $derived(st?.bookId ? $coverUrls[st.bookId] : undefined);

  // ---- Plan 1.3 Task 7: auto-hiding controls -------------------------------

  // Phones open at rest: starting shown would flash the controls first.
  let idleVis = $state(get(isWide));
  let idle: IdleTracker | null = null;
  /** A progress bar is being dragged. */
  let dragging = $state(false);

  // Wide screens hide after 2.5 s, phones after 4 s; the tracker is rebuilt
  // when the viewport crosses the breakpoint. Phones open at rest (Task 8):
  // the desktop keeps the controls up until the first idle timeout.
  $effect(() => {
    const tracker = createIdleTracker({ timeoutMs: $isWide ? 2500 : 4000, initiallyVisible: $isWide });
    idle = tracker;
    const stop = tracker.visible.subscribe((v) => (idleVis = v));
    return () => {
      stop();
      tracker.dispose();
      idle = null;
    };
  });

  const shown = $derived(controlsShown($controlsMode, idleVis));
  /** Resting: wide screens use `resting`, the phone scene uses `rest` (Task 8). */
  const resting = $derived(!shown);

  // Plan 1.3 Task 8: the "tap to show controls" hint shows while the user has
  // opened the player fewer than three times. The count increments once per
  // open (the effect below); the snapshot is taken at init so the increment
  // cannot flip the hint mid-render.
  const showHint = get(tapHintCount) < 3;
  $effect(() => {
    tapHintCount.update((n) => n + 1);
  });

  // Holds keep the controls up: an open menu, a drag, or focus inside them.
  $effect(() => {
    if ($playerSheet !== '') idle?.hold('menu');
    else idle?.release('menu');
  });

  $effect(() => {
    if (dragging) idle?.hold('drag');
    else idle?.release('drag');
  });

  // The sidebar fades with the controls, but only on the player route.
  $effect(() => {
    playerChromeHidden.set($isWide && !shown);
    return () => playerChromeHidden.set(false);
  });

  // ---- Plan 1.5 Task 4: keep the screen on ----------------------------------

  /** Paused for longer than this, the screen may sleep. */
  const PAUSE_LIMIT_MS = 10 * 60_000;

  let notice = $state('');
  const screenLock = ctx?.createScreenLock?.({
    onRefused: () => {
      keepScreenOn.set(false);
      notice = "Your device didn't allow this";
    },
  });
  onDestroy(() => screenLock?.dispose());

  const hasBook = $derived(!!st?.bookId);
  const playing = $derived(st?.playing ?? false);
  /**
   * When the current pause began: at the latest, when the player was opened.
   * Switching Screen on starts it again, or a late tap would do nothing.
   */
  let pausedAt = Date.now();

  $effect(() => {
    void $keepScreenOn;
    if (!playing) pausedAt = Date.now();
  });

  $effect(() => {
    const on = $keepScreenOn && hasBook;
    const paused = !playing;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = (): void => {
      clearTimeout(timer);
      const leftMs = pausedAt + PAUSE_LIMIT_MS - Date.now();
      const wanted = on && (!paused || leftMs > 0);
      screenLock?.set(wanted);
      if (wanted && paused) timer = setTimeout(update, Math.min(leftMs, PAUSE_LIMIT_MS)); // the clock can be set back
    };
    update();
    // Timers sleep with a hidden page, so the clock is read again when it is
    // back. On the window's capture phase: before the lock hears of it and asks.
    window.addEventListener('visibilitychange', update, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('visibilitychange', update, true);
    };
  });

  function closeSheet(): void {
    playerSheet.set('');
    sheetAnchor.set(null);
  }

  // Leaving the player closes its menus: the store is shared with the player
  // bar, which would open the same one over the next screen.
  onDestroy(closeSheet);

  /** Plan 1.2 Task 9 (L1): back to wherever the player was opened from. */
  function collapse(): void {
    goBack('#/');
  }

  /** L2: a chapter title that already carries a number stands alone. */
  const chapterLine = $derived((() => {
    const t = chapters[chIndex]?.title ?? '';
    return /\d/.test(t) ? t : `Chapter ${chIndex + 1}${t ? ` · ${t}` : ''}`;
  })());

  /** The pill (spec, "Progress"): "Chapter n of N", plus the title on desktop. */
  const pillText = $derived((() => {
    const place = `Chapter ${chIndex + 1} of ${Math.max(1, chapters.length)}`;
    const t = chapters[chIndex]?.title ?? '';
    return $isWide && t ? `${place} · ${t}` : place;
  })());

  // Focus-view numbers: chapter progress fills the hairline, the label shows
  // the whole-book percentage.
  const chPct = $derived(Math.round((chElapsed / Math.max(1, chEnd - chStart)) * 100));
  const bookPct = $derived(Math.round(((st?.bookMs ?? 0) / Math.max(1, st?.totalMs ?? 1)) * 100));

  function openBookMenu(): void {
    if (moreBtnEl) sheetAnchor.set(moreBtnEl);
    playerSheet.set('menu');
  }

  /** The pill and the list button open the drawer (wide) or the sheet; focus returns to them. */
  function openChapters(el: HTMLElement): void {
    sheetAnchor.set(el);
    playerSheet.set('chapters');
  }

  // Plan 1.3 Task 8: a tap that wakes the resting scene must not also press
  // whatever control now sits under the finger — the controls become
  // clickable the instant the wake lands, and the click that follows the
  // wake pointerdown would hit them (and take focus, holding the controls).
  // Swallow that one click at the window, before any control sees it.
  let wokenAt = 0;
  let wakeDown: EventTarget | null = null;
  function wake(e: PointerEvent): void {
    if (resting) {
      wokenAt = Date.now();
      wakeDown = e.target;
    }
    idle?.activity();
  }
  $effect(() => {
    const onClick = (e: MouseEvent): void => {
      if (Date.now() - wokenAt > 350) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('[role="dialog"]')) return; // outside-taps still close sheets
      // Swallow only the click the wake gesture turned into a press: one that
      // lands on a control that appeared under the finger after the pointer
      // went down. A click on the very element the pointer went down on is
      // intended — hide mode keeps ⋮ clickable at rest (mockup .soft).
      const same = e.target === wakeDown;
      wokenAt = 0;
      wakeDown = null;
      if (!same) e.stopPropagation();
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  });

  // Fix F4: only *keyboard* focus holds the controls. A mouse click leaves
  // the button focused too, and holding for that would end auto-hide for good.
  function holdFocus(e: FocusEvent): void {
    idle?.activity();
    if ((e.target as HTMLElement | null)?.matches?.(':focus-visible')) idle?.hold('focus');
  }

  function releaseFocus(): void {
    idle?.release('focus');
  }
</script>

<svelte:window
  onmousemove={() => idle?.activity()}
  onkeydown={() => idle?.activity()}
  onfocusin={holdFocus}
  onfocusout={releaseFocus}
/>

<!-- Left of ⋮ on phones, at the window's edge on desktop. Distinct from the
     pill's "Chapters": two identical accessible names on one screen are
     indistinguishable to a screen reader. -->
{#snippet chapterListButton()}
  <button class="player-chapters" aria-label="Chapter list" onclick={(e) => openChapters(e.currentTarget)}>
    <Icon name="list" size={22} />
  </button>
{/snippet}

{#if !st}
  <main class="player-empty">
    <p>Nothing playing. Pick a book from the library.</p>
  </main>
{:else}
  <main
    class={[
      'player',
      coverUrl !== undefined ? 'player-tinted' : '',
      resting ? ($isWide ? 'resting' : 'rest') : '',
      $controlsMode === 'hide' ? 'hidemode' : '',
      $playerBackground === 'minimal' ? 'flat' : '',
    ].join(' ')}
    onpointerdown={wake}
  >
    <!-- Plan 1.3 Task 5: live cover background -->
    <PlayerBackdrop coverUrl={coverUrl} seed={st.bookId ?? ''} animated={$animatedPlayer} background={$playerBackground} />

    <!-- Plan 1.3 Task 8: the phone scene fades to the cover at rest -->
    {#if !$isWide}
      <div class="player-fade" aria-hidden="true"></div>
    {/if}

    <div class="player-grid">
      <section class="player-main">
        <header class={['player-top', resting ? 'ctl-hidden' : ''].join(' ')}>
          <button class="player-collapse" aria-label="Collapse player" onclick={collapse}>
            <Icon name="chevron-down" size={22} />
          </button>
          <span class="player-series">{series ? `${series.title} · Book ${bookNumber}` : (book?.title ?? '')}</span>
          {#if book}
            {#if !$isWide}{@render chapterListButton()}{/if}
            <button class="player-more" aria-label="Book menu" bind:this={moreBtnEl} onclick={openBookMenu}>
              <Icon name="more" size={22} />
            </button>
            {#if $isWide}{@render chapterListButton()}{/if}
          {/if}
        </header>

        <div class="player-cover-wrap">
          {#if coverUrl}
            <img class="player-cover" src={coverUrl} alt={`Cover of ${book?.title ?? 'the book'}`} />
          {:else}
            <div class="player-cover player-cover-placeholder">
              <span>{book?.title ?? ''}</span>
            </div>
          {/if}
        </div>

        <h1 class="player-title">{book?.title ?? ''}</h1>
        {#if author}
          <p class="player-author">{author}</p>
        {/if}

        <div class="player-stack">
          <!-- Plan 1.3 Task 7/8: focus view (chapter + book percentage)
               crossfade over the controls while they hide. -->
          <div class="focus-info" aria-hidden="true">
            <p class="fi-chapter">{chapterLine}</p>
            <div class="fi-hair"><span style={`--p: ${chPct}%`}></span></div>
            <p class="fi-pct">{bookPct}% of book</p>
          </div>
          <div class="player-controls">
            <div class={['ctl-group', resting ? 'ctl-hidden' : ''].join(' ')}>
              <BookProgress onDragStart={() => (dragging = true)} onDragEnd={() => (dragging = false)} />
              <div class="player-pill-row">
                <button class="player-pill" aria-label="Chapters" onclick={(e) => openChapters(e.currentTarget)}>
                  <span class="pill-text">{pillText}</span>
                  <Icon name="chevron-down" size={14} />
                </button>
              </div>
              <ChapterProgress onDragStart={() => (dragging = true)} onDragEnd={() => (dragging = false)} />
              <Transport />
            </div>
            <ToolRow class={resting ? 'ctl-hidden' : ''} compact={!$isWide} screenLock={screenLock?.supported ?? false} />
          </div>
        </div>
      </section>
    </div>

    <!-- Plan 1.3 Task 8: the phone hint, first three opens only -->
    {#if !$isWide && showHint}
      <p class="player-hint">Tap to show controls</p>
    {/if}

    <!-- Not in the tool row, whose toast hides with the controls. -->
    <Toast class="player-notice" message={notice} onClear={() => (notice = '')} />

    <PlayerSheets chapterSheet={!$isWide} />
    <ChapterDrawer open={$isWide && sheet === 'chapters'} onClose={closeSheet} />

    <!-- book menu -->
    <PlayerMenu open={sheet === 'menu'} anchor={moreBtnEl} title={book?.title ?? 'Book'} onClose={closeSheet}>
      {#if book}
        <BookMenu
          book={book}
          series={series}
          downloaded={$downloadedIds.has(book.id)}
          finished={$progressByBook[book.id]?.finished ?? false}
          playerControls
          onClose={closeSheet}
        />
      {/if}
    </PlayerMenu>

    <!-- Plan 1.3 Task 5: audio wave visualizer -->
    <AudioWave animated={$animatedPlayer} color="var(--book-accent)" />
  </main>
{/if}