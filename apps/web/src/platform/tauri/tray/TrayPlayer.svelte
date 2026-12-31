<script lang="ts">
  // Plan 2.3: the small player that a click on Bard's icon beside the clock opens. Mockup: platforms.html, Windows 2.
  // In one size (`tray.rs`). A narrated ebook shows its text here; without text the cover fills it, with the controls
  // over it; pinned and left alone, only the cover shows.
  // It goes when anything else is clicked, unless it is pinned: then the line at its left moves it.
  import { onMount, tick } from 'svelte';
  import PlayerBackdrop from '../../../ui/components/player/PlayerBackdrop.svelte';
  import Icon from '../../../ui/icons/Icon.svelte';
  import { formatClock } from '../../../ui/libraryView';
  import type { SleepTimer } from '../../../core/player/rules';
  import type { TrayAsk, TrayNow, TrayText } from '../../types';
  import type { Shell } from '../bridge';
  import { callBard } from './line';

  let { shell }: { shell: Pick<Shell, 'actOnWindow' | 'showBard' | 'pinned' | 'setPinned'> } = $props();

  const TIMERS: Array<{ label: string; timer: SleepTimer }> = [
    ...[15, 30, 45, 60].map((minutes) => ({ label: `${minutes} min`, timer: { kind: 'minutes' as const, minutes } })),
    { label: 'End of chapter', timer: { kind: 'endOfChapter' } },
    { label: 'Off', timer: null },
  ];

  const TEXTS: Array<{ label: string; note: string; show: TrayText }> = [
    { label: 'Three lines', note: 'The current sentence between its neighbours', show: 'three' },
    { label: 'Current sentence', note: 'Only what is being read', show: 'one' },
    { label: 'Audiobook only', note: 'No text, as when you listen', show: 'none' },
  ];

  let now = $state<TrayNow | null>(null);
  /** What is chosen in place of the player. */
  let picks = $state<'sleep' | 'text' | null>(null);
  /** While the thumb is held: where in the chapter that played when it was taken. */
  let dragged = $state<{ bookId: string; startMs: number; at: number } | null>(null);
  let pinned = $state(false);
  let main = $state<HTMLElement | null>(null);
  let box = $state<HTMLElement | null>(null);
  let said = $state<HTMLElement | null>(null);
  /** Where the text stood last: of another sentence, the old place means nothing. */
  let lineAt = -1;
  let ask: (a: TrayAsk) => void = () => {};

  onMount(() => {
    void shell.pinned().then((on) => (pinned = on), () => {});
    const line = callBard((n) => (now = n));
    ask = line.ask;
    const onSeen = (): void => void (document.visibilityState === 'hidden' && ((picks = null), (dragged = null)));
    document.addEventListener('visibilitychange', onSeen);
    return () => {
      line.stop();
      document.removeEventListener('visibilitychange', onSeen);
    };
  });

  const length = $derived(now ? Math.max(1, now.endMs - now.startMs) : 1);
  const at = $derived(dragged?.at ?? (now ? Math.min(length, Math.max(0, now.bookMs - now.startMs)) : 0));
  const sleepText = $derived(now?.sleepRemainingMs != null ? formatClock(now.sleepRemainingMs) : now?.sleep ? 'Chapter' : '');
  const withText = $derived(!!now?.text && now.text !== 'none');
  /** The cover fills the player. */
  const art = $derived(!!now && !picks && !withText);
  const same = (a: SleepTimer, b: SleepTimer): boolean => JSON.stringify(a) === JSON.stringify(b);

  $effect(() => {
    if (now?.locked) dragged = null;
  });

  // A pinned player is still there when the book goes, or another comes.
  $effect(() => {
    if (!now || (picks === 'text' && !now.text)) picks = null;
  });

  /** A sentence longer than its room goes along with the voice. */
  $effect(() => {
    const lines = now?.lines;
    if (!lines || !box || !said) return;
    box.style.scrollBehavior = lines.index === lineAt ? 'smooth' : 'auto';
    box.scrollTop = said.offsetHeight * lines.part - box.clientHeight / 2;
    lineAt = lines.index;
  });

  function drag(value: number): void {
    if (now) dragged = { bookId: dragged?.bookId ?? now.bookId, startMs: dragged?.startMs ?? now.startMs, at: value };
  }

  /** The thumb is let go. Without a `change` when it is back where it was; else that comes first. */
  function letGo(): void {
    setTimeout(() => (dragged = null));
  }

  function drop(): void {
    if (dragged) ask({ do: 'seek', bookId: dragged.bookId, bookMs: dragged.startMs + dragged.at });
    dragged = null;
  }

  /** The button with the focus goes with what it was in: the focus stays with the choice. */
  async function show(next: typeof picks): Promise<void> {
    const button = `.${next ? 'chosen' : picks}`;
    picks = next;
    await tick();
    main?.querySelector<HTMLElement>(button)?.focus();
  }

  async function pin(on: boolean): Promise<void> {
    await shell.setPinned(on).then(() => (pinned = on), () => {});
  }

  function pick(a: TrayAsk): void {
    ask(a);
    void show(null);
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (picks) void show(null);
    else void shell.actOnWindow('close');
  }
</script>

<svelte:window onkeydown={onKey} />

{#snippet names(first: string, second: string)}
  <div class="names">
    <p class="first">{first}</p>
    {#if second}<p class="second">{second}</p>{/if}
  </div>
{/snippet}

<main bind:this={main} class={{ art, pinned }}>
  {#if pinned}
    <div class="grip" role="presentation" title="Drag to move" onpointerdown={(e) => e.button === 0 && void shell.actOnWindow('drag')}></div>
  {/if}
  {#if !picks}
    <div class="corner">
      {#if now?.text}
        <button class="text" aria-label="Text in this player" title="Text in this player" onclick={() => void show('text')}><Icon name="letters" size={18} /></button>
      {/if}
      <button class={{ pinned }} aria-label="Pin" aria-pressed={pinned} title={pinned ? 'Unpin' : 'Pin: stays on top'} onclick={() => void pin(!pinned)}><Icon name="pin" size={18} /></button>
      {#if pinned}
        <button aria-label="Close" title="Close" onclick={() => void shell.actOnWindow('close')}><Icon name="close" size={18} /></button>
      {/if}
    </div>
  {/if}
  {#if !now}
    <p class="none">No book is open.</p>
  {:else if picks === 'sleep'}
    <h1>Sleep timer</h1>
    <div class="timers">
      {#each TIMERS as { label, timer } (label)}
        <button class={{ chosen: same(timer, now.sleep) }} aria-pressed={same(timer, now.sleep)} disabled={now.locked} onclick={() => pick({ do: 'sleep', timer })}>{label}</button>
      {/each}
    </div>
  {:else if picks === 'text'}
    <h1>In this player</h1>
    <div class="texts">
      {#each TEXTS as { label, note, show: text } (text)}
        <button class={{ chosen: text === now.text }} aria-pressed={text === now.text} onclick={() => pick({ do: 'text', show: text })}><span>{label}</span><small>{note}</small></button>
      {/each}
    </div>
  {:else}
    {#if withText}
      <div class={['book', { pinned }]}>
        {#if now.cover}<img src={now.cover} alt="" />{:else}<span class="no-cover"></span>{/if}
        {@render names(now.chapter || now.title, now.chapter && now.title)}
      </div>
      <div class={['lines', now.text]}>
        {#if now.text === 'three'}<p class="before"><span>{now.lines?.before}</span></p>{/if}
        <div class="now" bind:this={box}><p bind:this={said}>{now.lines?.now}</p></div>
        {#if now.text === 'three'}<p class="after"><span>{now.lines?.after}</span></p>{/if}
      </div>
    {:else}
      <PlayerBackdrop coverUrl={now.cover ?? undefined} seed={now.bookId} animated={now.animated} background={now.background} />
      {#if now.cover}<img class="cover" src={now.cover} alt="" />{/if}
      <div class="shade"></div>
      <div class="rest" style:--f={at / length}></div>
      <div class="listen">{@render names(now.title, now.chapter)}</div>
    {/if}
    <div class="line">
      <span class="time">{formatClock(at)}</span>
      <input
        type="range"
        aria-label="Place in the chapter"
        aria-valuetext={formatClock(at)}
        min="0"
        max={length}
        step="1000"
        value={at}
        disabled={now.locked}
        style:--f={at / length}
        oninput={(e) => drag(Number(e.currentTarget.value))}
        onchange={drop}
        onpointerup={letGo}
        onpointercancel={letGo}
        onblur={letGo}
      />
      <span class="time left">−{formatClock(length - at)}</span>
    </div>
    <div class="keys">
      <span class="side"></span>
      <button aria-label={`Skip back ${now.skipBackMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'back' })}><Icon name="back" size={26} seconds={Math.round(now.skipBackMs / 1000)} /></button>
      <button class="play" aria-label={now.playing ? 'Pause' : 'Play'} disabled={now.locked} onclick={() => ask({ do: 'toggle' })}><Icon name={now.playing ? 'pause' : 'play'} size={22} /></button>
      <button aria-label={`Skip forward ${now.skipForwardMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'forward' })}><Icon name="forward" size={26} seconds={Math.round(now.skipForwardMs / 1000)} /></button>
      <button class="side sleep" aria-label={sleepText ? `Sleep timer, ${sleepText}` : 'Sleep timer'} disabled={now.locked} onclick={() => void show('sleep')}><Icon name="moon" size={18} />{sleepText}</button>
    </div>
  {/if}
  <button class="open" onclick={() => void shell.showBard()}>Open Bard</button>
</main>

<style>
  :global(html, body) {
    overflow: hidden;
    scrollbar-gutter: auto;
    background: #17171b;
  }

  main {
    position: relative;
    isolation: isolate; /* the backdrop lies behind it, not behind the page */
    display: flex;
    flex-direction: column;
    height: 100vh;
    padding: 14px 14px 10px;
    color: var(--text);
    font-size: 13px;
    user-select: none;
  }

  p,
  h1 {
    margin: 0;
  }

  h1 {
    font-size: 14px;
  }

  .none {
    margin: auto;
    color: var(--text-dim);
  }

  .book {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  img,
  .no-cover {
    flex: none;
    width: 52px;
    height: 52px;
    border-radius: 6px;
    object-fit: contain;
    background: var(--glass);
  }

  .names {
    min-width: 0;
  }

  .names p {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .first {
    font-size: 14px;
    font-weight: 600;
  }

  .corner {
    position: absolute;
    top: 8px;
    right: 8px;
    display: flex;
  }

  .corner button {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    color: var(--text-dim);
  }

  .corner .pinned {
    color: var(--accent);
  }

  .book {
    padding-right: 58px;
  }

  .book.pinned {
    padding-right: 88px;
  }

  /* All of the left edge can be grabbed; the line shows where. */
  .grip {
    position: absolute;
    inset: 0 auto 0 0;
    width: 14px;
    cursor: grab;
    touch-action: none;
  }

  .grip::after {
    content: '';
    position: absolute;
    top: 50%;
    left: 5px;
    width: 4px;
    height: 56px;
    border-radius: 2px;
    background: var(--accent);
    opacity: 0.7;
    transform: translateY(-50%);
    transition: height 0.15s, opacity 0.15s;
  }

  .grip:hover::after {
    height: 80px;
    opacity: 1;
  }

  /* The cover fills the player, whole; the controls lie over its lower part. */
  .cover,
  .shade {
    position: absolute;
    z-index: -1; /* under the buttons, over the backdrop */
    inset: 0;
    width: 100%;
    height: 100%;
    border-radius: 0;
    background: none;
  }

  .shade {
    background: linear-gradient(to top, rgba(8, 8, 11, 0.92) 22%, rgba(8, 8, 11, 0.7) 38%, transparent 60%);
  }

  .listen {
    position: relative;
    margin-top: auto;
    text-align: center;
    text-shadow: 0 1px 6px rgba(0, 0, 0, 0.6);
  }

  .listen .first {
    font-family: var(--serif);
    font-size: 20px;
    font-weight: 400;
    line-height: 25px;
  }

  .art :is(.line, .keys) {
    position: relative;
  }

  .art .second,
  .art .time {
    color: rgba(255, 255, 255, 0.78);
  }

  .art .line {
    grid-template: 'at bar left' / auto 1fr auto;
    align-items: center;
    column-gap: 10px;
    margin-top: 6px;
  }

  .art .keys {
    margin: 2px 0 0;
  }

  .art .side {
    color: rgba(255, 255, 255, 0.78);
  }

  /* On a cover of any colour. */
  .art .corner {
    gap: 6px;
  }

  .art .corner button,
  .art .open {
    background: rgba(8, 8, 11, 0.62);
    color: #fff;
  }

  .art .corner button:hover,
  .art .open:hover {
    background: rgba(8, 8, 11, 0.85);
  }

  .art .corner .pinned {
    color: var(--accent);
  }

  .art .open {
    position: absolute;
    top: 8px;
    left: 14px;
    height: 30px;
    margin: 0;
    padding: 0 12px;
    border-radius: 15px;
    font-size: 12px;
  }

  /* The place in the chapter, while the controls are away. */
  .rest {
    position: absolute;
    inset: auto 0 0;
    height: 3px;
    background: linear-gradient(to right, var(--accent) calc(var(--f) * 100%), rgba(8, 8, 11, 0.5) 0);
    opacity: 0;
  }

  .art :is(.shade, .rest, .listen, .line, .keys, .corner, .open, .grip) {
    transition: opacity 0.2s;
  }

  /* Pinned and left alone. A finger can't point at it first, so for one the controls stay. */
  @media (hover: hover) {
    .art.pinned:not(:hover, :has(:focus-visible)) :is(.shade, .listen, .line, .keys, .corner, .open, .grip) {
      opacity: 0;
    }

    .art.pinned:not(:hover, :has(:focus-visible)) .rest {
      opacity: 1;
    }
  }

  /* As a teleprompter: what is read stays in the middle. */
  .lines {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 6px;
    height: 132px;
    padding: 0 6px;
    margin-top: 8px;
    font-size: 15px;
    line-height: 21px;
    text-align: center;
  }

  .now {
    max-height: 84px;
    overflow: hidden;
    color: #fff;
  }

  .one .now {
    max-height: 100%;
    font-size: 17px;
    line-height: 23px;
  }

  /* One line each: the end of the sentence before, and the start of the next. */
  .before,
  .after {
    flex: none;
    display: flex;
    height: 21px;
    overflow: hidden;
    color: var(--text-dim);
    font-size: 13px;
    white-space: nowrap;
  }

  .before {
    justify-content: flex-end;
    mask-image: linear-gradient(to right, transparent, #000 28px);
  }

  .after {
    mask-image: linear-gradient(to left, transparent, #000 28px);
  }

  .before span,
  .after span {
    margin: 0 auto;
  }

  .second,
  .time {
    color: var(--text-dim);
  }

  input {
    appearance: none;
    width: 100%;
    height: 16px;
    margin: 0;
    grid-area: bar;
    background: linear-gradient(to right, var(--accent) calc(var(--f) * 100%), rgba(255, 255, 255, 0.18) 0) center / 100% 4px no-repeat;
  }

  input::-webkit-slider-thumb {
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #fff;
  }

  .line {
    display: grid;
    grid-template: 'bar bar' 'at left' / 1fr auto;
    margin-top: 10px;
  }

  .time {
    grid-area: at;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .left {
    grid-area: left;
  }

  button {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    background: none;
  }

  button:hover:not(:disabled) {
    background: var(--glass-strong);
  }

  .keys {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    margin: 4px 0 8px;
  }

  .keys button {
    width: 40px;
    height: 40px;
    border-radius: 50%;
  }

  .keys .side {
    width: 62px;
    border-radius: 10px;
    gap: 5px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: var(--text-dim);
  }

  .keys .play {
    background: var(--accent);
    color: var(--accent-on);
  }

  .keys .play:hover:not(:disabled) {
    background: var(--accent);
    filter: brightness(1.1);
  }

  .timers {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin: auto 0;
  }

  .timers button {
    height: 40px;
    background: var(--glass);
  }

  .texts {
    display: grid;
    gap: 8px;
    margin: auto 0;
  }

  .texts button {
    flex-direction: column;
    align-items: flex-start;
    height: 56px;
    padding: 0 14px;
    border-radius: 12px;
    background: var(--glass);
  }

  .texts small {
    font-size: 12px;
    opacity: 0.75;
  }

  :is(.timers, .texts) .chosen,
  :is(.timers, .texts) .chosen:hover:not(:disabled) {
    background: var(--accent);
    color: var(--accent-on);
  }

  .open {
    margin-top: auto;
    height: 32px;
    border-radius: 8px;
    background: var(--glass);
  }
</style>
