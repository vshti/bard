<script lang="ts">
  /**
   * Bard mode: the street behind the screens and the crowd on the bars. It only looks at the app: it lies over it, takes
   * no room and no focus, and is silent for screen readers. In a book it is gone, and in the player `Stage.svelte` plays.
   */
  import './bard.css';
  import { onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import type { Route } from '../router';
  import { playerLayer, reducedMotion } from '../playerLayer';
  import { controllerState, indexEntries, progressByBook } from '../stores/app';
  import { isWide } from '../stores/layout';
  import Chibi from './Chibi.svelte';
  import Critter from './Critter.svelte';
  import District from './District.svelte';
  import Say from './Say.svelte';
  import Theatre from './Theatre.svelte';
  import { listenersAt, nextAct, type Act } from './acts';
  import { bookWorld } from './mode';
  import { playFor, type Play } from './plays';
  import { pageAway, placeOf, worldAt, type Someone, WORLDS } from './worlds';

  let { route, page }: { route: Route; page: string } = $props();

  const still = reducedMotion();
  const { phase } = playerLayer;
  const home = bookWorld();
  const st = $derived($controllerState);
  const playing = $derived(st?.playing ?? false);
  const inBook = $derived(route.name === 'read');
  const inPlayer = $derived($phase === 'open');
  /** Nobody can see the street: nothing on it moves. */
  let away = $state(false);
  const quiet = $derived(away || inBook || inPlayer);
  const most = $derived($isWide ? 8 : 4);

  // ---- the street -------------------------------------------------------------

  /** Where on the street the window is. Whole numbers, and it never ends (`worldAt`). */
  let place = $state(untrack(() => placeOf(get(home)) + pageAway(page)));
  let from = $state(untrack(() => place));
  const world = $derived(worldAt(place));
  const wanted = $derived(placeOf($home) + (inPlayer ? 0 : pageAway(page)));
  const districts = $derived(Array.from({ length: Math.abs(place - from) + 4 }, (_, i) => Math.min(place, from) - 1 + i));
  let settled: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const to = wanted;
    untrack(() => {
      // The shorter way round.
      const all = WORLDS.length;
      const step = ((((to - place) % all) + all + all / 2) % all) - all / 2;
      if (step === 0) return;
      from = place;
      place += step;
      clearTimeout(settled);
      settled = setTimeout(() => (from = place), 1500);
    });
  });

  // The page takes the world's colours, all but the player's and a book's own.
  $effect(() => {
    const { style, classList } = document.documentElement;
    classList.add('bard-mode');
    const colours = { '--bg': world.night, '--surface': world.surface, '--surface-solid': `color-mix(in srgb, ${world.surface} 92%, white)`, '--tint-accent': world.accent, '--bard-near': world.near, '--bard-lit': world.lit };
    for (const [name, value] of Object.entries(colours)) style.setProperty(name, value);
    return () => {
      classList.remove('bard-mode');
      for (const name of Object.keys(colours)) style.removeProperty(name);
    };
  });

  // ---- the ground: the top edge of whatever bar is there -------------------------

  let ground = $state({ y: 700, left: 0, right: 1000 });
  let tab = $state<{ x: number; y: number; rail: boolean } | null>(null);
  function measure(): void {
    const bar = document.querySelector('.under-bars :is(.pbar, .mini)') ?? document.querySelector('.tabbar');
    const box = bar?.getBoundingClientRect();
    const shown = box && box.height > 0;
    const rail = document.querySelector('.sidebar')?.getBoundingClientRect();
    const next = { y: shown ? box.top : window.innerHeight, left: shown ? box.left : (rail?.width ?? 0), right: shown ? box.right : window.innerWidth };
    if (next.y !== ground.y || next.left !== ground.left || next.right !== ground.right) ground = next;
    const active = [...document.querySelectorAll<HTMLElement>('.nav-item.active, .tab.active')].map((el) => el.getBoundingClientRect()).find((r) => r.width > 0);
    const at = active && !alone ? { x: active.left + active.width / 2 + ($isWide ? 15 : 17), y: active.top + ($isWide ? 13 : 9), rail: $isWide } : null;
    if (at?.x !== tab?.x || at?.y !== tab?.y) tab = at;
  }
  const alone = $derived(page === 'setup' || page === 'guide');

  // ---- the people on it -----------------------------------------------------------

  interface Mover {
    id: number;
    role: 'bard' | 'listener' | 'passer';
    who: Someone;
    x: number;
    ms: number;
    walking: boolean;
    flip: boolean;
    size: number;
    say: string;
    lift: number;
  }
  let nextId = 1;
  let movers = $state<Mover[]>([]);
  let act = $state<Act>('idle');
  let turn = 0;
  let playedMs = 0;
  /** The timer ran out, or is running: it is late. */
  let sleepy = $state(false);
  let stage = $state<{ play: Play; id: number } | null>(null);
  let plays = Math.floor(Math.random() * 12);
  let nextPlay = 6;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  function later(ms: number, then: () => void): void {
    const t = setTimeout(() => (timers.delete(t), then()), ms);
    timers.add(t);
  }
  const any = <T,>(of: readonly T[]): T => of[Math.floor(Math.random() * of.length)]!;
  const between = (a: number, b: number): number => a + Math.random() * (b - a);
  const bardHome = $derived(ground.left + ($isWide ? 96 : 40));

  /** Most are from here; some came along the street from another time. */
  const passer = (): Someone => any((Math.random() < 0.6 ? world : any(WORLDS)).folk);

  function walk(m: Mover, x: number, speed: number, then?: () => void): void {
    const from = m.x;
    m.flip = x < from;
    m.ms = still ? 0 : (Math.abs(x - from) / speed) * 1000;
    m.walking = !still && Math.abs(x - from) > 3;
    m.x = x;
    later(m.ms + 30, () => {
      if (m.x !== x) return;
      m.walking = false;
      then?.();
    });
  }

  function enter(role: Mover['role'], who: Someone, size: number, x: number): Mover {
    movers.push({ id: nextId++, role, who, x, ms: 0, walking: false, flip: false, size, say: '', lift: role === 'passer' ? between(-3, 2) : 0 });
    return movers[movers.length - 1]!;
  }
  const drop = (m: Mover): void => void (movers = movers.filter((o) => o.id !== m.id));

  function pass(): void {
    const right = Math.random() < 0.5;
    const [a, b] = [ground.left - 60, ground.right + 60];
    const m = enter('passer', passer(), $isWide ? between(50, 60) : 42, right ? a : b);
    // Begins where it stands: only then does it walk.
    later(40, () => walk(m, right ? b : a, between(46, 92), () => drop(m)));
  }

  /** Beside the bard, in the order they came. */
  const seat = (i: number): number => bardHome + ($isWide ? 74 : 50) + i * ($isWide ? 50 : 38);

  function crowd(): void {
    const seated = movers.filter((m) => m.role === 'listener');
    const want = playing ? listenersAt(playedMs, most) : 0;
    if (seated.length < want) {
      const m = enter('listener', passer(), $isWide ? 50 : 40, ground.right + 50);
      const i = seated.length;
      later(40, () => walk(m, seat(i), 170));
    } else if (seated.length > want && Math.random() < 0.35) {
      const m = seated.at(-1)!;
      m.role = 'passer';
      walk(m, ground.right + 70, 80, () => drop(m));
    }
  }

  function chat(): void {
    const seen = movers.filter((m) => m.role !== 'bard' && m.x > ground.left + 30 && m.x < ground.right - 30 && m.say === '');
    if (seen.length > 0) speak(any(seen), any(world.says));
  }
  function speak(m: Mover, text: string): void {
    for (const o of movers) o.say = '';
    m.say = text;
    later(2600, () => m.say === text && (m.say = ''));
  }

  const theBard = (): Mover | undefined => movers.find((m) => m.role === 'bard');
  function stroll(): void {
    const m = theBard();
    if (!m || m.walking) return;
    const x = between(ground.left + 60, Math.min(ground.right - 60, ground.left + 900));
    act = 'idle';
    walk(m, x, 74, () => (act = any(['strum', 'idle', 'bow'] as const)));
  }

  /** The heart of the street: once a second something may begin. */
  let beat = 0;
  function live(): void {
    measure();
    if (quiet || alone) return;
    beat++;
    crowd();
    const passing = movers.filter((m) => m.role === 'passer').length;
    if (passing < ($isWide ? 6 : 3) && Math.random() < ($isWide ? 0.55 : 0.4)) pass();
    if (beat % 5 === 0) chat();
    if (beat % 11 === 4) flyer = { id: nextId++, kind: any(FLYERS[world.id] ?? ['book']), y: between(8, 34), left: Math.random() < 0.5 };
    if (beat % 6 === 2) peekSomewhere();
    if (playing) {
      playedMs += 1000;
      if (beat % 5 === 1) act = sleepy ? 'strum' : nextAct(turn++);
      const m = theBard();
      if (m && !m.walking && Math.abs(m.x - bardHome) > 4) walk(m, bardHome, 200);
    } else if (sleepy) act = 'sleep';
    else if (beat % 9 === 3) stroll();
    if (!stage && beat >= nextPlay && ground.y > 420) stage = { play: playFor(world.id, plays++), id: nextId++ };
  }

  $effect(() => {
    const on = playing;
    untrack(() => {
      if (on) {
        sleepy = (st?.sleepRemainingMs ?? null) !== null;
        act = 'strum';
        turn = 1;
      } else {
        // The pause that the timer made: good night.
        if (!sleepy) act = 'idle';
        const seated = movers.filter((m) => m.role === 'listener');
        if (seated.length > 0 && !sleepy) speak(any(seated), any(['And then?', 'Don’t stop there!', 'More, more!', 'What happened next?']));
      }
    });
  });
  $effect(() => {
    if (playing && st?.sleepRemainingMs != null) sleepy = true;
  });

  // ---- between two pages ---------------------------------------------------------

  const SWEEPS = { ancient: 'page', fantasy: 'flock', sea: 'tide', gaslight: 'curtain', haunted: 'iris', noir: 'iris', today: 'page', future: 'flock' } as const;
  let sweep = $state<{ id: number; kind: (typeof SWEEPS)[keyof typeof SWEEPS] } | null>(null);
  let before: string | null = null;
  $effect(() => {
    const now = page;
    untrack(() => {
      const was = before;
      before = now;
      if (was === null || was === now) return;
      peek = null;
      // The address of the player and of a book is a layer: the page under it stays, and so there is nothing to turn.
      if (still || inBook || $phase !== 'closed') return;
      const id = nextId++;
      sweep = { id, kind: SWEEPS[worldAt(wanted).id] };
      later(760, () => sweep?.id === id && (sweep = null));
      later(30, measure);
    });
  });

  // ---- what answers a hand ---------------------------------------------------------

  interface Spark { id: number; x: number; y: number; dx: number; dy: number; what: string; turn: number }
  let sparks = $state<Spark[]>([]);
  const GLYPHS = ['a', '&', 'e', 'g', 'Q', '?', 'once', 'R', 'note', 'note', 'star', 'star'];
  function pressed(e: PointerEvent): void {
    if (inBook || still || !(e.target as Element | null)?.closest?.('button, a, label, select, [role="button"]')) return;
    const fresh = Array.from({ length: 7 }, (_, i): Spark => {
      const angle = (i / 7) * Math.PI * 2 + Math.random();
      return { id: nextId++, x: e.clientX, y: e.clientY, dx: Math.cos(angle) * between(26, 62), dy: Math.sin(angle) * between(22, 50) - 26, what: any(GLYPHS), turn: between(-70, 70) };
    });
    sparks.push(...fresh);
    later(800, () => (sparks = sparks.filter((s) => !fresh.some((f) => f.id === s.id))));
  }

  /** All eyes follow the pointer. */
  let root = $state<HTMLElement | null>(null);
  let looks = 0;
  function moved(e: PointerEvent): void {
    if (quiet || looks) return;
    looks = requestAnimationFrame(() => {
      looks = 0;
      const m = theBard();
      const dx = e.clientX - (m?.x ?? 0);
      const dy = e.clientY - ground.y + 60;
      const far = Math.max(1, Math.hypot(dx, dy));
      root?.style.setProperty('--lx', (dx / far).toFixed(2));
      root?.style.setProperty('--ly', (dy / far).toFixed(2));
    });
  }

  function poke(e: MouseEvent, m: Mover): void {
    // Whoever stands before a button lets the click through.
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((el) => !root?.contains(el));
    const button = under?.closest<HTMLElement>('button, a, label, input, select');
    if (button) return button.click();
    if (m.role === 'bard') {
      const was = act;
      act = any(['cheer', 'bow', 'grand', 'spooky'] as const);
      speak(m, any(['Once upon a time…', 'Requests? Anyone?', 'This next one is true.', 'I know 1,001 more.', 'Mind the lyre!']));
      later(2400, () => (act = playing ? 'strum' : was === 'sleep' ? 'sleep' : 'idle'));
    } else {
      m.lift = -34;
      later(180, () => (m.lift = 0));
      speak(m, any(world.says));
    }
  }

  // ---- somebody behind a cover -------------------------------------------------------

  let peek = $state<{ id: number; x: number; y: number; who: Someone; size: number } | null>(null);
  let gone: ReturnType<typeof setTimeout> | undefined;
  function peekOver(el: Element, ms: number): void {
    const box = el.getBoundingClientRect();
    if (box.width < 40 || box.top < 74 || box.top > ground.y - 30 || box.left < ground.left - 10 || box.right > window.innerWidth) return;
    const size = Math.min(52, box.width * 0.5);
    const id = nextId++;
    peek = { id, x: box.left + between(6, Math.max(7, box.width - size - 6)), y: box.top, who: any(world.folk.filter((f) => 'kind' in f)), size };
    clearTimeout(gone);
    gone = setTimeout(() => peek?.id === id && (peek = null), ms);
  }
  const covers = (): Element[] => [...document.querySelectorAll('.under :is(.tile .cover, .hero-cover)')];
  function peekSomewhere(): void {
    if (peek || document.querySelector('[role="dialog"]')) return;
    const all = covers().filter((el) => {
      const { top, left, right } = el.getBoundingClientRect();
      return top > 74 && top < ground.y - 60 && left > 0 && right < window.innerWidth;
    });
    if (all.length > 0) peekOver(any(all), 3600);
  }
  let hovered: Element | null = null;
  function over(e: PointerEvent): void {
    if (e.pointerType !== 'mouse' || quiet || still) return;
    const cover = (e.target as Element | null)?.closest?.('.tile')?.querySelector('.cover') ?? null;
    if (cover === hovered) return;
    hovered = cover;
    if (cover) peekOver(cover, 5000);
  }
  let searching = $state(false);
  function focused(e: FocusEvent): void {
    const field = (e.target as Element | null)?.closest?.('#library-search');
    if (!field || e.type !== 'focusin') return;
    const box = field.getBoundingClientRect();
    const id = nextId++;
    searching = true;
    peek = { id, x: box.right - 70, y: box.top, who: { kind: 'owl', hat: 'deerstalker', hold: 'glass' }, size: 50 };
    clearTimeout(gone);
    gone = setTimeout(() => ((peek = peek?.id === id ? null : peek), (searching = false)), 3400);
  }

  // ---- what happens in the book ----------------------------------------------------------

  let news = $state<{ id: number; text: string } | null>(null);
  let lastChapter: { bookId: string; index: number; since: number } | null = null;
  $effect(() => {
    const [bookId, index] = [st?.bookId ?? null, st?.chapterIndex ?? 0];
    untrack(() => {
      const was = lastChapter;
      lastChapter = bookId ? { bookId, index, since: was?.bookId === bookId ? was.since : Date.now() } : null;
      // Just opened, a book still goes to its place.
      if (!bookId || was?.bookId !== bookId || was.index === index || Date.now() - was.since < 3000 || inBook) return;
      const title = $indexEntries[bookId]?.chapters[index]?.title;
      const id = nextId++;
      news = { id, text: title || `Chapter ${index + 1}` };
      later(3600, () => news?.id === id && (news = null));
    });
  });

  let party = $state(0);
  let wasFinished: { id: string | null; on: boolean } = { id: null, on: true };
  $effect(() => {
    const id = st?.bookId ?? null;
    const on = (id && $progressByBook[id]?.finished) || false;
    untrack(() => {
      const begins = wasFinished.id === id && !wasFinished.on && on;
      wasFinished = { id, on };
      if (!begins) return;
      const n = ++party;
      act = 'cheer';
      later(6000, () => party === n && ((party = 0), (act = 'bow')));
    });
  });

  // ---- the runner on the line of the chapter ---------------------------------------------------

  let runner = $state<{ x: number; y: number } | null>(null);
  function follow(): void {
    const line = inPlayer ? document.querySelector<HTMLInputElement>('.player .cp-slider') : document.querySelector<HTMLInputElement>('.pbar-scrub input');
    const small = document.querySelector<HTMLElement>('.mini-bar');
    if (inBook || still || document.querySelector('[role="dialog"], .popover') || (inPlayer && line?.closest('.ctl-hidden'))) return void (runner = null);
    if (line) {
      const box = line.getBoundingClientRect();
      const part = (Number(line.value) - Number(line.min)) / Math.max(1, Number(line.max) - Number(line.min));
      runner = { x: box.left + 6 + part * (box.width - 12), y: box.top + box.height / 2 - 4 };
    } else if (small && !inPlayer && st && st.totalMs > 0) {
      const box = small.getBoundingClientRect();
      runner = { x: box.left + Math.min(1, st.bookMs / st.totalMs) * box.width, y: box.top + 1 };
    } else runner = null;
  }
  $effect(() => {
    void [st, inPlayer, inBook, $isWide, ground];
    const frame = requestAnimationFrame(() => untrack(follow));
    return () => cancelAnimationFrame(frame);
  });

  // ---- in the air -----------------------------------------------------------------------------------

  type Flyer = 'book' | 'plane' | 'rocket' | 'gull' | 'balloon' | 'broom' | 'dragon' | 'saucer';
  const FLYERS: Partial<Record<string, Flyer[]>> = { ancient: ['gull', 'book'], fantasy: ['dragon', 'book', 'broom'], sea: ['gull', 'book'], gaslight: ['balloon', 'book'], haunted: ['broom', 'book'], noir: ['plane', 'gull'], today: ['plane', 'book', 'gull'], future: ['rocket', 'saucer', 'book'] };
  let flyer = $state<{ id: number; kind: Flyer; y: number; left: boolean } | null>(null);

  onMount(() => {
    measure();
    const m = enter('bard', { look: WORLDS[0]!.bard }, $isWide ? 104 : 72, bardHome);
    m.x = bardHome;
    // Somebody is about already.
    if (!still) for (let i = 0; i < ($isWide ? 4 : 2); i++) {
      const p = enter('passer', passer(), $isWide ? 54 : 42, between(ground.left + 180, ground.right));
      const right = Math.random() < 0.5;
      later(60, () => walk(p, right ? ground.right + 60 : ground.left - 60, between(46, 80), () => drop(p)));
    }
    const seen = (): void => void (away = document.visibilityState === 'hidden');
    seen();
    const pulse = setInterval(live, 1000);
    const scrolled = (): void => void (peek && !searching && (peek = null));
    const drags = (): void => void requestAnimationFrame(follow);
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('pointerdown', pressed, true);
    window.addEventListener('pointermove', moved, { passive: true });
    window.addEventListener('pointerover', over, { passive: true });
    window.addEventListener('focusin', focused);
    window.addEventListener('scroll', scrolled, { capture: true, passive: true });
    window.addEventListener('input', drags, true);
    window.addEventListener('resize', measure);
    return () => {
      clearInterval(pulse);
      clearTimeout(settled);
      clearTimeout(gone);
      timers.forEach(clearTimeout);
      cancelAnimationFrame(looks);
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('pointerdown', pressed, true);
      window.removeEventListener('pointermove', moved);
      window.removeEventListener('pointerover', over);
      window.removeEventListener('focusin', focused);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('input', drags, true);
      window.removeEventListener('resize', measure);
    };
  });

  const moodOf = (m: Mover) => (party ? 'cheer' : m.role === 'passer' ? 'calm' : sleepy ? 'doze' : act === 'spooky' || act === 'gasp' ? 'gasp' : act === 'cheer' ? 'cheer' : 'listen');
  const theatreWidth = $derived($isWide ? 330 : Math.min(260, ground.right - ground.left - 90));
  const tempo = $derived(Math.max(0.6, Math.min(2.4, st?.speed ?? 1)));
  const lean = (x: number): number => (x < ground.left + 90 ? 0.8 : x > ground.right - 90 ? -0.8 : 0);
</script>

<!-- Behind everything: the sky, the weather, and the street. -->
<div class={['bard-live street', quiet && 'bard-still', still && 'fixed', (inBook || alone) && 'gone']} aria-hidden="true">
  <div class="glow" style:background={`radial-gradient(90% 100% at 50% 100%, ${world.glow}, transparent 74%)`}></div>
  {#each { length: 22 } as _, i}<i class={['bit', world.weather]} style:left={`${(i * 47 + 9) % 100}%`} style:--n={i % 7} style:--d={`${-((i * 13) % 17)}s`}></i>{/each}
  <div class="panorama" style:transform={`translateX(calc(${-place * 1200}px + 50vw - 600px))`} style:height={`${window.innerHeight - ground.y + 236}px`}>
    {#each districts as n (n)}<div class="piece" style:left={`${n * 1200}px`}><District world={worldAt(n)} /></div>{/each}
  </div>
</div>

{#if !inBook && !alone}
  <div class={['bard-live front', quiet && 'bard-still', inPlayer && 'hidden']} bind:this={root} style:--tempo={tempo} aria-hidden="true">
    {#if flyer && !still}
      {#key flyer.id}<span class={['flyer', flyer.left && 'left']} style:top={`${flyer.y}%`}>{@render flying(flyer.kind)}</span>{/key}
    {/if}
    {#if peek}
      {#key peek.id}<span class="peek" style:left={`${peek.x}px`} style:top={`${peek.y - peek.size * 1.5}px`} style:height={`${peek.size * 1.5}px`}><span class="up">{#if 'kind' in peek.who}<Critter kind={peek.who.kind} hat={peek.who.hat} hold={peek.who.hold} size={peek.size} />{/if}</span></span>{/key}
    {/if}
    <div class="ground" style:top={`${ground.y}px`}>
      {#if stage}
        {#key stage.id}<div class="wagon" style:right={`${window.innerWidth - ground.right + ($isWide ? 40 : 6)}px`}><Theatre play={stage.play} {world} {still} width={theatreWidth} onEnd={() => ((stage = null), (nextPlay = beat + ($isWide ? 12 : 26)))} /></div>{/key}
      {/if}
      {#each movers as m (m.id)}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <span class={['mover', m.role]} style:transform={`translateX(${m.x}px)`} style:transition-duration={`${m.ms}ms`}>
          <span class="body" style:transform={`translate(-50%, ${m.lift}px)`} onclick={(e) => poke(e, m)}>
            {#if m.role === 'bard'}<Chibi look={world.bard} {act} talking={playing && act !== 'strum' && act !== 'sleep'} walking={m.walking} flip={m.flip} size={m.size} />
            {:else if 'look' in m.who}<Chibi look={m.who.look} act={party || (m.role === 'listener' && act === 'cheer') ? 'cheer' : 'idle'} walking={m.walking} talking={m.say !== ''} flip={m.flip || (m.role === 'listener' && !m.walking)} size={m.size * 1.3} />
            {:else}<Critter kind={m.who.kind} hat={m.who.hat} hold={m.who.hold} mood={m.walking ? 'calm' : moodOf(m)} walking={m.walking} talking={m.say !== ''} flip={m.flip || (m.role === 'listener' && !m.walking)} size={m.size} />{/if}
            {#if m.role === 'bard' && playing}<span class="notes">{#each { length: 4 } as _, i}<i style:--i={i}>{@render note()}</i>{/each}</span>{/if}
            {#if m.role === 'bard' && act === 'sleep'}<span class="zs"><i>z</i><i>z</i><i>z</i></span>{/if}
            {#if m.say}{#key m.say}<Say text={m.say} small lean={lean(m.x)} />{/key}{/if}
          </span>
        </span>
      {/each}
    </div>
  </div>

  <div class={['bard-live over', away && 'bard-still']} aria-hidden="true">
    {#if tab && !still && !inPlayer}<span class={['bird', playing && 'sings']} style:transform={`translate(${tab.x}px, ${tab.y}px)`}>{@render bird()}</span>{/if}
    {#if runner && st?.bookId}<span class={['runner', playing && 'runs']} style:transform={`translate(${runner.x}px, ${runner.y}px)`}><span class="body"><Critter kind={(world.folk.find((f) => 'kind' in f && f.kind !== 'ghost' && f.kind !== 'bat') as { kind: 'cat' }).kind} walking={playing} size={$isWide ? 21 : 17} /></span></span>{/if}
    {#each sparks as s (s.id)}<span class="spark" style:left={`${s.x}px`} style:top={`${s.y}px`} style:--dx={`${s.dx}px`} style:--dy={`${s.dy}px`} style:--turn={`${s.turn}deg`}>{#if s.what === 'note'}{@render note()}{:else if s.what === 'star'}<svg viewBox="-10 -10 20 20" width="13" height="13"><path d="M0 -9 L2.6 -3 L9 -2.6 L4 1.6 L5.8 8 L0 4.4 L-5.8 8 L-4 1.6 L-9 -2.6 L-2.6 -3Z" fill="currentColor" /></svg>{:else}{s.what}{/if}</span>{/each}
    {#if news}{#key news.id}<div class="crier"><span class="herald"><Critter kind="mouse" hat="feather" size={42} talking /></span><span class="scroll"><span>{news.text}</span></span></div>{/key}{/if}
    {#if party}{#each { length: 46 } as _, i}<i class="paper" style:left={`${(i * 29) % 100}%`} style:--n={i % 9} style:background={['#ffd06b', '#e8506e', '#7df9ff', '#9fd36a', '#fff3da'][i % 5]}></i>{/each}{/if}
    {#if sweep}
      {#key sweep.id}
        <div class={['sweep', sweep.kind]} style:--night={world.night} style:--drape={world.drape} style:--edge={world.accent} style:--mid={world.surface}>
          {#if sweep.kind === 'curtain'}<div class="half"><span class="tug"><Critter kind="mouse" hat="tophat" walking size={64} flip /></span></div><div class="half r"><span class="tug"><Critter kind="rabbit" hat="tophat" walking size={64} /></span></div>
          {:else if sweep.kind === 'flock'}{#each { length: 40 } as _, i}<i style:--c={i % 8} style:--r={Math.floor(i / 8)} style:--k={(i * 37) % 13}></i>{/each}
          {:else if sweep.kind === 'iris'}<div class="hole"></div>
          {:else}<div class="leaf"><span class="tug"><Chibi look={world.bard} act="grand" walking flip size={$isWide ? 150 : 104} /></span></div>{/if}
        </div>
      {/key}
    {/if}
  </div>
{/if}

{#snippet note()}<svg viewBox="0 0 20 20" width="15" height="15"><path d="M7 15.5 a3 2.4 0 1 1 -2 -2.3 V3.6 L16 1.6 V13 a3 2.4 0 1 1 -2 -2.3 V6 L7 7.3Z" fill="currentColor" /></svg>{/snippet}
{#snippet bird()}
  <svg viewBox="-14 -20 28 24" width="21" height="18"><g stroke="#2b1b34" stroke-width="1.6" stroke-linejoin="round"><path d="M-6 -4 L-14 -7 L-12 -2Z" fill="#e9a65a" /><path d="M-9 -6 C-9 -16 6 -18 8 -9 C9 -1 -2 2 -9 -6Z" fill="#ffd06b" /><path class="flap" d="M-5 -8 C-2 -11 3 -9 3 -5 C0 -2 -4 -4 -5 -8Z" fill="#e9a65a" /><path d="M7 -11 L13 -9 L7.5 -7Z" fill="#ff8a3d" /></g><circle cx="4" cy="-10.5" r="1.4" fill="#2b1b34" /></svg>
{/snippet}
{#snippet flying(kind: Flyer)}
  {#if kind === 'dragon'}<span class="bob"><Critter kind="dragon" hold="letter" size={58} /></span>
  {:else}
    <svg class="bob" viewBox="-40 -40 80 80" width="70" height="70"><g stroke="#2b1b34" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round">
      {#if kind === 'book'}<path class="flap" d="M0 0 C-10 -8 -26 -8 -34 -2 V14 C-26 8 -10 8 0 16Z" fill="#fff3da" /><path class="flap r" d="M0 0 C10 -8 26 -8 34 -2 V14 C26 8 10 8 0 16Z" fill="#fff3da" /><path d="M0 0 V16" stroke-width="4" />
      {:else if kind === 'plane'}<path d="M-34 4 L34 -14 L4 16 L-4 6Z M-4 6 L34 -14 M-4 6 L-6 20 L4 16" fill="#fff3da" />
      {:else if kind === 'gull'}<path class="flap" d="M0 4 C-8 -10 -24 -12 -34 -4 C-22 -4 -12 2 -4 10Z" fill="#dfe6f2" /><path class="flap r" d="M0 4 C8 -10 24 -12 34 -4 C22 -4 12 2 4 10Z" fill="#dfe6f2" /><ellipse cx="0" cy="8" rx="12" ry="6" fill="#dfe6f2" /><path d="M12 6 L20 9 L12 11Z" fill="#ff9b3d" />
      {:else if kind === 'balloon'}<path d="M-20 -12 C-20 -42 20 -42 20 -12 C18 0 8 8 6 12 H-6 C-8 8 -18 0 -20 -12Z" fill="#d9485f" /><path d="M-7 -33 C-12 -20 -8 0 -4 12 M7 -33 C12 -20 8 0 4 12" fill="none" stroke="#ffd06b" /><rect x="-8" y="18" width="16" height="12" rx="2" fill="#a9754c" /><path d="M-5 12 L-7 18 M5 12 L7 18" />
      {:else if kind === 'broom'}<path d="M-30 14 L24 4" stroke-width="5" /><path d="M-38 20 L-22 8 L-24 18Z" fill="#ffd06b" /><path d="M-6 8 C-10 -8 10 -10 12 6Z" fill="#5a3f8f" /><circle cx="6" cy="-10" r="9" fill="#9fd36a" /><path d="M-6 -14 L14 -20 L2 -36Z" fill="#4b3a78" />
      {:else if kind === 'rocket'}<g transform="rotate(66)"><path class="flame" d="M-6 20 L0 38 L6 20Z" fill="#ff8a3d" /><path d="M0 -32 C14 -18 12 6 9 20 H-9 C-12 6 -14 -18 0 -32Z" fill="#eef3fa" /><path d="M-10 6 L-20 24 L-8 20Z M10 6 L20 24 L8 20Z" fill="#ff5fa2" /><circle cy="-10" r="5" fill="#7df9ff" /></g>
      {:else}<path d="M-14 0 C-12 -18 12 -18 14 0Z" fill="#7df9ff" opacity=".9" /><ellipse cy="4" rx="32" ry="9" fill="#a98bff" /><circle class="blink-light" cx="-16" cy="5" r="2.6" fill="#ffd06b" /><circle class="blink-light" cy="7" r="2.6" fill="#ffd06b" /><circle class="blink-light" cx="16" cy="5" r="2.6" fill="#ffd06b" />{/if}
    </g></svg>
  {/if}
{/snippet}

<style>
  .street, .front, .over { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
  .street { z-index: -1; background: var(--bg); transition: background-color 0.7s; }
  .street.gone { display: none; }
  .front { z-index: 10; overflow: visible; }
  .front.hidden { visibility: hidden; }
  .over { z-index: 14; }
  .glow { position: absolute; inset: auto 0 0; height: 62vh; opacity: 0.6; }
  .panorama { position: absolute; left: 0; bottom: 0; transition: transform 1.25s cubic-bezier(0.6, 0, 0.2, 1); }
  .fixed .panorama { transition: none; }
  .piece { position: absolute; top: 0; }

  /* ---- weather */
  .bit { position: absolute; top: -4%; width: 5px; height: 5px; border-radius: 50%; background: #fff; opacity: 0.4; }
  .rain { width: 1.4px; height: 26px; border-radius: 1px; background: #a9c9e8; opacity: 0.32; animation: fall 0.9s linear infinite; animation-delay: calc(var(--n) * -0.13s); }
  .snow { animation: drift 11s linear infinite; animation-delay: var(--d); }
  .leaves { width: 9px; height: 6px; border-radius: 0 80% 0 80%; background: #ffab5a; animation: drift 12s linear infinite; animation-delay: var(--d); }
  .petals { width: 7px; height: 5px; border-radius: 80% 0 80% 20%; background: #ffb3a0; animation: drift 14s linear infinite; animation-delay: var(--d); }
  .bubbles { top: auto; bottom: -4%; width: calc(5px + var(--n) * 2px); height: calc(5px + var(--n) * 2px); border: 1px solid #a8e6f5; background: none; animation: climb 13s linear infinite; animation-delay: var(--d); }
  .fireflies { top: calc(42% + var(--n) * 7%); background: #ffe58a; box-shadow: 0 0 9px 3px rgba(255, 220, 120, 0.55); animation: firefly 7s ease-in-out infinite; animation-delay: var(--d); }
  .mist { top: auto; bottom: calc(6% + var(--n) * 2%); width: 340px; height: 34px; border-radius: 50%; background: radial-gradient(closest-side, rgba(200, 190, 255, 0.24), transparent); animation: mist 24s linear infinite; animation-delay: var(--d); }
  .stars { top: calc(var(--n) * 9%); width: 3px; height: 3px; opacity: 0.7; animation: twinkle 3.4s ease-in-out infinite; animation-delay: var(--d); }
  @keyframes fall { to { transform: translate(-8vh, 112vh); } }
  @keyframes drift { 25% { transform: translate(28px, 28vh) rotate(120deg); } 50% { transform: translate(-22px, 56vh) rotate(210deg); } 75% { transform: translate(30px, 84vh) rotate(330deg); } to { transform: translate(-10px, 112vh) rotate(480deg); } }
  @keyframes climb { 50% { transform: translate(18px, -56vh); } to { transform: translate(-12px, -112vh); } }
  @keyframes firefly { 0%, 100% { opacity: 0; transform: none; } 30% { opacity: 0.9; } 50% { transform: translate(46px, -38px); opacity: 0.25; } 72% { opacity: 0.9; transform: translate(12px, -64px); } }
  @keyframes mist { from { transform: translateX(-60vw); } to { transform: translateX(70vw); } }
  @keyframes twinkle { 50% { opacity: 0.12; } }

  /* ---- the crowd */
  .ground { position: absolute; left: 0; right: 0; height: 0; }
  .mover { position: absolute; bottom: -5px; left: 0; transition: transform 0s linear; }
  .mover .body { position: absolute; bottom: 0; transition: transform 0.18s ease-out; pointer-events: auto; cursor: pointer; }
  .mover.bard { z-index: 2; }
  .mover.listener { z-index: 1; }
  .wagon { position: absolute; bottom: -4px; }
  .notes { position: absolute; left: 74%; bottom: 58%; color: var(--bard-lit); }
  .notes i { position: absolute; animation: note calc(2.6s / var(--tempo, 1)) linear infinite; animation-delay: calc(var(--i) * -0.65s / var(--tempo, 1)); }
  .zs { position: absolute; left: 74%; bottom: 84%; font: italic 700 17px Georgia, serif; color: #cfe0ff; }
  .zs i { position: absolute; animation: note 3.3s linear infinite; }
  .zs i:nth-child(2) { animation-delay: -1.1s; }
  .zs i:nth-child(3) { animation-delay: -2.2s; }
  @keyframes note { 0% { transform: scale(0.4); opacity: 0; } 18% { opacity: 1; } 60% { opacity: 0.9; } to { transform: translate(34px, -74px) rotate(24deg) scale(1.15); opacity: 0; } }

  .bird { position: absolute; left: 0; top: 0; transition: transform 0.75s cubic-bezier(0.4, -0.35, 0.4, 1.25); }
  .bird svg { position: absolute; translate: -50% -100%; animation: hop 2.8s infinite; }
  .bird .flap { transform-box: fill-box; transform-origin: 20% 30%; animation: flap 2.8s infinite; }
  .bird.sings svg { animation-duration: 1.1s; }
  @keyframes hop { 0%, 78%, 90%, 100% { transform: none; } 84% { transform: translateY(-5px); } }
  @keyframes flap { 0%, 76%, 92%, 100% { transform: none; } 80%, 88% { transform: rotate(-50deg); } 84% { transform: rotate(10deg); } }

  .peek { position: absolute; overflow: hidden; }
  .peek .up { display: block; animation: peek 0.6s cubic-bezier(0.3, 1.5, 0.5, 1) both; }
  @keyframes peek { from { transform: translateY(100%); } to { transform: translateY(26%); } }

  .flyer { position: absolute; left: -90px; animation: fly 13s linear forwards; }
  .flyer.left { left: calc(100% + 20px); animation-name: fly-left; }
  .flyer :global(.bob) { display: block; animation: bob 1.5s ease-in-out infinite alternate; }
  .flyer .flap { transform-box: fill-box; transform-origin: 100% 60%; animation: wing 0.32s ease-in-out infinite alternate; }
  .flyer .flap.r { transform-origin: 0 60%; animation-name: wing-r; }
  @keyframes fly { to { transform: translateX(calc(100vw + 200px)); } }
  @keyframes fly-left { from { transform: scaleX(-1); } to { transform: translateX(calc(-100vw - 200px)) scaleX(-1); } }
  @keyframes bob { from { transform: translateY(-9px) rotate(-3deg); } to { transform: translateY(9px) rotate(3deg); } }
  @keyframes wing { from { transform: rotate(26deg); } to { transform: rotate(-26deg); } }
  @keyframes wing-r { from { transform: rotate(-26deg); } to { transform: rotate(26deg); } }

  /* ---- over the app */
  .runner { position: absolute; left: 0; top: 0; transition: transform 0.35s linear; }
  .runner .body { position: absolute; translate: -50% -100%; }
  .spark { position: absolute; color: var(--bard-lit, #ffd06b); font: italic 700 15px Georgia, serif; line-height: 1; animation: spark 0.78s cubic-bezier(0.1, 0.7, 0.4, 1) forwards; }
  @keyframes spark { from { transform: translate(-50%, -50%) scale(0.3); } 60% { opacity: 1; } to { transform: translate(calc(-50% + var(--dx)), calc(-50% + var(--dy))) rotate(var(--turn)) scale(1.1); opacity: 0; } }

  .crier { position: absolute; top: calc(8px + env(safe-area-inset-top, 0px)); left: 50%; display: flex; align-items: end; translate: -50% 0; animation: crier 3.6s cubic-bezier(0.3, 1.3, 0.5, 1) both; }
  .scroll { max-width: min(62vw, 420px); margin-left: -4px; padding: 9px 18px; border-inline: 5px solid #c99a5b; border-radius: 4px; background: #fff3da; color: #3a2430; font: 600 15px/1.25 Georgia, serif; overflow: hidden; animation: unroll 3.6s ease-in-out both; }
  .scroll span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @keyframes crier { 0%, 100% { transform: translateY(-130%); } 10%, 90% { transform: none; } }
  @keyframes unroll { 0%, 10% { clip-path: inset(0 100% 0 0); } 26%, 100% { clip-path: inset(0); } }

  .paper { position: absolute; top: -3%; width: 9px; height: 15px; border-radius: 2px; animation: paper calc(2.4s + var(--n) * 0.26s) linear calc(var(--n) * 0.17s) infinite; }
  @keyframes paper { 50% { transform: translate(34px, 52vh) rotate(400deg) rotateX(180deg); } to { transform: translate(-20px, 108vh) rotate(760deg) rotateX(540deg); } }

  /* ---- from one page to another. The new one is there already, and can be used. */
  .sweep { position: absolute; inset: 0; overflow: hidden; }
  .leaf { position: absolute; inset: 0 -40px 0 0; background: linear-gradient(90deg, var(--mid) 82%, color-mix(in srgb, var(--mid) 70%, white) 95%, var(--edge) 99%, #fff3da); border-radius: 0 0 60px 0; animation: leaf 0.72s cubic-bezier(0.5, 0, 0.7, 0.5) forwards; }
  .tide .leaf { border-radius: 0 46% 54% 0 / 0 52% 48% 0; inset: 0 -14% 0 0; }
  .leaf .tug { position: absolute; right: -36px; bottom: 6%; }
  .tide .leaf .tug { bottom: 44%; right: -60px; }
  @keyframes leaf { to { transform: translateX(-125%) skewX(6deg); } }
  .half { position: absolute; inset: 0 49.8% 0 0; background: repeating-linear-gradient(90deg, rgba(0, 0, 0, 0.32) 0 8px, transparent 22px 34px, rgba(255, 255, 255, 0.1) 44px, rgba(0, 0, 0, 0.32) 60px), var(--drape); border-bottom: 10px solid var(--edge); animation: half 0.72s cubic-bezier(0.6, 0, 0.6, 1) forwards; }
  .half.r { inset: 0 0 0 49.8%; animation-name: half-r; }
  .half .tug { position: absolute; right: -10px; bottom: 5%; }
  .half.r .tug { right: auto; left: -10px; }
  @keyframes half { to { transform: translateX(-112%); } }
  @keyframes half-r { to { transform: translateX(112%); } }
  .flock i { position: absolute; left: calc(var(--c) * 12.5%); top: calc(var(--r) * 20%); width: 12.6%; height: 20.2%; background: var(--mid); outline: 1px solid color-mix(in srgb, var(--mid) 86%, white); animation: leaf-off 0.5s cubic-bezier(0.4, 0, 0.7, 0.4) calc(var(--k) * 14ms) both; }
  @keyframes leaf-off { 40% { background: #fff3da; opacity: 0.8; } to { transform: translate(calc(60px + var(--k) * 12px), -130px) rotate(calc(-30deg + var(--k) * 16deg)) rotateY(80deg) scale(0.3); background: #fff3da; opacity: 0; } }
  .hole { position: absolute; left: 50%; top: 50%; width: 10px; height: 10px; margin: -5px; border-radius: 50%; box-shadow: 0 0 0 200vmax var(--night), inset 0 0 0 1px var(--edge); animation: hole 0.7s cubic-bezier(0.6, 0, 0.7, 0.4) forwards; }
  @keyframes hole { 26% { width: 150px; height: 150px; margin: -75px; } to { width: 170vmax; height: 170vmax; margin: -85vmax; } }

  /* ---- the app itself */
  :global(html.bard-mode:not(:has(.player-open)) .under-bars :is(.pbar, .mini)) { border-top: 5px solid; border-image: linear-gradient(#c08a5a, #8a5a3c 60%, #5f3a28) 1; }
  :global(html.bard-mode .under-bars .mini) { border-radius: 4px 4px var(--radius) var(--radius); }
  :global(html.bard-mode .content) { padding-bottom: calc(260px + env(safe-area-inset-bottom, 0px)); }
  :global(html.bard-mode :is(.logo, .nav-item.active, .tab.active)) { color: var(--tint-accent); }
  :global(html.bard-mode :is(.shelf-head .section-head, .hero-title, .settings-screen h1, .downloads-screen h1)) { font-family: Georgia, 'Times New Roman', serif; }
  :global(html.bard-mode :is(.shelf-head .section-head)) { font-size: 20px; }
  /* A plank under the covers of each shelf. */
  :global(html.bard-mode .shelf-row) { background: linear-gradient(#c08a5a, #8a5a3c 55%, #5f3a28) 0 calc(4px + var(--high)) / 100% 9px no-repeat; }
  :global(html.bard-mode .shelf-row > .tile) { gap: 17px; }
  :global(html.bard-mode .shelf-row .cover) { border-radius: 5px 5px 0 0; box-shadow: 3px 0 0 -1px rgba(255, 243, 218, 0.5), 7px -3px 16px rgba(0, 0, 0, 0.4); }
  @media (hover: hover) and (prefers-reduced-motion: no-preference) {
    :global(html.bard-mode .tile .cover) { transition: transform 0.28s cubic-bezier(0.3, 1.9, 0.5, 1); transform-origin: 50% 100%; }
    :global(html.bard-mode .tile:hover .cover) { transform: translateY(-5px) rotate(-2.4deg); }
    :global(html.bard-mode .nav-item:hover .icon) { animation: wiggle 0.42s ease-in-out; }
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(html.bard-mode :is(button, a.button):active:not(:disabled) > .icon) { transform: scale(0.78) rotate(-12deg); }
    :global(html.bard-mode :is(.popover, .sheet:not(.side)) .icon) { transition: transform 0.2s cubic-bezier(0.3, 1.9, 0.5, 1); }
  }
  @keyframes -global-wiggle { 25% { transform: rotate(-14deg); } 60% { transform: rotate(12deg); } }
</style>
