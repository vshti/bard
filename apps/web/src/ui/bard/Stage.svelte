<script lang="ts">
  /**
   * Bard mode in the player: the cover is the bard's place, and the room is a theatre. The bard acts what is read; of a book
   * whose words Bard has, only the line that is read now: nothing that comes later is given away. It takes no touches.
   */
  import './bard.css';
  import { onMount, untrack } from 'svelte';
  import { readable } from 'svelte/store';
  import { reducedMotion } from '../playerLayer';
  import { controllerState, getAppContext, library } from '../stores/app';
  import { isWide } from '../stores/layout';
  import { trayLines } from '../trayLines';
  import Chibi from './Chibi.svelte';
  import Critter from './Critter.svelte';
  import Prop from './Prop.svelte';
  import Theatre from './Theatre.svelte';
  import { actFor, listenersAt, nextAct, propsIn, storyProps, type Act, type PropName } from './acts';
  import { bookWorld } from './mode';
  import { playFor, type Play } from './plays';
  import { placeOf, worldAt, WORLDS, type Someone } from './worlds';

  let { resting, opened, cover }: { resting: boolean; opened: boolean; cover: HTMLElement | null } = $props();

  const still = reducedMotion();
  const ctx = getAppContext();
  const id = bookWorld();
  const world = $derived(worldAt(placeOf($id)));
  const st = $derived($controllerState);
  const playing = $derived(st?.playing ?? false);
  const title = $derived((st?.bookId && $library.books[st.bookId]?.title) || '');
  const lines = ctx && 'reading' in ctx && ctx.reading ? trayLines(ctx) : readable(null);

  let el = $state<HTMLElement | null>(null);
  let spot = $state<{ x: number; y: number; w: number; h: number; room: number; wide: number; high: number } | null>(null);
  let act = $state<Act>('idle');
  let sleepy = $state(false);
  let turn = 0;
  let beat = 0;
  let playedMs = $state(0);
  let shown = 0;
  let nextId = 1;
  let floats = $state<Array<{ id: number; name: PropName; dx: number }>>([]);
  let play = $state<{ id: number; play: Play } | null>(null);
  let plays = Math.floor(Math.random() * 12);
  let nextPlay = 5;
  let away = $state(false);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, then: () => void): void => {
    const t = setTimeout(() => (timers.delete(t), then()), ms);
    timers.add(t);
  };

  function measure(): void {
    const box = el?.getBoundingClientRect();
    const c = (cover?.querySelector('.player-cover') ?? cover)?.getBoundingClientRect();
    if (!box || !c || c.width === 0) return;
    const next = { x: c.left - box.left, y: c.top - box.top, w: c.width, h: c.height, room: box.right - c.right, wide: box.width, high: box.height };
    if (JSON.stringify(next) !== JSON.stringify(spot)) spot = next;
  }

  const audience: Someone[] = untrack(() => Array.from({ length: 12 }, (_, i) => (i % 3 === 2 ? WORLDS[(i * 5) % 8]! : world).folk[i % 6]!));
  const seats = $derived(playing ? listenersAt(playedMs * 2, 11) + 1 : 3);

  function float(name: PropName): void {
    const f = { id: nextId++, name, dx: -30 + Math.random() * 70 };
    floats.push(f);
    later(4600, () => (floats = floats.filter((o) => o.id !== f.id)));
  }

  function live(): void {
    measure();
    if (!opened || away) return;
    beat++;
    if (playing) {
      playedMs += 1000;
      if (!$lines && beat % 5 === 1) act = sleepy ? 'strum' : nextAct(turn++);
      if (!$lines && beat % 4 === 2 && !still) {
        const all = storyProps(title, world.id);
        float(all[shown++ % all.length]!);
      }
    } else act = sleepy ? 'sleep' : 'idle';
    if (!play && beat >= nextPlay) play = { id: nextId++, play: playFor(world.id, plays++) };
  }

  // A narrated ebook: the bard does what the line says.
  $effect(() => {
    const line = $lines?.now;
    untrack(() => {
      if (!line || !playing) return;
      act = actFor(line) ?? (turn++ % 2 ? 'grand' : 'strum');
      const [first] = propsIn(line);
      if (first && !still) float(first);
    });
  });
  $effect(() => {
    if (playing) sleepy = st?.sleepRemainingMs != null;
  });
  $effect(() => {
    void [resting, opened, $isWide];
    untrack(measure);
  });

  onMount(() => {
    measure();
    const seen = (): void => void (away = document.visibilityState === 'hidden');
    const pulse = setInterval(live, 1000);
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('resize', measure);
    return () => {
      clearInterval(pulse);
      timers.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('resize', measure);
    };
  });

  /** Room beside the cover for one who stands there. */
  const beside = $derived($isWide && !!spot && spot.room > 190);
  const size = $derived(beside ? Math.min(230, spot!.h * 0.62) : $isWide ? 90 : Math.min(104, Math.max(0, spot ? spot.y - 34 : 0)));
  const tempo = $derived(Math.max(0.6, Math.min(2.4, st?.speed ?? 1)));
  const left = $derived(spot ? spot.x - 40 : 0);
</script>

<div class={['bard-live stage', (!opened || away) && 'bard-still', still && 'fixed']} bind:this={el} style:--tempo={tempo} style:--drape={world.drape} style:--edge={world.accent} style:--bard-lit={world.lit} aria-hidden="true">
  <div class="cloth"></div><div class="cloth r"></div>
  {#if spot}
    {#if $isWide || resting}
      <div class="audience">
        {#each audience.slice(0, $isWide ? seats : Math.min(4, seats)) as who, i (i)}
          <span style:left={$isWide ? `${i % 2 ? 97 - i * 2.6 : 3 + i * 2.6}%` : `${[8, 92, 22, 78][i]}%`} style:--i={i}>
            {#if 'look' in who}<Chibi look={who.look} act={act === 'cheer' ? 'cheer' : 'idle'} size={$isWide ? 76 : 54} flip={i % 2 === 1} />
            {:else}<Critter kind={who.kind} hat={who.hat} mood={sleepy ? 'doze' : act === 'spooky' || act === 'gasp' ? 'gasp' : act === 'cheer' ? 'cheer' : 'listen'} size={$isWide ? 64 : 46} flip={i % 2 === 1} />{/if}
          </span>
        {/each}
      </div>
    {/if}
    {#if size > 44}
      <div class={['bard', beside && 'beside']} style:left={`${beside ? spot.x + spot.w + Math.min(120, spot.room / 2) : spot.x + spot.w * 0.76}px`} style:top={`${beside ? spot.y + spot.h : spot.y + size * 0.13}px`}>
        {#if beside}
          <svg class="pile" viewBox="0 0 200 58" width={size * 0.95}><g stroke="#2b1b34" stroke-width="3" stroke-linejoin="round"><path d="M14 38 H180 V56 H14Z" fill={world.drape} /><path d="M22 21 H190 V38 H22Z" fill="#c99a5b" /><path d="M30 5 H172 V21 H30Z" fill={world.near} /><path d="M172 8 H180 V18 H172Z M180 41 H188 V53 H180Z M14 24 H22 V35 H14Z" fill="#fff3da" /></g></svg>
        {/if}
        <span class="who"><Chibi look={world.bard} {act} talking={playing && act !== 'strum' && act !== 'sleep'} seated={!beside} {size} />
          {#if playing}<span class="notes">{#each { length: 4 } as _, i}<i style:--i={i}><svg viewBox="0 0 20 20" width={size / 7} height={size / 7}><path d="M7 15.5 a3 2.4 0 1 1 -2 -2.3 V3.6 L16 1.6 V13 a3 2.4 0 1 1 -2 -2.3 V6 L7 7.3Z" fill="currentColor" /></svg></i>{/each}</span>{/if}
          {#if act === 'sleep'}<span class="zs"><i>z</i><i>z</i><i>z</i></span>{/if}
        </span>
        {#each floats as f (f.id)}<span class="float" style:--dx={`${beside ? f.dx + 40 : f.dx - spot.w * 0.42}px`} style:--up={`${beside ? -size * 1.5 : -30}px`} style:bottom={`${size * 0.5}px`}><Prop name={f.name} size={beside ? 74 : 54} /></span>{/each}
      </div>
    {/if}
    {#if play && ($isWide ? left > 250 : resting && spot.high > 700)}
      {#key play.id}
        <div class="play" style:left={$isWide ? `${left / 2 + 14}px` : '50%'} style:bottom={$isWide ? '84px' : '118px'}><Theatre play={play.play} {world} {still} bare width={$isWide ? Math.min(360, left - 60) : 230} onEnd={() => ((play = null), (nextPlay = beat + 9))} /></div>
      {/key}
    {/if}
  {/if}
</div>

<style>
  .stage { position: absolute; inset: 0; z-index: 2; overflow: hidden; pointer-events: none; }
  .cloth { position: absolute; inset: 0 auto 0 0; width: 34px; background: repeating-linear-gradient(90deg, rgba(0, 0, 0, 0.34) 0 5px, transparent 12px 17px, rgba(255, 255, 255, 0.1) 22px, rgba(0, 0, 0, 0.34) 30px), var(--drape); border-right: 3px solid var(--edge); border-radius: 0 0 26px 0 / 0 0 90px 0; opacity: 0.85; animation: open 1s cubic-bezier(0.5, 0, 0.2, 1) both; }
  .cloth.r { inset: 0 0 0 auto; border-right: 0; border-left: 3px solid var(--edge); border-radius: 0 0 0 26px / 0 0 0 90px; }
  @media (max-width: 899px) { .cloth { width: 12px; } }
  @keyframes open { from { width: 51%; opacity: 1; border-radius: 0; } }
  .fixed .cloth { animation: none; }
  .audience { position: absolute; inset: auto 0 -14px; }
  .audience span { position: absolute; bottom: 0; translate: -50% 0; filter: brightness(0.32) saturate(0.7); animation: sway 2.6s ease-in-out calc(var(--i) * -0.37s) infinite alternate; }
  @keyframes sway { from { transform: translateY(3px) rotate(-1.5deg); } to { transform: translateY(-3px) rotate(1.5deg); } }
  .fixed .audience span { animation: none; }
  .bard { position: absolute; }
  .bard > .who { position: absolute; left: 0; bottom: 0; translate: -50% 0; line-height: 0; animation: arrive 0.7s cubic-bezier(0.3, 1.5, 0.5, 1) 0.35s both; }
  .bard.beside > .who { bottom: 48px; }
  .pile { position: absolute; bottom: 0; translate: -50% 0; animation: arrive 0.5s cubic-bezier(0.3, 1.5, 0.5, 1) both; }
  @keyframes arrive { from { transform: translateY(-46px) scale(0.6); opacity: 0; } }
  .fixed .bard > * { animation: none; }
  .notes { position: absolute; left: 74%; bottom: 58%; color: var(--bard-lit); }
  .notes i { position: absolute; animation: note calc(2.6s / var(--tempo, 1)) linear infinite; animation-delay: calc(var(--i) * -0.65s / var(--tempo, 1)); }
  .zs { position: absolute; left: 74%; bottom: 84%; font: italic 700 19px Georgia, serif; color: #cfe0ff; }
  .zs i { position: absolute; animation: note 3.3s linear infinite; }
  .zs i:nth-child(2) { animation-delay: -1.1s; }
  .zs i:nth-child(3) { animation-delay: -2.2s; }
  @keyframes note { 0% { transform: scale(0.4); opacity: 0; } 18%, 60% { opacity: 1; } to { transform: translate(38px, -84px) rotate(24deg) scale(1.15); opacity: 0; } }
  .fixed :is(.notes, .zs) { display: none; }
  .float { position: absolute; left: -26px; filter: drop-shadow(0 0 12px rgba(255, 208, 107, 0.6)); animation: float 4.5s ease-out both; }
  @keyframes float { 0% { transform: scale(0.2); opacity: 0; } 16% { opacity: 1; } 55% { transform: translate(calc(var(--dx) * 0.7), calc(var(--up) * 0.75)) scale(1.1) rotate(-6deg); opacity: 1; } to { transform: translate(var(--dx), var(--up)) scale(1.2) rotate(7deg); opacity: 0; } }
  .play { position: absolute; translate: -50% 0; animation: rise 0.8s cubic-bezier(0.3, 1.4, 0.5, 1) both; }
  @keyframes rise { from { transform: translateY(120%); } }
</style>
