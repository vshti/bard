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
  //
  // Plan 1.7 Task 2: a layer over the library. All that moves is in
  // `.player-scene`; the menus stay outside it, as a moving parent would carry
  // and clip their fixed panels. Only phase `open` counts as an opened player.
  import PlayerMenu from '../components/PlayerMenu.svelte';
  import HardcoverMark from '../components/hardcover/HardcoverMark.svelte';
  import { syncSigns } from '../stores/syncSigns';
  import BookMenu from '../components/BookMenu.svelte';
  import PlayerSheets from '../components/PlayerSheets.svelte';
  import CoverArt from '../components/CoverArt.svelte';
  import { bookBackdrop } from '../bookBackdrop.svelte';
  import EdgesPanel from '../components/player/EdgesPanel.svelte';
  import RestSizePanel from '../components/player/RestSizePanel.svelte';
  import BackgroundPanel from '../components/player/BackgroundPanel.svelte';
  import PlayerBackdrop from '../components/player/PlayerBackdrop.svelte';
  import AudioWave from '../components/player/AudioWave.svelte';
  import BookProgress from '../components/player/BookProgress.svelte';
  import ChapterProgress from '../components/player/ChapterProgress.svelte';
  import Transport from '../components/player/Transport.svelte';
  import ToolRow from '../components/player/ToolRow.svelte';
  import Toast from '../components/player/Toast.svelte';
  import ChapterDrawer from '../components/player/ChapterDrawer.svelte';
  import Icon from '../icons/Icon.svelte';
  import MapsPanel from '../components/player/MapsPanel.svelte';
  import { isLow, isUpright, isWide, mapsOpen, playerChromeHidden, playerSheet, sheetAnchor } from '../stores/layout';
  import { animatedPlayer, controlsMode, keepScreenOn, playerBackground, restSize, tapHintCount, textPlace } from '../stores/playerPrefs';
  import { onDestroy, onMount } from 'svelte';
  import { get, readable } from 'svelte/store';
  import { isEbook } from '../../core/types';
  import { ownShape } from '../coverLook';
  import { orderedSeriesAudiobooks } from '../libraryView';
  import { createIdleTracker, controlsShown, type IdleTracker } from '../playerIdle';
  import { draggable } from '../gestures/drag';
  import { playerDrag } from '../gestures/playerDrag';
  import { createSideTaps } from '../gestures/sideTaps';
  import TextWheel from '../components/player/TextWheel.svelte';
  import PlayerFlash from '../components/player/PlayerFlash.svelte';
  import { skipStep } from '../skip';
  import ReadListen from '../components/ReadListen.svelte';
  import { readerHash } from '../router';
  import { glide, growFrom, leavePlayer, openerRect, playerLayer, reducedMotion, sceneOpacity, swapLayer, travelDistance, type LayerPhase } from '../playerLayer';
  import {
    coverLooks,
    coverUrls,
    heardCover,
    pairedBooks,
    downloadedIds,
    getAppContext,
    indexEntries,
    library,
    platformHas,
    progressByBook,
    silenceText,
    sleepExtended,
    formatClock,
  } from '../stores/app';

  import { drawnState } from '../stores/drawnState';
  import { eInk } from '../stores/eInk';

  let { phase = 'open' }: { phase?: LayerPhase } = $props();
  const { progress } = playerLayer;
  const opened = $derived(phase === 'open');

  const ctx = getAppContext();
  // Plan 1.1 Task 8: sheets are shared with the desktop player bar.
  const sheet = $derived($playerSheet);
  const backdrop = bookBackdrop(() => st?.bookId ?? undefined, { wideWhen: '(min-aspect-ratio: 1/1)', hasGlow: false });
  // Plan 1.3 Task 2: anchor element for the book menu popover.
  let moreBtnEl = $state<HTMLElement | null>(null);

  const st = $derived($drawnState);
  const hasBook = $derived(!!st?.bookId);
  const book = $derived(st?.bookId ? $library.books[st.bookId] : undefined);
  const series = $derived(book?.seriesId ? $library.series[book.seriesId] : undefined);
  const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
  const canRead = $derived(!!book && isEbook(book) && !entry?.ebook?.locked);
  /** Plan 4.3: Play makes no sound then, and this says why. */
  const pastSound = $derived(st?.over ? 'Nothing is spoken after your page' : '');
  const chapters = $derived(entry?.chapters ?? []);
  const author = $derived(entry?.meta?.author);
  const bookNumber = $derived((() => {
    if (!series || !book) return 1;
    const idx = orderedSeriesAudiobooks($library, series.id).findIndex((b) => b.id === book.id);
    return idx >= 0 ? idx + 1 : 1;
  })());
  const chIndex = $derived(st?.chapterIndex ?? 0);
  const chStart = $derived(chapters[chIndex]?.startMs ?? 0);
  const chEnd = $derived(chapters[chIndex + 1]?.startMs ?? st?.totalMs ?? 0);
  const chElapsed = $derived(Math.max(0, (st?.bookMs ?? 0) - chStart));
  const coverId = $derived(st?.bookId ? heardCover($coverUrls, st.bookId, $pairedBooks) : undefined);
  const coverUrl = $derived(coverId ? $coverUrls[coverId] : undefined);
  const ebook = $derived(!!book && isEbook(book));
  /** The cover's own, for the place it stands in and moves with. */
  const coverShape = $derived(ownShape(coverId ? $coverLooks[coverId] : null, ebook && coverId === st?.bookId));

  /** What is said stands beside the cover or under it: an audiobook's text that is written down, or that of a narrated ebook. */
  const spoken = ctx?.spoken?.now ?? readable(null);
  const written = $derived($spoken && $spoken.bookId === st?.bookId ? $spoken.text : null);
  const hasText = $derived($textPlace !== 'off' && !!st?.bookId && (!!written || !!entry?.ebook?.narrated));
  const under = $derived(hasText && !$isLow && ($textPlace === 'under' || ($textPlace === 'auto' && $isUpright)));
  const beside = $derived(hasText && !under);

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

  const shown = $derived(!hasBook || $eInk || controlsShown($controlsMode, idleVis));
  /** Resting: wide screens use `resting`, the phone scene uses `rest` (Task 8). */
  // While its size is chosen, the player shows what it will be.
  const resting = $derived(!shown || (hasBook && !$eInk && sheet === 'size'));

  // Plan 1.3 Task 8: the "tap to show controls" hint shows while the user has
  // opened the player fewer than three times. The count increments once per
  // open (the effect below); the snapshot is taken at init so the increment
  // cannot flip the hint mid-render.
  const showHint = get(tapHintCount) < 3;
  let counted = false;
  $effect(() => {
    if (!opened || counted) return;
    counted = true;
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

  // The two views stay as they are while the player moves. After the tracker's
  // effect, for a new one.
  $effect(() => {
    void $isWide;
    if (opened) idle?.release('move');
    else idle?.hold('move');
  });

  /** Movement, a key or focus shows the controls, but not on a player that is still on its way. */
  function activity(): void {
    if (opened) idle?.activity();
  }

  // The sidebar fades with the controls, but only on the player route.
  $effect(() => {
    playerChromeHidden.set($isWide && resting);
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

  // ---- Plan 3.2: a shake gave the sleep timer more ---------------------------

  sleepExtended.set(null); // of before the player was here
  $effect(() => {
    if ($sleepExtended === null) return;
    notice = `Sleep timer +10 min · ${formatClock($sleepExtended)} left`;
    sleepExtended.set(null);
  });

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
    const on = $keepScreenOn && hasBook && opened;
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

  // Leaving the player closes its menus, before it moves: none may hang over a
  // moving player, and the store is shared with the player bar.
  $effect(() => {
    if (!opened) closeSheet();
  });
  onDestroy(closeSheet);

  // ---- Plan 6.4: the maps beside the player ------------------------------------

  const maps = $derived(opened && $mapsOpen && book?.extras ? book.extras : null);
  $effect(() => {
    if (!opened || (book && !book.extras)) mapsOpen.set(false);
  });
  onDestroy(() => mapsOpen.set(false));

  // ---- Plan 1.7 Task 2: moving between the small player and the full one -----

  let playerEl = $state<HTMLElement | null>(null);
  let sceneEl = $state<HTMLElement | null>(null);
  let coverEl = $state<HTMLElement | null>(null);
  let mainEl = $state<HTMLElement | null>(null);
  /** Where things are, measured once per movement: the scene's way, and the cover's two places. */
  let distance = 0;
  let cover: { own: DOMRect; small: DOMRect } | null = null;

  // The page may be scrolled, and stays so: the player's own box is where the window is.
  onMount(() => {
    if (playerEl) playerEl.style.top = `${window.scrollY}px`;
  });

  // ---- larger without the controls: wide screens (a phone's is in the styles)

  const grows = $derived(opened && resting && $isWide && !$isLow && !$eInk && $restSize > 0);
  /** What stays free around it, and below the buttons that stay in `hide` mode. */
  const EDGE = 24;
  const BELOW_TOP = 60;

  /**
   * Cover, text, title and chapter grow as one, around their middle, which goes to the middle of the window.
   * They are scaled and not laid out anew: the lines break the same, and nothing else moves.
   */
  function grow(): void {
    const main = mainEl;
    const wrap = coverEl;
    if (!main || !wrap) return;
    const info = main.querySelector<HTMLElement>('.focus-info');
    const rows = [...main.querySelectorAll<HTMLElement>(':scope > :is(.player-title, .player-author)'), ...(info ? [info] : [])];
    if (!grows || !info) {
      for (const el of [wrap, ...rows]) el.style.translate = el.style.scale = '';
      return;
    }
    const topOf = (el: HTMLElement): number => el.offsetTop + (el === info ? (el.offsetParent as HTMLElement).offsetTop : 0);
    const wheel = wrap.querySelector<HTMLElement>('.wheel');
    const text = wheel && !under ? wheel.offsetLeft + wheel.offsetWidth - wrap.offsetWidth : 0;
    const top = wrap.offsetTop;
    const height = topOf(info) + info.offsetHeight - top;
    const room = (maps ? main.clientWidth : window.innerWidth) - 2 * EDGE;
    const from = $controlsMode === 'hide' ? BELOW_TOP : EDGE;
    const to = main.clientHeight - EDGE;
    const part = $restSize / 100;
    const most = Math.max(1, Math.min(room / (under && wheel ? Math.max(wrap.offsetWidth, wheel.offsetWidth) : wrap.offsetWidth + text), (to - from) / height));
    const by = 1 + (most - 1) * part;
    const middle = top + height / 2;
    const newMiddle = middle + ((from + to) / 2 - middle) * part;
    for (const el of [wrap, ...rows]) {
      const own = topOf(el) + el.offsetHeight / 2;
      const x = el === wrap ? (-text / 2) * by : 0;
      el.style.translate = `${x.toFixed(2)}px ${(newMiddle + (own - middle) * by - own).toFixed(2)}px`;
      el.style.scale = (el === wrap ? by : Math.max(1, Math.min(by, room / el.offsetWidth))).toFixed(4);
    }
  }
  // Before the way to the small player is measured, which starts at the usual size.
  $effect(() => {
    void [grows, $restSize, $controlsMode, beside, under, coverShape, maps, author, book?.title, chapterLine];
    grow();
  });
  $effect(() => {
    if (!grows || !mainEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(grow);
    for (const el of [mainEl, ...mainEl.querySelectorAll('.player-cover-wrap, .wheel, .player-title, .focus-info')]) observer.observe(el);
    return () => observer.disconnect();
  });

  function measure(): void {
    if (!sceneEl) return;
    sceneEl.style.setProperty('--scrolled', `${sceneEl.scrollTop}px`);
    // The cover may be on its way between its two sizes, and must hold still.
    for (const a of coverEl?.getAnimations?.() ?? []) a.pause();
    sceneEl.style.transform = '';
    if (coverEl) coverEl.style.transform = '';
    distance = travelDistance();
    // Out of the cover that was tapped, or of the small player's; always back into that one.
    const small = openerRect() ?? document.querySelector('.mini-cover, .pbar-cover')?.getBoundingClientRect();
    // Inside the scene, which brings the cover down by itself.
    cover =
      small && coverEl && !reducedMotion()
        ? { own: coverEl.getBoundingClientRect(), small: new DOMRect(small.x, small.y - distance, small.width, small.height) }
        : null;
  }

  /** Transform and opacity only, once per frame. */
  function place(p: number): void {
    if (!sceneEl) return;
    sceneEl.style.transform = opened ? '' : `translateY(${((1 - p) * distance).toFixed(3)}px)`;
    sceneEl.style.opacity = opened ? '' : String(sceneOpacity(p));
    if (coverEl) coverEl.style.transform = opened || !cover ? '' : glide(cover.own, cover.small, p);
  }

  $effect(() => {
    void coverShape; // known only now, or another book's: the way is measured anew
    if (!opened) {
      measure();
      place(get(progress)); // measuring took the transforms off
    } else {
      growFrom(null);
      for (const a of coverEl?.getAnimations?.() ?? []) a.play();
    }
  });
  $effect(() => place($progress));

  /** Another height moves the small player, and may size the cover anew. */
  function resized(): void {
    if (opened) return;
    measure();
    place(get(progress));
  }

  /** No button on a moving player can be pressed, from the keyboard either. Its sliders are `locked`. */
  function swallowClick(e: MouseEvent): void {
    if (opened) return;
    e.stopPropagation();
    e.preventDefault();
  }

  /** L2: a chapter title that already carries a number stands alone. */
  const chapterLine = $derived((() => {
    const t = chapters[chIndex]?.title ?? '';
    return /\d/.test(t) ? t : `Chapter ${chIndex + 1}${t ? ` · ${t}` : ''}`;
  })());

  /** The pill: the chapter's name (plan 10). With room for it, or without a name, also which one it is of how many. */
  const pillText = $derived((() => {
    const place = `Chapter ${chIndex + 1} of ${Math.max(1, chapters.length)}`;
    const t = chapters[chIndex]?.title ?? '';
    if (!t) return place;
    return $isWide ? `${place} · ${t}` : chapterLine;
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

  // ---- Plan 1.7 Task 3: dragging it down -------------------------------------

  const dragDown = playerDrag('down');
  const sceneDrag = draggable(() => ({
    ...dragDown,
    onStart: () => {
      press = null;
      if (!sideTaps.holding) dragDown.onStart(); // the layer ignores the rest of a drag that it was not given
    },
  }));

  // ---- Plan 6.1: double taps and a held finger ---------------------------------

  /** The speed while a finger is held: 2×, as on YouTube, or 3× for a book that is as fast as that already. */
  let faster = $state<number | null>(null);
  const sideTaps = createSideTaps({
    active: () => opened && hasBook && $playerSheet === '' && !st?.awaitingDecision,
    resting: () => resting,
    onSkip: (side) => ctx && skipStep(ctx, side),
    onHold: () => {
      const rate = (st?.speed ?? 1) < 2 ? 2 : 3;
      if (!ctx?.controller.hurry(rate)) return false;
      press = null; // no tap: it doesn't show the controls
      faster = rate;
      return true;
    },
    onRelease: () => {
      faster = null;
      ctx?.controller.hurry(null);
    },
  });

  /** The scene is taller than the window, and a finger must be able to scroll it. */
  let scrolls = $state(false);
  $effect(() => {
    void [$isWide, st?.bookId, author]; // they change what is in it
    const scene = sceneEl;
    if (!scene || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => (scrolls = scene.scrollHeight > scene.clientHeight));
    for (const el of [scene, ...scene.querySelectorAll('.player-body, .player-main > *')]) observer.observe(el);
    return () => observer.disconnect();
  });

  // Plan 1.3 Task 8: a tap that wakes the resting scene must not also press
  // whatever control now sits under the finger — the controls become
  // clickable the instant the wake lands, and the click that follows it
  // would hit them (and take focus, holding the controls).
  // Swallow that one click at the window, before any control sees it.
  // Plan 1.7 Task 3: the wake comes at the end of a press, and not when the
  // press became a drag or a scroll.
  // After a touch, the browser also makes up a mousedown, up to 300 ms later,
  // and a slider that has appeared there would seek. So that touch makes none.
  let press: { id: number; target: EventTarget | null } | null = null;
  let wokenAt = 0;
  let wakeDown: EventTarget | null = null;
  /** The touch under way is one that can only show the controls. */
  let onlyWakes = false;
  function pressed(e: PointerEvent): void {
    const target = e.target as Element;
    // Hide mode keeps the header's buttons in use at rest.
    onlyWakes = opened && resting && !!sceneEl?.contains(target) && !target.closest('button, input');
    press = opened && e.isPrimary ? { id: e.pointerId, target: e.target } : null;
    if (!resting) activity(); // they must not fade under the finger
  }
  function released(e: PointerEvent): void {
    if (e.pointerId !== press?.id) return;
    const { target } = press;
    press = null;
    if (!opened) return;
    if (resting) {
      wokenAt = Date.now();
      wakeDown = target;
    }
    idle?.activity();
  }
  function touchEnded(e: TouchEvent): void {
    if (!onlyWakes || !e.cancelable) return;
    e.preventDefault();
    // So no click comes of it, and the next one is meant.
    wokenAt = 0;
    wakeDown = null;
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
    // Opening puts the focus on the player itself, which is none of its controls.
    if (e.target === playerEl) return;
    activity();
    if ((e.target as HTMLElement | null)?.matches?.(':focus-visible')) idle?.hold('focus');
  }

  function releaseFocus(): void {
    idle?.release('focus');
  }
</script>

<svelte:window
  onresize={resized}
  onmousemove={(e) => e.buttons === 0 && activity()}
  onpointerup={released}
  onpointercancel={() => (press = null)}
  onkeydown={activity}
  onfocusin={holdFocus}
  onfocusout={releaseFocus}
/>

<!-- Left of ⋮, which is always last (plan 10). Distinct from the
     pill's "Chapters": two identical accessible names on one screen are
     indistinguishable to a screen reader. -->
{#snippet chapterListButton()}
  <button class="player-chapters" aria-label="Chapter list" onclick={(e) => openChapters(e.currentTarget)}>
    <Icon name="list" size={22} />
  </button>
{/snippet}

{#snippet collapseButton()}
  <button class="player-collapse" aria-label="Collapse player" onclick={leavePlayer}>
    <Icon name="chevron-down" size={22} />
  </button>
{/snippet}

<main
  class={[
    'player',
    coverUrl !== undefined ? 'player-tinted' : '',
    resting ? ($isWide ? 'resting' : 'rest') : '',
    $controlsMode === 'hide' ? 'hidemode' : '',
    $controlsMode === 'pin' || $eInk ? 'pinned' : '',
    $eInk || $playerBackground === 'minimal' || !hasBook ? 'flat' : '',
    opened ? '' : 'moving',
    phase === 'settling' ? 'settling' : '',
    maps && $isWide ? 'with-maps' : '',
    beside ? 'with-text' : '',
    under ? 'text-under' : '',
  ].join(' ')}
  style:--rest-size={$restSize / 100}
  tabindex="-1"
  bind:this={playerEl}
  onpointerdown={pressed}
  ontouchend={touchEnded}
  onclickcapture={swallowClick}
>
  <div class={['player-scene', scrolls ? 'scrolls' : '']} bind:this={sceneEl} {@attach sceneDrag} {@attach sideTaps.attach}>
    {#if !st?.bookId}
      <div class="player-body player-nothing">
        <header class="player-top">{@render collapseButton()}</header>
        <p class="player-empty">Nothing playing. Pick a book from the library.</p>
      </div>
    {:else}
      <!-- Plan 1.3 Task 5: live cover background -->
      {#if !$eInk}<PlayerBackdrop coverUrl={coverUrl} seed={st.bookId} animated={$animatedPlayer} paused={!opened} background={$playerBackground} picture={backdrop.picture} />{/if}

      <div class="player-body">
        <!-- Plan 1.3 Task 8: the phone scene fades to the cover at rest -->
        {#if !$isWide}
          <div class="player-fade" aria-hidden="true"></div>
        {/if}

        <div class="player-grid">
          <section class="player-main" bind:this={mainEl}>
            <header class={['player-top', resting ? 'ctl-hidden' : ''].join(' ')}>
              {@render collapseButton()}
              {#if canRead && book}
                <div class="player-switch"><ReadListen mode="listen" onRead={() => swapLayer(readerHash(book.id))} /></div>
              {:else}
              <span class="player-series">{series ? `${series.title} · Book ${bookNumber}` : hasText ? '' : (book?.title ?? '')}</span>
              {/if}
              {#if book}
                {@render chapterListButton()}
                <button class="player-more" aria-label="Book menu" bind:this={moreBtnEl} onclick={openBookMenu}>
                  <Icon name="more" size={22} />
                </button>
              {/if}
            </header>

            <div class="player-cover-wrap" style:--shape={coverShape.toFixed(4)} bind:this={coverEl}>
              {#if coverUrl}
                <CoverArt bookId={st.bookId} title={book?.title ?? ''} voice {ebook} class="player-cover" alt={`Cover of ${book?.title ?? 'the book'}`} />
              {:else}
                <div class="player-cover player-cover-placeholder">
                  <span>{book?.title ?? ''}</span>
                </div>
              {/if}
              {#if hasText}{#key st.bookId}<TextWheel bookId={st.bookId} text={written} isHeld={() => sideTaps.holding} onUse={() => (press = null)} />{/key}{/if}
            </div>

            <!-- With its text in sight the title and the author aren't shown. -->
            <h1 class={hasText ? 'visually-hidden' : 'player-title'}>{book?.title ?? ''}</h1>
            {#if !hasText && (author || (book && $syncSigns[book.id]))}
              <p class="player-author">{author}{#if book}<HardcoverMark bookId={book.id} class="player-mark" />{/if}</p>
            {/if}

            <div class="player-stack">
              <!-- Plan 1.3 Task 7/8: focus view (chapter + book percentage)
                   crossfade over the controls while they hide. -->
              <div class="focus-info" aria-hidden="true">
                <p class="fi-chapter">{$silenceText || pastSound || chapterLine}</p>
                <div class="fi-hair"><span style={`--p: ${chPct}%`}></span></div>
                <p class="fi-pct">{bookPct}% of book</p>
              </div>
              <div class="player-controls">
                <div class={['ctl-group', resting ? 'ctl-hidden' : ''].join(' ')}>
                  <BookProgress locked={!opened} onDragStart={() => (dragging = true)} onDragEnd={() => (dragging = false)} />
                  <div class="player-pill-row">
                    <button class="player-pill" aria-label="Chapters" onclick={(e) => openChapters(e.currentTarget)}>
                      <span class="pill-text">{$silenceText || pastSound || pillText}</span>
                      <Icon name="chevron-down" size={14} />
                    </button>
                  </div>
                  <ChapterProgress locked={!opened} onDragStart={() => (dragging = true)} onDragEnd={() => (dragging = false)} />
                  <Transport />
                </div>
                <ToolRow class={resting ? 'ctl-hidden' : ''} compact={!$isWide} screenLock={screenLock?.supported ?? false} />
              </div>
            </div>
          </section>
        </div>

        <!-- Plan 1.3 Task 8: the phone hint, first three opens only -->
        {#if !$isWide && showHint && !$eInk}
          <p class="player-hint">Tap to show controls<br />Double-tap a side to skip · Hold for 2×</p>
        {/if}

        <PlayerFlash {faster} />

        <!-- Not in the tool row, whose toast hides with the controls. -->
        <Toast class="player-notice" message={notice} onClear={() => (notice = '')} />
      </div>

      <!-- Plan 1.3 Task 5: audio wave visualizer -->
      {#if $platformHas.wave && !$eInk}<AudioWave animated={$animatedPlayer && opened} {playing} behind={!resting} color="var(--book-accent)" />{/if}
    {/if}
  </div>

  {#if maps && st?.bookId}
    {#key st.bookId}<MapsPanel extras={maps} playing={st.playing} onClose={() => mapsOpen.set(false)} />{/key}
  {/if}

  {#if st}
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
          onEdges={isEbook(book) ? undefined : () => playerSheet.set('edges')}
          onBackground={$eInk ? undefined : () => playerSheet.set('background')}
          onSize={$eInk ? undefined : () => playerSheet.set('size')}
          onClose={closeSheet}
        />
      {/if}
    </PlayerMenu>

    <PlayerMenu open={sheet === 'size'} anchor={moreBtnEl} title="Size without controls" clear onClose={closeSheet}>
      <RestSizePanel />
    </PlayerMenu>

    <PlayerMenu open={sheet === 'background'} anchor={moreBtnEl} title="Player background" clear onClose={closeSheet}>
      <BackgroundPanel hasPicture={backdrop.picture !== null} />
    </PlayerMenu>

    <PlayerMenu open={sheet === 'edges'} anchor={moreBtnEl} title="Opening and credits" onClose={closeSheet}>
      <EdgesPanel />
    </PlayerMenu>
  {/if}
</main>