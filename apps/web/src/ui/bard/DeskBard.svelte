<script lang="ts">
  /**
   * Bard mode's small player: a bard on a book, who stands on the desktop and tells the story. The book's edge is the line
   * of the chapter; its spine holds the buttons, once the pointer or the focus comes near. Fills what it is put in.
   */
  import './bard.css';
  import { onMount, tick, untrack } from 'svelte';
  import type { SleepTimer } from '../../core/player/rules';
  import type { TrayAsk, TrayNow, WindowAct } from '../../platform/types';
  import Icon from '../icons/Icon.svelte';
  import { formatClock } from '../libraryView';
  import { reducedMotion } from '../playerLayer';
  import Chibi from './Chibi.svelte';
  import Critter from './Critter.svelte';
  import Prop from './Prop.svelte';
  import { actFor, listenersAt, nextAct, propsIn, storyProps, type Act, type PropName } from './acts';
  import { placeOf, worldAt, WORLDS, type WorldId } from './worlds';

  let { now, ask, onWindow, onOpen }: { now: TrayNow | null; ask: (a: TrayAsk) => void; onWindow: (act: WindowAct) => void; onOpen: () => void } = $props();

  const TIMERS: Array<{ label: string; timer: SleepTimer }> = [
    ...[15, 30, 45, 60].map((minutes) => ({ label: `${minutes} min`, timer: { kind: 'minutes' as const, minutes } })),
    { label: 'End of chapter', timer: { kind: 'endOfChapter' } },
    { label: 'Off', timer: null },
  ];
  const still = reducedMotion();
  const world = $derived(worldAt(placeOf((now?.bard as WorldId | undefined) ?? 'fantasy')));
  const length = $derived(now ? Math.max(1, now.endMs - now.startMs) : 1);
  let dragged = $state<{ bookId: string; startMs: number; at: number } | null>(null);
  const at = $derived(dragged?.at ?? (now ? Math.min(length, Math.max(0, now.bookMs - now.startMs)) : 0));
  const sleepText = $derived(now?.sleepRemainingMs != null ? formatClock(now.sleepRemainingMs) : now?.sleep ? 'Chapter' : '');
  const same = (a: SleepTimer, b: SleepTimer): boolean => JSON.stringify(a) === JSON.stringify(b);

  let main = $state<HTMLElement | null>(null);
  let picksSleep = $state(false);
  /** A touch has no pointer that stays near. */
  let tapped = $state(false);
  let untap: ReturnType<typeof setTimeout> | undefined;
  let away = $state(false);

  // ---- the telling -----------------------------------------------------------------

  let act = $state<Act>('idle');
  let turn = 0;
  let beat = $state(0);
  let playedMs = $state(0);
  let sleepy = $state(false);
  let pictures = $state<PropName[]>([]);
  const playing = $derived(now?.playing ?? false);
  const hasLines = $derived(!!now?.lines);

  /** A long sentence comes in pieces, each when its turn is. */
  function piece(text: string, part: number): string {
    const parts: string[] = [];
    // Alike in length: no word stands alone at the end.
    const most = text.length / Math.ceil(text.length / 96);
    for (const word of text.split(/\s+/)) {
      const last = parts.at(-1);
      if (last === undefined || last.length >= most) parts.push(word);
      else parts[parts.length - 1] = `${last} ${word}`;
    }
    return parts[Math.min(parts.length - 1, Math.floor(part * parts.length))] ?? '';
  }
  const line = $derived(now?.lines?.now ? piece(now.lines.now, now.lines.part) : '');
  const ASIDES = ['Shall I go on?', 'I marked our place.', 'Where was I? Ah, yes.', 'One more chapter?'];
  const words = $derived.by(() => {
    if (!now) return 'Pick a book, and I’ll tell it.';
    if (sleepy && !playing) return 'Good night. I kept our place.';
    if (!playing) return ASIDES[Math.floor(beat / 9) % ASIDES.length]!;
    if (line) return line;
    // Its name now and then; between, the pictures tell.
    return Math.floor(beat / 6) % 3 === 0 ? now.chapter || now.title : '';
  });

  function live(): void {
    if (away) return;
    beat++;
    if (!playing) return void (act = sleepy ? 'sleep' : beat % 9 < 2 ? 'point' : 'idle');
    playedMs += 1000;
    if (hasLines) return;
    if (beat % 4 === 1) act = sleepy ? 'strum' : nextAct(turn++);
    if (beat % 3 === 0 && now) {
      const all = storyProps(now.title, world.id);
      const from = beat / 3;
      pictures = [0, 1, 2].map((i) => all[(from + i) % all.length]!);
    }
  }
  $effect(() => {
    const said = now?.lines?.now;
    if (said && playing) untrack(() => {
      act = actFor(said) ?? (turn++ % 2 ? 'grand' : 'strum');
      pictures = propsIn(said).slice(0, 1);
    });
  });
  $effect(() => {
    if (playing) {
      sleepy = now?.sleepRemainingMs != null;
      untrack(() => { if (act === 'idle' || act === 'sleep') act = 'strum'; });
    }
  });
  $effect(() => {
    if (now?.locked) dragged = null;
  });

  onMount(() => {
    pictures = storyProps(now?.title ?? '', world.id).slice(0, 3);
    const pulse = setInterval(live, 1000);
    const seen = (): void => {
      away = document.visibilityState === 'hidden';
      if (away) (picksSleep = false), (dragged = null);
    };
    document.addEventListener('visibilitychange', seen);
    return () => {
      clearInterval(pulse);
      clearTimeout(untap);
      document.removeEventListener('visibilitychange', seen);
    };
  });

  // ---- hands -------------------------------------------------------------------------

  /** The bard is held: moved, the whole window goes along. Only clicked, the story goes on, or stops. */
  let held: { x: number; y: number } | null = null;
  function hold(e: PointerEvent): void {
    if (e.button === 0) held = { x: e.clientX, y: e.clientY };
  }
  function pull(e: PointerEvent): void {
    main?.style.setProperty('--lx', Math.max(-1, Math.min(1, (e.clientX - (main.clientWidth / 2)) / 120)).toFixed(2));
    if (!held || Math.hypot(e.clientX - held.x, e.clientY - held.y) < 5) return;
    held = null;
    onWindow('drag');
  }
  function release(e: PointerEvent): void {
    if (!held) return;
    held = null;
    if (e.pointerType === 'touch' && !tapped) return tap();
    if (now && !now.locked) ask({ do: 'toggle' });
  }
  function tap(): void {
    tapped = true;
    clearTimeout(untap);
    untap = setTimeout(() => (tapped = false), 5000);
  }

  function drag(value: number): void {
    if (now) dragged = { bookId: dragged?.bookId ?? now.bookId, startMs: dragged?.startMs ?? now.startMs, at: value };
  }
  const letGo = (): void => void setTimeout(() => (dragged = null));
  function drop(): void {
    if (dragged) ask({ do: 'seek', bookId: dragged.bookId, bookMs: dragged.startMs + dragged.at });
    dragged = null;
  }
  async function show(timers: boolean): Promise<void> {
    picksSleep = timers;
    await tick();
    main?.querySelector<HTMLElement>(timers ? '.chosen' : '.sleep')?.focus();
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape') return;
    if (picksSleep) void show(false);
    else onWindow('close');
  }
  const crowd = $derived(playing ? Math.min(4, listenersAt(playedMs, 4)) : 1);
  const SEATS = [[12, 46], [86, 50], [25, 38], [74, 40]] as const;
  const ears = $derived(SEATS.slice(0, crowd).map(([x, size], i) => ({ x, size, who: (i % 2 ? WORLDS[(placeOf(world.id) + i * 3) % 8]! : world).folk.filter((f) => 'kind' in f)[i]! })));
</script>

<svelte:window onkeydown={onKey} />

<main bind:this={main} class={['bard-live', away && 'bard-still', tapped && 'near', still && 'fixed']} style:--drape={world.drape} style:--edge={world.accent} style:--lit={world.lit} style:--night={world.night}>
  <div class="bubble-place">
    {#if picksSleep && now}
      <div class="bubble timers">
        <h1>Sleep timer</h1>
        {#each TIMERS as { label, timer } (label)}
          <button class={{ chosen: same(timer, now.sleep) }} aria-pressed={same(timer, now.sleep)} disabled={now.locked} onclick={() => (ask({ do: 'sleep', timer }), void show(false))}>{label}</button>
        {/each}
      </div>
    {:else}
      {#key words || pictures.join()}
        {#if words}<p class={['bubble', line && 'line', act]}>{words}</p>
        {:else}<p class="bubble cloud" aria-hidden="true">{#each pictures as name, i (i)}<span style:--i={i}><Prop {name} size={56} /></span>{/each}</p>{/if}
      {/key}
    {/if}
  </div>

  <!-- For a mouse alone: everything it does is on the book's buttons too. -->
  <div class="scene" aria-hidden="true" onpointerdown={hold} onpointermove={pull} onpointerup={release}>
    {#each ears as { x, size, who }, i (i)}
      <span class="ear" style:left={`${x}%`}>{#if 'kind' in who}<Critter kind={who.kind} hat={who.hat} hold={who.hold} mood={sleepy ? 'doze' : act === 'spooky' || act === 'gasp' ? 'gasp' : act === 'cheer' ? 'cheer' : 'listen'} {size} flip={x > 50} />{/if}</span>
    {/each}
    <span class="teller"><Chibi look={world.bard} {act} talking={playing && act !== 'strum' && act !== 'sleep'} size={158} />
      {#if playing && !still}<span class="notes">{#each { length: 4 } as _, i}<i style:--i={i}><svg viewBox="0 0 20 20" width="20" height="20"><path d="M7 15.5 a3 2.4 0 1 1 -2 -2.3 V3.6 L16 1.6 V13 a3 2.4 0 1 1 -2 -2.3 V6 L7 7.3Z" fill="currentColor" stroke="#2b1b34" stroke-width="1.4" paint-order="stroke" /></svg></i>{/each}</span>{/if}
      {#if act === 'sleep' && !still}<span class="notes zs"><i>z</i><i style:--i="1.4">z</i><i style:--i="2.7">z</i></span>{/if}
    </span>
  </div>

  <div class="book">
    <div class="pages">
      {#if now}
        <input type="range" aria-label="Place in the chapter" aria-valuetext={formatClock(at)} min="0" max={length} step="1000" value={at} disabled={now.locked} style:--f={at / length}
          oninput={(e) => drag(Number(e.currentTarget.value))} onchange={drop} onpointerup={letGo} onpointercancel={letGo} onblur={letGo} />
        <span class="clock">{formatClock(length - at)}</span>
      {/if}
    </div>
    <div class="spine">
      <p class="names"><b>{now?.title ?? 'No book is open.'}</b>{#if now?.chapter}<span>{now.chapter}</span>{/if}</p>
      <div class="keys">
        {#if now}
          <button aria-label={`Skip back ${now.skipBackMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'back' })}><Icon name="back" size={24} seconds={Math.round(now.skipBackMs / 1000)} /></button>
          <button class="play" aria-label={now.playing ? 'Pause' : 'Play'} disabled={now.locked} onclick={() => ask({ do: 'toggle' })}><Icon name={now.playing ? 'pause' : 'play'} size={20} /></button>
          <button aria-label={`Skip forward ${now.skipForwardMs / 1000} seconds`} disabled={now.locked} onclick={() => ask({ do: 'forward' })}><Icon name="forward" size={24} seconds={Math.round(now.skipForwardMs / 1000)} /></button>
          <button class="sleep" aria-label={sleepText ? `Sleep timer, ${sleepText}` : 'Sleep timer'} disabled={now.locked} onclick={() => void show(!picksSleep)}><Icon name="moon" size={18} />{sleepText}</button>
        {/if}
        <button class="open" onclick={onOpen}>Open Bard</button>
      </div>
    </div>
  </div>
</main>

<style>
  main { position: relative; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; padding: 6px 12px 8px; color: #2b1b34; font-size: 13px; user-select: none; touch-action: none; }
  p, h1 { margin: 0; }
  .bubble-place { display: flex; justify-content: center; margin-bottom: 4px; }
  .bubble { position: relative; max-width: 100%; padding: 9px 14px; border: 2.5px solid #2b1b34; border-radius: 18px; background: #fff3da; font: 600 15px/1.3 Georgia, 'Times New Roman', serif; text-align: center; animation: pop 0.34s cubic-bezier(0.3, 1.6, 0.5, 1); transform-origin: 50% 100%; }
  .bubble::after { content: ''; position: absolute; left: calc(50% - 8px); bottom: -9px; width: 13px; height: 13px; border: solid #2b1b34; border-width: 0 2.5px 2.5px 0; background: inherit; transform: rotate(45deg) skew(12deg, 12deg); }
  .bubble.whisper { font-style: italic; font-weight: 400; border-style: dashed; }
  .bubble.whisper::after { border-style: dashed; }
  .bubble.spooky { background: #d9cdf2; }
  .bubble.grand { font-size: 16.5px; }
  .cloud { display: flex; gap: 8px; min-height: 74px; background: var(--night); border-color: var(--edge); }
  .cloud::after { border-color: var(--edge); }
  .cloud span { line-height: 0; animation: pop 0.5s cubic-bezier(0.3, 1.6, 0.5, 1) calc(var(--i) * 0.42s) both; }
  .timers { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; width: 100%; }
  .timers h1 { grid-column: 1 / -1; font-size: 14px; }
  .timers button { min-height: 34px; border-radius: 9px; background: #ecd9b4; color: #2b1b34; font-size: 12.5px; }
  .timers .chosen { background: var(--drape); color: #fff3da; }
  @keyframes pop { from { transform: scale(0.5); opacity: 0; } }

  .scene { position: relative; height: 188px; cursor: grab; }
  .teller { position: absolute; left: 50%; bottom: -5px; translate: -50% 0; line-height: 0; }
  .ear { position: absolute; bottom: -4px; translate: -50% 0; line-height: 0; animation: come 0.6s cubic-bezier(0.3, 1.5, 0.5, 1); }
  @keyframes come { from { transform: translateY(-60px); opacity: 0; } }
  .notes { position: absolute; left: 76%; bottom: 60%; color: var(--lit); }
  .notes i { position: absolute; animation: note 2.6s linear infinite; animation-delay: calc(var(--i, 0) * -0.65s); }
  .zs { font: italic 700 22px Georgia, serif; line-height: 1; -webkit-text-stroke: 3px #2b1b34; paint-order: stroke; }
  @keyframes note { 0% { transform: scale(0.4); opacity: 0; } 18%, 60% { opacity: 1; } to { transform: translate(34px, -76px) rotate(24deg) scale(1.15); opacity: 0; } }

  .book { position: relative; flex: none; border: 2.5px solid #2b1b34; border-radius: 6px 12px 12px 6px; background: var(--drape); overflow: hidden; }
  .pages { display: flex; align-items: center; gap: 8px; height: 21px; margin: 4px 0 0 12px; padding: 0 8px 0 10px; border-radius: 6px 0 0 6px; background: repeating-linear-gradient(#fff3da 0 3px, #e4d2ad 3px 4px); }
  .clock { font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; background: #fff3da; border-radius: 4px; padding: 0 4px; }
  input { appearance: none; flex: 1; min-width: 0; height: 18px; margin: 0; background: linear-gradient(to right, var(--drape) calc(var(--f) * 100%), rgba(43, 27, 52, 0.28) 0) center / 100% 5px no-repeat; }
  input::-webkit-slider-thumb { appearance: none; width: 13px; height: 17px; border: 2px solid #2b1b34; border-radius: 3px; background: var(--edge); }
  .spine { position: relative; height: 44px; color: #fff3da; }
  .names { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; padding: 0 16px; text-align: center; transition: opacity 0.18s; }
  .names > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .names b { font: 700 15px/1.25 Georgia, 'Times New Roman', serif; }
  .names span { font-size: 11.5px; }
  .keys { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 4px; opacity: 0; transition: opacity 0.18s; }
  main:is(:hover, :focus-within, .near) .keys { opacity: 1; }
  main:is(:hover, :focus-within, .near) .names { opacity: 0; }
  @media (hover: none) { main:not(.near, :focus-within) .keys { opacity: 0; pointer-events: none; } main:not(.near, :focus-within) .names { opacity: 1; } }
  button { display: flex; align-items: center; justify-content: center; gap: 4px; padding: 0; border: 0; border-radius: 10px; background: none; color: #fff3da; }
  .keys button { min-width: 38px; height: 38px; }
  .keys button:hover:not(:disabled) { background: rgba(0, 0, 0, 0.25); }
  .keys .play { border-radius: 50%; background: var(--edge); color: #2b1b34; }
  .keys .play:hover:not(:disabled) { background: var(--edge); filter: brightness(1.12); }
  .sleep { font-size: 12px; font-variant-numeric: tabular-nums; }
  .keys .open { padding: 0 8px; font-size: 12px; font-weight: 600; white-space: nowrap; }
  .fixed :is(.bubble, .cloud span, .ear) { animation: none; }
</style>
