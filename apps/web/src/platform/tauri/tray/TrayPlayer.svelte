<script lang="ts">
  // Plan 2.3: the small player that a click on Bard's icon beside the clock opens. Mockup: platforms.html, Windows 2.
  // Plain, in one size (`tray.rs`). It goes when anything else is clicked.
  import { onMount, tick } from 'svelte';
  import Icon from '../../../ui/icons/Icon.svelte';
  import { formatClock } from '../../../ui/libraryView';
  import type { SleepTimer } from '../../../core/player/rules';
  import type { TrayAsk, TrayNow } from '../../types';
  import type { Shell } from '../bridge';
  import { callBard } from './line';

  let { shell }: { shell: Pick<Shell, 'actOnWindow' | 'showBard'> } = $props();

  const TIMERS: Array<{ label: string; timer: SleepTimer }> = [
    ...[15, 30, 45, 60].map((minutes) => ({ label: `${minutes} min`, timer: { kind: 'minutes' as const, minutes } })),
    { label: 'End of chapter', timer: { kind: 'endOfChapter' } },
    { label: 'Off', timer: null },
  ];

  let now = $state<TrayNow | null>(null);
  let picksSleep = $state(false);
  /** While the thumb is held: where in the chapter that played when it was taken. */
  let dragged = $state<{ bookId: string; startMs: number; at: number } | null>(null);
  let main = $state<HTMLElement | null>(null);
  let box = $state<HTMLElement | null>(null);
  let said = $state<HTMLElement | null>(null);
  let lineAt = -1;
  let ask: (a: TrayAsk) => void = () => {};

  onMount(() => {
    const line = callBard((n) => (now = n));
    ask = line.ask;
    const onSeen = (): void => void (document.visibilityState === 'hidden' && ((picksSleep = false), (dragged = null)));
    document.addEventListener('visibilitychange', onSeen);
    return () => {
      line.stop();
      document.removeEventListener('visibilitychange', onSeen);
    };
  });

  const length = $derived(now ? Math.max(1, now.endMs - now.startMs) : 1);
  const at = $derived(dragged?.at ?? (now ? Math.min(length, Math.max(0, now.bookMs - now.startMs)) : 0));
  const sleepText = $derived(now?.sleepRemainingMs != null ? formatClock(now.sleepRemainingMs) : now?.sleep ? 'Chapter' : '');
  const same = (a: SleepTimer, b: SleepTimer): boolean => JSON.stringify(a) === JSON.stringify(b);

  $effect(() => {
    if (now?.locked) dragged = null;
  });

  /** The line that is read stays in the middle; within a long sentence the text goes along. */
  $effect(() => {
    const lines = now?.lines;
    if (!lines || !box || !said) return;
    const { offsetTop, offsetHeight } = said;
    const at = offsetHeight > box.clientHeight / 2 ? offsetTop + offsetHeight * lines.part : offsetTop + offsetHeight / 2;
    // Another line comes with other text around it: from there the old place means nothing.
    box.style.scrollBehavior = lines.index === lineAt ? 'smooth' : 'auto';
    box.scrollTop = at - box.clientHeight / 2;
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

  /** The button with the focus goes with what it was in: the focus stays with the timer. */
  async function show(timers: boolean): Promise<void> {
    picksSleep = timers;
    await tick();
    main?.querySelector<HTMLElement>(timers ? '.chosen' : '.sleep')?.focus();
  }

  function pick(timer: SleepTimer): void {
    ask({ do: 'sleep', timer });
    void show(false);
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (picksSleep) void show(false);
    else void shell.actOnWindow('close');
  }
</script>

<svelte:window onkeydown={onKey} />

<main bind:this={main}>
  {#if !now}
    <p class="none">No book is open.</p>
  {:else if picksSleep}
    <h1>Sleep timer</h1>
    <div class="timers">
      {#each TIMERS as { label, timer } (label)}
        <button class={{ chosen: same(timer, now.sleep) }} aria-pressed={same(timer, now.sleep)} disabled={now.locked} onclick={() => pick(timer)}>{label}</button>
      {/each}
    </div>
  {:else}
    <div class="book">
      {#if now.cover}<img src={now.cover} alt="" />{:else}<span class="no-cover"></span>{/if}
      <div class="names">
        <p class="chapter">{now.chapter || now.title}</p>
        {#if now.chapter}<p class="title">{now.title}</p>{/if}
      </div>
    </div>
    {#if now.lines}
      <div class="lines" bind:this={box}>
        <p>
          <span>{now.lines.before}</span>{' '}<mark bind:this={said}>{now.lines.now}</mark>{' '}<span>{now.lines.after}</span>
        </p>
      </div>
    {/if}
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
    <div class="times"><span>{formatClock(at)}</span><span>−{formatClock(length - at)}</span></div>
    <div class="keys">
      <span class="side"></span>
      <button aria-label={`Skip back ${now.skipBackMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'back' })}><Icon name="back" size={26} seconds={Math.round(now.skipBackMs / 1000)} /></button>
      <button class="play" aria-label={now.playing ? 'Pause' : 'Play'} disabled={now.locked} onclick={() => ask({ do: 'toggle' })}><Icon name={now.playing ? 'pause' : 'play'} size={22} /></button>
      <button aria-label={`Skip forward ${now.skipForwardMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'forward' })}><Icon name="forward" size={26} seconds={Math.round(now.skipForwardMs / 1000)} /></button>
      <button class="side sleep" aria-label={sleepText ? `Sleep timer, ${sleepText}` : 'Sleep timer'} disabled={now.locked} onclick={() => void show(true)}><Icon name="moon" size={18} />{sleepText}</button>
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

  .chapter {
    font-size: 14px;
    font-weight: 600;
  }

  .lines {
    position: relative;
    height: 100px;
    margin-top: 10px;
    overflow: hidden;
    color: var(--text-dim);
    font-size: 14px;
    line-height: 20px;
  }

  mark {
    position: relative;
    background: none;
    color: var(--text);
  }

  .title,
  .times {
    color: var(--text-dim);
  }

  input {
    appearance: none;
    width: 100%;
    height: 16px;
    margin: 10px 0 0;
    background: linear-gradient(to right, var(--accent) calc(var(--f) * 100%), rgba(255, 255, 255, 0.18) 0) center / 100% 4px no-repeat;
  }

  input::-webkit-slider-thumb {
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #fff;
  }

  .times {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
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

  .timers .chosen,
  .timers .chosen:hover:not(:disabled) {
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
