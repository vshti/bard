<script lang="ts">
  // Speed, sleep, chapters, volume and bookmark sheets (plan Task 16), shared
  // by the full player and the desktop player bar (plan 1.1 Task 8) through
  // `playerSheet`. Plan 1.2 Task 9 (M4): each sheet shows the current value.
  // Plan 1.3 Task 7: every sheet now renders through PlayerMenu — a popover
  // anchored to its opener on wide screens, a sheet otherwise.
  import { tick } from 'svelte';
  import PlayerMenu from './PlayerMenu.svelte';
  import VolumePanel from './player/VolumePanel.svelte';
  import BookmarkList from './player/BookmarkList.svelte';
  import ChapterList from './player/ChapterList.svelte';
  import HistoryList from './player/HistoryList.svelte';
  import JustSaid from './player/JustSaid.svelte';
  import { bookSounds, getAppContext } from '../stores/app';
  import { clockText, drawnState } from '../stores/drawnState';
  import { isWide, playerSheet, sheetAnchor } from '../stores/layout';
  import Icon from '../icons/Icon.svelte';

  /** Plan 1.4 Task 4: the desktop player shows chapters in its drawer instead. */
  let { chapterSheet = true }: { chapterSheet?: boolean } = $props();
  const chaptersOpen = $derived(chapterSheet && $playerSheet === 'chapters');

  const SPEED_PRESETS = [1, 1.25, 1.5, 2];
  const SLEEP_MINUTES = [15, 30, 45, 60];

  const ctx = getAppContext();
  const st = $derived($drawnState);
  const anchor = $derived($sheetAnchor);
  /** A narrated ebook's speed while its page is open, once it was set there. */
  const along = $derived($bookSounds[st?.bookId ?? '']?.along);
  let chapterList = $state<HTMLElement | null>(null);

  // Plan 1.3 Task 8: on phones the chapters sheet also hosts bookmarks and
  // the history — the phone top bar has no other opener for them. The desktop bar's sheet
  // lists chapters only (the player's drawer has the rest).
  let sheetTab = $state<'chapters' | 'bookmarks' | 'history'>('chapters');
  $effect(() => {
    if ($playerSheet !== 'chapters') sheetTab = 'chapters';
  });

  function closeSheet(): void {
    playerSheet.set('');
    sheetAnchor.set(null);
  }

  function setSpeed(rate: number): void {
    const r = Math.round(Math.min(3, Math.max(0.5, rate)) * 100) / 100;
    ctx?.services.setSpeed(r);
  }

  function setSleep(timer: { kind: 'minutes'; minutes: number } | { kind: 'endOfChapter' } | null): void {
    ctx?.controller.setSleepTimer(timer);
    closeSheet();
  }

  const sleepKey = $derived(
    st?.sleep?.kind === 'minutes' ? `m${st.sleep.minutes}` : st?.sleep?.kind === 'endOfChapter' ? 'eoc' : 'off',
  );

  // The chapter list opens scrolled to the current chapter.
  $effect(() => {
    if (!chaptersOpen) return;
    void tick().then(() => {
      chapterList?.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView?.({ block: 'center' });
    });
  });
</script>

{#if st}
  <PlayerMenu open={$playerSheet === 'speed'} anchor={anchor} title="Speed" onClose={closeSheet}>
    <div class="sheet-speed">
      <button class="speed-step" aria-label="Slower" onclick={() => setSpeed(st.speed - 0.1)}>−</button>
      <span class="speed-now">{st.speed}×</span>
      <input
        type="range"
        aria-label="Playback speed"
        min="0.5"
        max="3"
        step="0.1"
        value={st.speed}
        oninput={(e) => setSpeed(Number(e.currentTarget.value))}
      />
      <button class="speed-step" aria-label="Faster" onclick={() => setSpeed(st.speed + 0.1)}>+</button>
    </div>
    <div class="sheet-actions">
      {#each SPEED_PRESETS as p (p)}
        <button class={st.speed === p ? 'active' : ''} aria-pressed={st.speed === p} onclick={() => setSpeed(p)}>{p}×</button>
      {/each}
    </div>
    <p class="sheet-note">{along === undefined ? 'Saved for this book only' : `Saved for this book only. Reading along has its own speed: ${along}×`}</p>
  </PlayerMenu>

  <PlayerMenu open={$playerSheet === 'sleep'} anchor={anchor} title="Sleep timer" onClose={closeSheet}>
    {#if st.sleepRemainingMs !== null}
      <p class="sleep-now">{$clockText(st.sleepRemainingMs)} remaining</p>
    {:else if st.sleep?.kind === 'endOfChapter'}
      <p class="sleep-now">Stops at the end of this chapter</p>
    {/if}
    <div class="sheet-actions">
      {#each SLEEP_MINUTES as m (m)}
        <button class={sleepKey === `m${m}` ? 'active' : ''} aria-pressed={sleepKey === `m${m}`} onclick={() => setSleep({ kind: 'minutes', minutes: m })}>
          {#if sleepKey === `m${m}`}<Icon name="check" size={14} /> {/if}{m} min
        </button>
      {/each}
      <button class={sleepKey === 'eoc' ? 'active' : ''} aria-pressed={sleepKey === 'eoc'} onclick={() => setSleep({ kind: 'endOfChapter' })}>
        {#if sleepKey === 'eoc'}<Icon name="check" size={14} /> {/if}End of chapter
      </button>
      <button class={sleepKey === 'off' ? 'active' : ''} aria-pressed={sleepKey === 'off'} onclick={() => setSleep(null)}>
        {#if sleepKey === 'off'}<Icon name="check" size={14} /> {/if}Off
      </button>
    </div>
  </PlayerMenu>

  <PlayerMenu open={chaptersOpen} anchor={anchor} title="Chapters" onClose={closeSheet}>
    {#if !$isWide}
      <div class="sheet-tabs" role="tablist" aria-label="Chapters, bookmarks and history">
        <button role="tab" aria-selected={sheetTab === 'chapters'} onclick={() => (sheetTab = 'chapters')}>
          Chapters
        </button>
        <button role="tab" aria-selected={sheetTab === 'bookmarks'} onclick={() => (sheetTab = 'bookmarks')}>
          Bookmarks
        </button>
        <button role="tab" aria-selected={sheetTab === 'history'} onclick={() => (sheetTab = 'history')}>
          History
        </button>
      </div>
    {/if}
    {#if sheetTab === 'chapters'}
      <div bind:this={chapterList}><ChapterList /></div>
    {:else if sheetTab === 'history'}
      <HistoryList />
    {:else}
      <BookmarkList />
    {/if}
  </PlayerMenu>

  <PlayerMenu open={$playerSheet === 'volume'} anchor={anchor} title="Volume" onClose={closeSheet}>
    <VolumePanel />
  </PlayerMenu>

  <PlayerMenu open={$playerSheet === 'said'} anchor={anchor} title="Just said" onClose={closeSheet}>
    <JustSaid />
  </PlayerMenu>

  <PlayerMenu open={$playerSheet === 'bookmarks'} anchor={anchor} title="Bookmarks" onClose={closeSheet}>
    <BookmarkList />
  </PlayerMenu>
{/if}