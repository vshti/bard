<script lang="ts">
  // Bard mode: the travelling stage. It rolls in, plays one play, and rolls on.
  import { onMount, untrack } from 'svelte';
  import Chibi from './Chibi.svelte';
  import Critter from './Critter.svelte';
  import Prop from './Prop.svelte';
  import Say from './Say.svelte';
  import type { Act } from './acts';
  import type { Beat, Play } from './plays';
  import type { World } from './worlds';

  let { play, world, width = 340, bare = false, still = false, onEnd = undefined }: { play: Play; world: World; width?: number; /** Without the wagon's wheels: it stands on a floor. */ bare?: boolean; still?: boolean; onEnd?: () => void } = $props();

  interface Actor { x: number; up: number; act: Act; say: string; flip: boolean; gone: boolean; walks: boolean; ms: number }
  // One play for one stage: another play comes on another stage.
  const { cast, beats, ends, set } = untrack(() => play);
  let actors = $state<Record<string, Actor>>(
    Object.fromEntries(Object.entries(cast).map(([name, p]) => [name, { x: p.x, up: p.up ?? 0, act: 'idle' as Act, say: '', flip: p.flip ?? false, gone: false, walks: false, ms: 0 }])),
  );
  let open = $state(false);
  let dark = $state(false);
  let fx = $state<{ name: NonNullable<Beat['fx']>; n: number } | null>(null);
  let leaving = $state(false);
  const high = $derived(width * 0.5);

  onMount(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const later = (ms: number, act: () => void): void => void timers.push(setTimeout(act, ms));
    if (still) {
      open = true;
      // One picture out of the middle, in place of the movement.
      for (const beat of beats.filter((b) => b.at < ends * 0.6)) apply(beat, () => {});
      for (const a of Object.values(actors)) a.walks = false;
      return;
    }
    const START = 1500;
    later(900, () => (open = true));
    for (const beat of beats) later(START + beat.at, () => apply(beat, later));
    later(START + ends, () => (open = false));
    later(START + ends + 900, () => (leaving = true));
    later(START + ends + 1900, () => onEnd?.());
    return () => timers.forEach(clearTimeout);
  });

  function apply(beat: Beat, later: (ms: number, act: () => void) => void): void {
    if (beat.fx === 'dark' || beat.fx === 'light') dark = beat.fx === 'dark';
    else if (beat.fx) fx = { name: beat.fx, n: (fx?.n ?? 0) + 1 };
    const a = beat.who ? actors[beat.who] : undefined;
    if (!a) return;
    if (beat.flip !== undefined) a.flip = beat.flip;
    if (beat.act) a.act = beat.act;
    if (beat.gone) a.gone = true;
    if (beat.x !== undefined || beat.up !== undefined) {
      const far = Math.max(Math.abs((beat.x ?? a.x) - a.x), Math.abs((beat.up ?? a.up) - a.up));
      a.ms = Math.min(1700, 260 + far * 22);
      a.walks = beat.x !== undefined;
      a.x = beat.x ?? a.x;
      a.up = beat.up ?? a.up;
      later(a.ms, () => (a.walks = false));
    }
    if (beat.say) {
      for (const other of Object.values(actors)) other.say = '';
      const said = beat.say;
      a.say = said;
      later(1500 + said.length * 28, () => { if (a.say === said) a.say = ''; });
    }
  }
  const MOODS: Partial<Record<Act, 'doze' | 'cheer' | 'gasp' | 'listen'>> = { sleep: 'doze', cheer: 'cheer', gasp: 'gasp', grand: 'cheer', fall: 'doze' };
  const lean = (x: number): number => Math.max(-1, Math.min(1, (50 - x) / 34));
</script>

<div class={['theatre', bare && 'bare', open && 'open', leaving && 'leaving', dark && 'dark', still && 'still']} style:width={`${width}px`} style:--h={`${high}px`} style:--drape={world.drape} style:--accent={world.accent} style:--near={world.near} aria-hidden="true">
  <div class="box">
    <div class="back" style:background={`radial-gradient(120% 90% at 50% 100%, ${world.glow}, ${world.night} 78%)`}></div>
    {#key fx?.n}<div class={['shaken', fx?.name === 'shake' && 'shake']}>
      {#each set as [name, x, up, size], i (i)}
        <span class={['piece', up > 20 && 'hung']} style:left={`${x}%`} style:bottom={`${10 + (up / 100) * high}px`} style:animation-delay={`${-i * 0.7}s`}>
          {#if up > 20}<i style:height={`${high}px`}></i>{/if}<Prop {name} size={(size / 340) * width} />
        </span>
      {/each}
    </div>{/key}
    {#each Object.entries(cast) as [name, p] (name)}
      {@render actor(actors[name]!, p)}
    {/each}
    {#key fx?.n}
      {#if fx?.name === 'flash'}<div class="flash"></div>
      {:else if fx?.name === 'rain'}{#each { length: 26 } as _, i}<b class="drop" style:left={`${(i * 41) % 100}%`} style:animation-delay={`${-(i % 7) * 0.13}s`}></b>{/each}
      {:else if fx?.name === 'hearts' || fx?.name === 'stars'}{#each { length: 7 } as _, i}<span class="rise" style:left={`${14 + i * 12}%`} style:animation-delay={`${(i % 4) * 0.18}s`}><Prop name={fx.name === 'hearts' ? 'heart' : 'moon'} size={20} /></span>{/each}{/if}
    {/key}
    <div class="shade"></div>
    <div class="drape left"></div><div class="drape right"></div>
    <div class="card"><b>{play.title}</b>{#if play.from}<span>from {play.from}</span>{/if}</div>
  </div>
  <div class="valance"></div>
  <div class="floor"></div>
  {#if !bare}<div class="wheel"></div><div class="wheel two"></div>{/if}
  <!-- Over the curtain, so that no word is cut off by the stage's edge. -->
  <div class="words">
    {#each Object.entries(cast) as [name, p] (name)}
      {#if actors[name]!.say}
        {#key actors[name]!.say}<span class="word" style:left={`${Math.min(94, Math.max(6, actors[name]!.x))}%`} style:bottom={`${Math.min(high * 0.78, 14 + (actors[name]!.up / 100) * high + high * 0.44 * Math.min(1.5, p.big ?? 1))}px`}><Say text={actors[name]!.say} small lean={lean(actors[name]!.x)} /></span>{/key}
      {/if}
    {/each}
  </div>
</div>

{#snippet actor(a: Actor, p: Play['cast'][string])}
  <span class={['actor', (a.gone || ((p.big ?? 1) < 0.1 && a.act === 'idle')) && 'gone']} style:left={`${a.x}%`} style:bottom={`${9 + (a.up / 100) * high}px`} style:transition-duration={`${a.ms}ms`}>
    {#if 'look' in p.who}<Chibi look={p.who.look} act={a.act} talking={a.say !== ''} walking={a.walks} flip={a.flip} size={high * 0.5 * (p.big ?? 1)} />
    {:else if 'kind' in p.who}<Critter kind={p.who.kind} hat={p.who.hat} hold={p.who.hold} mood={MOODS[a.act] ?? 'calm'} talking={a.say !== ''} walking={a.walks} flip={a.flip} size={high * 0.34 * ((p.big ?? 1) < 0.1 ? 1 : (p.big ?? 1))} />
    {:else}<Prop name={p.who.prop} size={high * 0.38 * (p.big ?? 1)} />{/if}
  </span>
{/snippet}

<style>
  .theatre { position: relative; height: calc(var(--h) + 28px); animation: roll-in 1.1s cubic-bezier(0.2, 0.8, 0.3, 1.1); }
  .theatre.leaving { transform: translateX(60px) rotate(2deg) scale(0.9); opacity: 0; transition: transform 0.9s ease-in, opacity 0.7s 0.2s; }
  .bare { height: calc(var(--h) + 8px); animation: none; }
  .bare.leaving { transform: none; }
  .still { animation: none; }
  .box { position: absolute; inset: 8px 8px 24px; overflow: hidden; border-radius: 10px 10px 3px 3px; }
  .bare .box { inset: 8px 8px 6px; }
  .back, .shade, .flash { position: absolute; inset: 0; }
  .shade { background: rgba(8, 8, 30, 0.5); opacity: 0; transition: opacity 0.7s; pointer-events: none; }
  .dark .shade { opacity: 1; }
  .flash { background: #fff; animation: flash 0.5s ease-out forwards; }
  .piece { position: absolute; translate: -50% 0; line-height: 0; }
  .piece:not(.hung) { opacity: 0.62; }
  .hung { transform-origin: 50% -100px; animation: hang 3.4s ease-in-out infinite alternate; }
  .hung i { position: absolute; left: 50%; bottom: 88%; width: 1px; background: #ffd98a; opacity: 0.5; }
  .actor { position: absolute; translate: -50% 0; line-height: 0; transition: left 0s ease-in-out, bottom 0s ease-in-out, scale 0.3s; }
  .actor.gone { opacity: 0; scale: 0.2; }
  .words { position: absolute; inset: 0 8px 24px; pointer-events: none; }
  .bare .words { bottom: 6px; }
  .word { position: absolute; width: 0; }
  .drape { position: absolute; top: 0; bottom: 0; width: 51%; background: repeating-linear-gradient(90deg, rgba(0, 0, 0, 0.3) 0 4px, transparent 9px 14px, rgba(255, 255, 255, 0.09) 18px, rgba(0, 0, 0, 0.3) 24px), var(--drape); border-bottom: 3px solid var(--accent); transition: width 0.85s cubic-bezier(0.5, 0, 0.2, 1); }
  .drape.left { left: 0; }
  .drape.right { right: 0; }
  .open .drape { width: 7%; }
  .card { position: absolute; inset: 0; display: grid; place-content: center; gap: 2px; padding: 0 16%; color: #fff3da; font: 600 16px/1.15 Georgia, 'Times New Roman', serif; text-align: center; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.7); transition: opacity 0.4s; }
  .card span { font-size: 12px; font-weight: 400; font-style: italic; }
  .open .card { opacity: 0; }
  .still .card { inset: auto 0 6px; opacity: 1; font-size: 12px; }
  .valance { position: absolute; inset: 0 0 auto; height: 20px; border-radius: 10px 10px 0 0; background: radial-gradient(circle at 50% 2px, var(--drape) 13px, var(--accent) 13.5px 15px, transparent 15.5px) 0 0 / 26px 20px repeat-x; filter: brightness(1.15); }
  .floor { position: absolute; left: 0; right: 0; bottom: 14px; height: 12px; border-radius: 3px; background: linear-gradient(#b0774a, #7a4a32); box-shadow: 0 2px 0 #4a2a20; }
  .bare .floor { bottom: 0; height: 9px; }
  .wheel { position: absolute; left: 12%; bottom: 0; width: 22px; height: 22px; border-radius: 50%; border: 3px solid #4a2a20; background: conic-gradient(#b0774a 0 8%, #4a2a20 0 25%, #b0774a 0 33%, #4a2a20 0 50%, #b0774a 0 58%, #4a2a20 0 75%, #b0774a 0 83%, #4a2a20 0); animation: wheel 1.1s cubic-bezier(0.2, 0.8, 0.3, 1.1); }
  .wheel.two { left: auto; right: 12%; }
  .drop { position: absolute; top: -14%; width: 1.5px; height: 14px; background: #bfe9ff; opacity: 0.7; animation: drop 0.7s linear infinite; }
  .rise { position: absolute; bottom: 12%; opacity: 0; animation: rise 1.9s ease-out forwards; }
  .shaken { position: absolute; inset: 0; }
  .shake { animation: shake 0.45s linear; }
  @keyframes roll-in { from { transform: translateX(110%) rotate(3deg); opacity: 0; } }
  @keyframes wheel { from { transform: rotate(560deg); } }
  @keyframes hang { from { transform: rotate(-3deg); } to { transform: rotate(3deg); } }
  @keyframes flash { 0%, 30% { opacity: 0.9; } 15% { opacity: 0.2; } 100% { opacity: 0; } }
  @keyframes drop { to { transform: translate(-10px, 230px); } }
  @keyframes rise { 15% { opacity: 1; } to { opacity: 0; transform: translateY(-120px) rotate(14deg); } }
  @keyframes shake { 20%, 60% { transform: translate(-4px, 2px); } 40%, 80% { transform: translate(4px, -2px); } }
</style>
