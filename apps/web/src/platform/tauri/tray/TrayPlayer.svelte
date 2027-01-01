<script lang="ts">
  // Plan 2.3: the small player that a click on Bard's icon beside the clock opens. Mockup: platforms.html, Windows 2.
  // A low card over its dimmed cover, as the owner's picture of YouTube Music Desktop shows (2026-12-30): what is
  // open stands above, the controls always below. It grows for text and for a choice (`sizePlayer`). It goes when
  // anything else is clicked, unless it is pinned. The line at its left moves it.
  import { onMount, tick, untrack } from 'svelte';
  import Icon from '../../../ui/icons/Icon.svelte';
  import { formatClock } from '../../../ui/libraryView';
  import { placeholderTint, tintFromColors, tintOfBlob, type Tint } from '../../../ui/theme/coverTint';
  import type { SleepTimer } from '../../../core/player/rules';
  import type { TrayAsk, TrayNow, TraySaid, TrayText } from '../../types';
  import type { Shell } from '../bridge';
  import { callBard } from './line';

  let { shell }: { shell: Pick<Shell, 'actOnWindow' | 'showBard' | 'pinned' | 'setPinned' | 'sizePlayer' | 'playerSize' | 'setPlayerSize'> } = $props();

  const TIMERS: Array<{ label: string; timer: SleepTimer }> = [
    ...[15, 30, 45, 60].map((minutes) => ({ label: `${minutes} min`, timer: { kind: 'minutes' as const, minutes } })),
    { label: 'End of chapter', timer: { kind: 'endOfChapter' } },
    { label: 'Off', timer: null },
  ];

  const TEXTS: Array<{ label: string; note: string; show: TrayText }> = [
    { label: 'Three lines', note: 'The current one in the middle', show: 'three' },
    { label: 'Current sentence', note: 'Only what is being read', show: 'one' },
    { label: 'Audiobook only', note: 'No text', show: 'none' },
  ];

  let now = $state<TrayNow | null>(null);
  /** What is open above the controls, in place of the book. */
  let picks = $state<'sleep' | 'text' | 'said' | null>(null);
  /** While the thumb is held: where in the chapter that played when it was taken. */
  let dragged = $state<{ bookId: string; startMs: number; at: number } | null>(null);
  let pinned = $state(false);
  /** In percent. The player takes it on once the thumb is let go: growing under it, it would run away from the pointer. */
  let size = $state(100);
  let main = $state<HTMLElement | null>(null);
  let box = $state<HTMLElement | null>(null);
  let line = $state<HTMLElement | null>(null);
  let list = $state<HTMLElement | null>(null);
  /** Where the text stood last: of another sentence, the old place means nothing. */
  let lineAt = -1;
  let ask: (a: TrayAsk) => void = () => {};

  onMount(() => {
    void shell.pinned().then((on) => (pinned = on), () => {});
    void shell.playerSize().then((percent) => (size = percent), () => {});
    const bard = callBard((n) => (now = n));
    ask = bard.ask;
    const onSeen = (): void => void (document.visibilityState === 'hidden' && ((picks = null), (dragged = null)));
    document.addEventListener('visibilitychange', onSeen);
    return () => {
      bard.stop();
      document.removeEventListener('visibilitychange', onSeen);
    };
  });

  const length = $derived(now ? Math.max(1, now.endMs - now.startMs) : 1);
  const at = $derived(dragged?.at ?? (now ? Math.min(length, Math.max(0, now.bookMs - now.startMs)) : 0));
  const sleepText = $derived(now?.sleepRemainingMs != null ? formatClock(now.sleepRemainingMs) : now?.sleep ? 'Chapter' : '');
  const withText = $derived(!!now?.text && now.text !== 'none');
  /** Nothing distracts from the lines, unless the listener wants it so (owner, 2026-12-31). */
  const plain = $derived(withText && !now?.coverBehindText);
  const cover = $derived(now?.cover ?? null);
  const bookId = $derived(now?.bookId ?? '');
  let tint = $state.raw<Tint | null>(null);
  const same = (a: SleepTimer, b: SleepTimer): boolean => JSON.stringify(a) === JSON.stringify(b);

  $effect(() => {
    if (now?.locked) dragged = null;
  });

  // A pinned player is still there when the book goes, or another comes.
  let hadText = false;
  $effect(() => {
    if (!now || (!now.text && (picks === 'said' || (picks === 'text' && hadText)))) picks = null;
    hadText = !!now?.text;
  });

  // Before the first word from Bard it stays as it was left.
  // The size alone has room in the low one.
  const tall = $derived(now ? withText || (!!picks && (picks !== 'text' || !!now.text)) : null);
  $effect(() => {
    if (tall !== null) void shell.sizePlayer(tall).catch(() => {});
  });

  // Asked again should Bard's page have started anew.
  const showsSaid = $derived(picks === 'said');
  const lacksSaid = $derived(showsSaid && !now?.said);
  $effect(() => {
    if (lacksSaid) ask({ do: 'said', open: true });
  });
  $effect(() => {
    if (showsSaid) return () => ask({ do: 'said', open: false });
  });

  /** Those it began with stay while it is open: nothing moves under the finger. After a jump it begins anew. */
  let said = $state.raw<{ bookId: string; all: TraySaid['sentences'] }>({ bookId: '', all: [] });
  $effect(() => {
    const [id, open, all] = [bookId, showsSaid, now?.said?.sentences ?? []];
    untrack(() => {
      const old = open && said.bookId === id ? said.all : [];
      if (!all.length) said = { bookId: id, all: old };
      else {
        const goesOn = old.length > 0 && all[0]!.index >= old[0]!.index && all[0]!.index <= old.at(-1)!.index + 1;
        said = { bookId: id, all: goesOn ? [...old.filter((s) => s.index < all[0]!.index), ...all] : all };
      }
    });
  });

  /** The newest is at the end. Who looks further back is left there. */
  const newest = $derived(said.all.at(-1)?.index);
  let atEnd = true;
  $effect(() => {
    if (!list) atEnd = true;
    else if (newest !== undefined && atEnd) list.scrollTop = list.scrollHeight;
  });

  /** The card is in the cover's colours. */
  $effect(() => {
    const [url, id] = [cover, bookId];
    tint = tintFromColors(placeholderTint(id));
    if (!url) return;
    let old = false;
    void fetch(url)
      .then((res) => res.blob())
      .then((blob) => tintOfBlob(blob, id))
      .then((t) => t && !old && (tint = t), () => {});
    return () => (old = true);
  });

  /** A sentence longer than its room goes along with the voice. */
  $effect(() => {
    const lines = now?.lines;
    if (!lines || !box || !line) return;
    box.style.scrollBehavior = lines.index === lineAt ? 'smooth' : 'auto';
    box.scrollTop = line.offsetHeight * lines.part - box.clientHeight / 2;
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
    const button = next ? '.pane .chosen' : `.${picks}`;
    const other = next ? '.pane input' : '';
    picks = next;
    await tick();
    (main?.querySelector<HTMLElement>(button) ?? (other ? main?.querySelector<HTMLElement>(other) : null))?.focus();
  }

  async function pin(on: boolean): Promise<void> {
    await shell.setPinned(on).then(() => (pinned = on), () => {});
  }

  function pick(a: TrayAsk): void {
    ask(a);
    // At once, or it would be low for a moment until Bard answers.
    if (a.do === 'text' && now) now = { ...now, text: a.show };
    void show(null);
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (picks) void show(null);
    else void shell.actOnWindow('close');
  }
</script>

<svelte:window onkeydown={onKey} />

{#snippet opens(what: 'said' | 'sleep' | 'text', label: string, icon: 'said' | 'moon' | 'letters', text = '')}
  <button class={what} aria-label={label} title={label} aria-expanded={picks === what} disabled={now?.locked && what === 'sleep'} onclick={() => void show(picks === what ? null : what)}>
    <Icon name={icon} size={18} />{text}
  </button>
{/snippet}

<main bind:this={main} class={{ plain }} style:--accent={tint?.accent} style:--accent-on={tint?.accentOn} style:--tint={tint?.tint1}>
  {#if cover && !plain && (withText || now?.background !== 'minimal')}<img class={['behind', now?.background]} src={cover} alt="" />{/if}
  <div class="grip" role="presentation" title="Drag to move" onpointerdown={(e) => e.button === 0 && void shell.actOnWindow('drag')}></div>
  <div class="corner">
    <button aria-label="Open Bard" title="Open Bard" onclick={() => void shell.showBard()}><Icon name="open" size={16} /></button>
    <button class={{ pinned }} aria-label="Pin" aria-pressed={pinned} title={pinned ? 'Unpin' : 'Pin: stays on top'} onclick={() => void pin(!pinned)}><Icon name="pin" size={16} /></button>
    {#if pinned}
      <button aria-label="Close" title="Close" onclick={() => void shell.actOnWindow('close')}><Icon name="close" size={16} /></button>
    {/if}
  </div>
  {#if !now}
    <p class="none">No book is open.</p>
  {:else}
    {#if picks === 'sleep'}
      <div class="pane">
        <h1>Sleep timer</h1>
        <div class="timers">
          {#each TIMERS as { label, timer } (label)}
            <button class={{ chosen: same(timer, now.sleep) }} aria-pressed={same(timer, now.sleep)} disabled={now.locked} onclick={() => pick({ do: 'sleep', timer })}>{label}</button>
          {/each}
        </div>
      </div>
    {:else if picks === 'text'}
      <div class="pane">
        {#if !now.text}<h1>Size of this player</h1>{/if}
        <label class={['size', { pinned }]}>
          {#if now.text}<span>Size</span>{/if}
          <input type="range" aria-label="Size of this player" aria-valuetext={`${size}%`} min="100" max="200" step="10" bind:value={size} style:--f={(size - 100) / 100} onchange={() => void shell.setPlayerSize(size).catch(() => {})} />
          <span class="percent">{size}%</span>
        </label>
        {#if now.text}<div class="texts">
          {#each TEXTS as { label, note, show: text } (text)}
            <button class={{ chosen: text === now.text }} aria-pressed={text === now.text} onclick={() => pick({ do: 'text', show: text })}><span>{label}</span><small>{note}</small></button>
          {/each}
        </div>{/if}
        {#if withText}
          <div class="under" role="group" aria-label="Behind the text">
            <span>Behind the text</span>
            {#each [{ label: 'Plain', on: false }, { label: 'Cover', on: true }] as { label, on } (label)}
              <button class={{ chosen: on === now.coverBehindText }} aria-pressed={on === now.coverBehindText} onclick={() => ask({ do: 'cover', behindText: on })}>{label}</button>
            {/each}
          </div>
        {/if}
      </div>
    {:else if picks === 'said'}
      <div class="pane">
        <h1>Just said</h1>
        <div class="sentences" bind:this={list} onscroll={(e) => (atEnd = e.currentTarget.scrollTop + e.currentTarget.clientHeight > e.currentTarget.scrollHeight - 24)}>
          {#each said.all as { index, text } (index)}
            <button class={{ saying: index === now.said?.saying }} aria-current={index === newest ? 'true' : undefined} disabled={now.locked} onclick={() => ask({ do: 'again', bookId, index })}>{text}</button>
          {:else}
            <p>{now.said?.failed ? 'The text needs a connection.' : 'Getting the text…'}</p>
          {/each}
        </div>
        <p class="note" role="status">{now.said?.mute ? "This sentence can't be played right now" : 'Tap a sentence to hear it again. The book waits.'}</p>
      </div>
    {:else}
      <div class="book">
        {#if cover}<img src={cover} alt="" />{:else}<span class="no-cover"></span>{/if}
        <div class="names">
          <p class={['title', { pinned }]}>{now.title}</p>
          {#if now.author}<p class="more">{now.author}</p>{/if}
          {#if now.chapter}<p class="more">{now.chapter}</p>{/if}
        </div>
      </div>
      {#if withText}
        <div class={['lines', now.text]}>
          {#if now.text === 'three'}<p class="before"><span>{now.lines?.before}</span></p>{/if}
          <div class="now" bind:this={box}><p bind:this={line}>{now.lines?.now}</p></div>
          {#if now.text === 'three'}<p class="after"><span>{now.lines?.after}</span></p>{/if}
        </div>
      {/if}
    {/if}
    <div class="time">
      <span>{formatClock(at)}</span>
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
      <span>−{formatClock(length - at)}</span>
    </div>
    <div class="keys">
      <button aria-label={`Skip back ${now.skipBackMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'back' })}><Icon name="back" size={24} seconds={Math.round(now.skipBackMs / 1000)} /></button>
      <button class="play" aria-label={now.playing ? 'Pause' : 'Play'} disabled={now.locked} onclick={() => ask({ do: 'toggle' })}><Icon name={now.playing ? 'pause' : 'play'} size={20} /></button>
      <button aria-label={`Skip forward ${now.skipForwardMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'forward' })}><Icon name="forward" size={24} seconds={Math.round(now.skipForwardMs / 1000)} /></button>
      <span class="bar"></span>
      {#if now.text}{@render opens('said', 'What did they just say?', 'said')}{/if}
      {@render opens('sleep', sleepText ? `Sleep timer, ${sleepText}` : 'Sleep timer', 'moon', sleepText)}
      {@render opens('text', now.text ? 'Text and size' : 'Size of this player', 'letters')}
    </div>
  {/if}
</main>

<style>
  :global(html, body) {
    overflow: hidden;
    scrollbar-gutter: auto;
    background: #111114;
  }

  main {
    --well: rgba(0, 0, 0, 0.36);
    position: relative;
    isolation: isolate; /* the cover lies behind it, not behind the page */
    display: flex;
    flex-direction: column;
    height: 100vh;
    padding: 14px 14px 12px 28px;
    background: color-mix(in srgb, var(--tint, #222) 62%, #0b0b0d);
    color: var(--text);
    font-size: 13px;
    user-select: none;
  }

  p,
  h1 {
    margin: 0;
  }

  .plain {
    --well: rgba(255, 255, 255, 0.08);
    background: var(--bg);
  }

  /* Large and dim behind everything: it may be cut here, the one in front is whole. */
  .behind {
    position: absolute;
    z-index: -1;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: brightness(0.5);
    opacity: 0.32;
  }

  .cover-dark {
    opacity: 0.14;
  }

  .none {
    margin: auto;
    color: var(--text-dim);
  }

  /* All of the left edge can be grabbed; the line shows where. */
  .grip {
    position: absolute;
    inset: 0 auto 0 0;
    width: 20px;
    cursor: grab;
    touch-action: none;
  }

  .grip::after {
    content: '';
    position: absolute;
    inset: 12px auto 12px 9px;
    width: 5px;
    border-radius: 3px;
    background: var(--accent);
  }

  .grip:hover::after {
    filter: brightness(1.2);
  }

  .corner {
    position: absolute;
    z-index: 1;
    top: 8px;
    right: 8px;
    display: flex;
  }

  .corner button {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    color: rgba(255, 255, 255, 0.75);
  }

  .corner .pinned {
    color: var(--accent);
  }

  .book {
    flex: none;
    display: flex;
    align-items: center;
    gap: 14px;
    height: 76px;
  }

  /* In its own shape. */
  .book :is(img, .no-cover) {
    flex: none;
    width: auto;
    max-width: 110px;
    height: 76px;
    border-radius: 8px;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
  }

  .book .no-cover {
    width: 76px;
    background: var(--glass-strong);
  }

  .names {
    align-self: flex-start;
    flex: 1;
    min-width: 0;
  }

  .title {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    padding-right: 50px;
    font-size: 16px;
    font-weight: 700;
    line-height: 20px;
  }

  .title.pinned {
    padding-right: 78px;
  }

  .more {
    overflow: hidden;
    color: rgba(255, 255, 255, 0.72);
    line-height: 18px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* As a teleprompter: what is read stays in the middle. */
  .lines {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 6px;
    min-height: 0;
    margin-top: 6px;
    font-size: 15px;
    line-height: 21px;
    text-align: center;
  }

  .now {
    max-height: 63px;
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
    color: rgba(255, 255, 255, 0.62);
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

  .time {
    flex: none;
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 10px;
    margin-top: auto;
    color: rgba(255, 255, 255, 0.72);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  input {
    appearance: none;
    width: 100%;
    height: 18px;
    margin: 0;
    border-radius: 3px;
    background: linear-gradient(to right, var(--accent) calc(var(--f) * 100%), var(--well) 0) center / 100% 6px no-repeat;
  }

  input::-webkit-slider-thumb {
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #fff;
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
    flex: none;
    display: flex;
    align-items: center;
    align-self: center;
    gap: 6px;
    height: 48px;
    margin-top: 8px;
    padding: 0 10px;
    border-radius: 24px;
    background: var(--well);
  }

  .keys button {
    gap: 5px;
    min-width: 36px;
    height: 36px;
    border-radius: 18px;
    color: #fff;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }

  .keys .play {
    width: 42px;
    height: 42px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--accent) 28%, transparent);
    color: var(--accent);
  }

  .keys .play:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 42%, transparent);
  }

  .keys .sleep {
    padding: 0 9px;
  }

  .keys [aria-expanded='true'],
  .keys [aria-expanded='true']:hover:not(:disabled) {
    background: var(--accent);
    color: var(--accent-on);
  }

  .bar {
    width: 1px;
    height: 22px;
    margin: 0 4px;
    background: rgba(255, 255, 255, 0.2);
  }

  .pane {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
    margin-bottom: 6px;
  }

  h1 {
    font-size: 15px;
    line-height: 20px;
  }

  .timers {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin: auto 0;
  }

  .timers button {
    height: 44px;
    border-radius: 12px;
    background: var(--well);
  }

  .texts {
    display: grid;
    gap: 6px;
    margin: auto 0;
  }

  .texts button {
    justify-content: space-between;
    gap: 10px;
    height: 38px;
    padding: 0 14px;
    border-radius: 12px;
    background: var(--well);
  }

  .size {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 20px;
  }

  /* Beside the buttons in the corner. */
  .size:first-child {
    padding-right: 58px;
  }

  .size:first-child.pinned {
    padding-right: 86px;
  }

  h1 + .size {
    margin: auto 0;
  }

  .percent {
    min-width: 36px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  .under {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .under span {
    flex: 1;
    padding-left: 14px;
  }

  .under button {
    height: 32px;
    padding: 0 16px;
    border-radius: 16px;
    background: var(--well);
  }

  .texts small {
    font-size: 12px;
    opacity: 0.75;
  }

  .pane .chosen,
  .pane .chosen:hover:not(:disabled) {
    background: var(--accent);
    color: var(--accent-on);
  }

  .sentences {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    border-radius: 10px;
    background: var(--well);
  }

  .sentences > * {
    display: block;
    width: 100%;
    padding: 6px 12px;
    border-radius: 0;
    color: rgba(255, 255, 255, 0.75);
    font-size: 14px;
    line-height: 20px;
    text-align: left;
  }

  .sentences [aria-current] {
    color: #fff;
  }

  .sentences .saying {
    color: var(--accent);
  }

  .note {
    color: rgba(255, 255, 255, 0.72);
    font-size: 12px;
  }
</style>
