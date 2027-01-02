<script lang="ts">
  // Plan 1.3 Task 7: the tool row under the transport — Sleep, Speed, Mark,
  // Skip silence, Volume, Screen on (plan 1.5 Task 4; only where the platform
  // can). Each opener records its anchor first (wide screens
  // anchor the popover to it); Mark adds a bookmark at the current position
  // and confirms with a toast. The nav keeps the "Player options" name the
  // smoke and layout tests scope by.
  import { bookmarksRev, controllerState, effectsNow, getAppContext, indexEntries, library, volumeRev } from '../../stores/app';
  import { readable } from 'svelte/store';
  import { clockText, drawnState } from '../../stores/drawnState';
  import { mapsOpen, playerSheet, sheetAnchor } from '../../stores/layout';
  import { keepScreenOn, textPlace } from '../../stores/playerPrefs';
  import Icon from '../../icons/Icon.svelte';
  import Toast from './Toast.svelte';

  let {
    class: cls = '',
    compact = false,
    screenLock = false,
  }: { class?: string; compact?: boolean; screenLock?: boolean } = $props();

  const ctx = getAppContext();
  const st = $derived($controllerState);
  /** The text of the audiobook in the player. */
  const spoken = ctx?.spoken?.now ?? readable(null);
  /** Plan 6.3: only where the words are at hand. */
  const hasWords = $derived(!!st?.bookId && (!!$indexEntries[st.bookId]?.ebook?.narrated || $spoken?.bookId === st.bookId));

  /** With another device. */
  const step = ctx?.together?.state ?? readable(null);

  /** Plan 6.4: pictures and PDFs in the folder of an audiobook. */
  const hasMaps = $derived(!!st?.bookId && !!$library.books[st.bookId]?.extras);

  const skipSilence = $derived($effectsNow.skipSilence);

  let toast = $state('');

  const sleepLabel = $derived(
    st?.sleepRemainingMs != null
      ? $clockText($drawnState?.sleepRemainingMs ?? st.sleepRemainingMs)
      : st?.sleep?.kind === 'endOfChapter'
        ? 'Ch. end'
        : 'Sleep',
  );
  const sleepOn = $derived(st?.sleepRemainingMs != null || st?.sleep?.kind === 'endOfChapter');

  // Fix F5: highlighted when the volume isn't 100% or a switch in it is on (spec).
  const canSetVolume = $derived(ctx?.controller.canSetVolume ?? false);
  const volume = $derived.by(() => {
    void $volumeRev;
    return ctx?.controller.volume ?? 1;
  });
  const volumeOn = $derived((canSetVolume && volume !== 1) || $effectsNow.volumeBoost || $effectsNow.calmLoud);
  const volumeLabel = $derived(canSetVolume && volume !== 1 ? `${Math.round(volume * 100)}%` : 'Volume');

  function open(kind: 'speed' | 'sleep' | 'volume' | 'said' | 'text' | 'step', el: HTMLElement): void {
    sheetAnchor.set(el);
    playerSheet.set(kind);
  }

  async function addBookmark(): Promise<void> {
    if (!ctx || !st?.bookId) return;
    await ctx.services.addBookmark(st.bookId, st.bookMs);
    // Lists already mounted elsewhere reload on this bump.
    bookmarksRev.update((n) => n + 1);
    toast = 'Bookmark added';
  }

  function toggleSilence(): void {
    if (!st?.bookId) return;
    const next = !skipSilence;
    ctx?.services.setEffects(st.bookId, { skipSilence: next });
    toast = next ? 'Skips silence in this book' : 'Plays silence in this book';
  }
</script>

<nav class={['tool-row', cls, compact ? 'compact' : ''].join(' ')} aria-label="Player options">
  {#if $step}
    <button class="tb on" aria-label="In step with another device" onclick={(e) => open('step', e.currentTarget)}>
      <Icon name="headphones" />
      <span class="tb-label">In step</span>
    </button>
  {/if}
  <button
    class={['tb', sleepOn ? 'on' : ''].join(' ')}
    aria-label="Sleep timer"
    onclick={(e) => open('sleep', e.currentTarget)}
  >
    <Icon name="clock" />
    <span class="tb-label">{sleepLabel}</span>
  </button>
  <button
    class={['tb', (st?.speed ?? 1) !== 1 ? 'on' : ''].join(' ')}
    aria-label="Speed"
    onclick={(e) => open('speed', e.currentTarget)}
  >
    <Icon name="gauge" />
    <span class="tb-label">{st?.speed ?? 1}×</span>
  </button>
  <button class="tb" aria-label="Add bookmark" onclick={() => void addBookmark()}>
    <Icon name="bookmark-plus" />
    <span class="tb-label">Mark</span>
  </button>
  <button
    class={['tb', skipSilence ? 'on' : ''].join(' ')}
    aria-label="Skip silence"
    onclick={toggleSilence}
  >
    <Icon name="scissors" />
    <span class="tb-label">{compact ? 'Silence' : 'Skip silence'}</span>
  </button>
  <button
    class={['tb', volumeOn ? 'on' : ''].join(' ')}
    aria-label="Volume"
    onclick={(e) => open('volume', e.currentTarget)}
  >
    <Icon name="volume" />
    <span class="tb-label">{volumeLabel}</span>
  </button>
  {#if hasWords}
    <button class="tb" aria-label="What did they just say?" onclick={(e) => open('said', e.currentTarget)}>
      <Icon name="said" />
      <span class="tb-label">Just said</span>
    </button>
  {/if}
  {#if hasWords}
    <button class={['tb', $textPlace !== 'off' ? 'on' : ''].join(' ')} aria-label="Text in the player" onclick={(e) => open('text', e.currentTarget)}>
      <Icon name="letters" />
      <span class="tb-label">Text</span>
    </button>
  {/if}
  {#if hasMaps}
    <button class={['tb', $mapsOpen ? 'on' : ''].join(' ')} aria-label="Maps and PDFs" aria-pressed={$mapsOpen} onclick={() => mapsOpen.update((on) => !on)}>
      <Icon name="map" />
      <span class="tb-label">Maps</span>
    </button>
  {/if}
  {#if screenLock}
    <button
      class={['tb', $keepScreenOn ? 'on' : ''].join(' ')}
      aria-label="Keep screen on"
      aria-pressed={$keepScreenOn}
      onclick={() => keepScreenOn.update((on) => !on)}
    >
      <Icon name="screen" />
      <span class="tb-label">{compact ? 'Screen' : 'Screen on'}</span>
    </button>
  {/if}
  <Toast message={toast} onClear={() => (toast = '')} />
</nav>