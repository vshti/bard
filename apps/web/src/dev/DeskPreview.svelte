<script lang="ts">
  /** Demo only: bard mode's small player on a drawn desktop, to look at without a Windows PC. The words are from "Alice". */
  import { onMount } from 'svelte';
  import DeskBard from '../ui/bard/DeskBard.svelte';
  import { WORLDS } from '../ui/bard/worlds';
  import type { TrayAsk, TrayNow } from '../platform/types';

  let { onLeave }: { onLeave: () => void } = $props();

  const LINES = [
    'Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do.',
    'And what is the use of a book, thought Alice, without pictures or conversations?',
    'Suddenly a White Rabbit with pink eyes ran close by her.',
    'Oh dear! Oh dear! I shall be late!',
    'The Rabbit actually took a watch out of its waistcoat-pocket, and looked at it, and then hurried on.',
    'Down, down, down. Would the fall never come to an end?',
    'She found herself in a long, low hall, which was lit up by a row of lamps hanging from the roof.',
    'There were doors all round the hall, but they were all locked.',
  ];
  let world = $state(1);
  let words = $state(true);
  let at = $state(131_000);
  let playing = $state(true);
  let sleep = $state<TrayNow['sleep']>(null);
  let spot = $state({ x: 0, y: 0 });
  onMount(() => {
    const timer = setInterval(() => playing && (at = (at + 500) % 1_360_000), 500);
    return () => clearInterval(timer);
  });
  const index = $derived(Math.floor(at / 6000) % LINES.length);
  const now = $derived<TrayNow>({
    bookId: 'alice', title: 'Alice in Wonderland', chapter: 'Down the Rabbit-Hole', cover: null, startMs: 0, endMs: 1_360_000, bookMs: at, playing, locked: false,
    skipBackMs: 15_000, skipForwardMs: 30_000, sleep, sleepRemainingMs: sleep?.kind === 'minutes' ? sleep.minutes * 60_000 : null, bard: WORLDS[world]!.id,
    lines: words ? { index, before: '', now: LINES[index]!, after: '', part: (at % 6000) / 6000 } : null,
  });
  function ask(a: TrayAsk): void {
    if (a.do === 'toggle') playing = !playing;
    else if (a.do === 'back') at = Math.max(0, at - 15_000);
    else if (a.do === 'forward') at += 30_000;
    else if (a.do === 'seek') at = a.bookMs;
    else if (a.do === 'sleep') sleep = a.timer;
  }
  function follow(): void {
    const move = (e: PointerEvent): void => void (spot = { x: spot.x + e.movementX, y: spot.y + e.movementY });
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), { once: true });
  }
</script>

<div class="desk">
  <div class="doc"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
  <div class="tools">
    <button onclick={onLeave}>Back to Bard</button>
    <label>World <select bind:value={world}>{#each WORLDS as w, i (w.id)}<option value={i}>{w.id}</option>{/each}</select></label>
    <label><input type="checkbox" bind:checked={words} /> A book with its words</label>
  </div>
  <div class="window" style:transform={`translate(${spot.x}px, ${spot.y}px)`}><DeskBard {now} {ask} onWindow={(act) => (act === 'drag' ? follow() : onLeave())} onOpen={onLeave} /></div>
  <div class="bar"><b></b><b></b><b></b><b></b><span>9:41 PM</span></div>
</div>

<style>
  .desk { position: fixed; inset: 0; z-index: 1000; overflow: hidden; background: radial-gradient(70% 60% at 30% 78%, #6fb1f0, transparent), radial-gradient(60% 70% at 78% 60%, #2459c9, transparent), #123a86; }
  .doc { position: absolute; left: 6%; top: 12%; width: min(560px, 74vw); height: 58%; padding: 54px 36px; border-radius: 10px; background: #f7f8fb; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.4); }
  .doc i { display: block; height: 9px; margin-bottom: 17px; border-radius: 4px; background: #d5dae4; }
  .doc i:nth-child(3n) { width: 62%; }
  .tools { position: absolute; left: 12px; top: 10px; display: flex; flex-wrap: wrap; gap: 6px 14px; color: #fff; font-size: 13px; }
  .tools button { min-height: 34px; padding: 0 12px; border-radius: 9px; background: rgba(0, 0, 0, 0.35); color: #fff; }
  .tools { align-items: center; }
  .tools select { color: #fff; background: #123a86; }
  .window { position: absolute; right: 14px; bottom: 54px; width: 320px; height: 390px; }
  .bar { position: absolute; inset: auto 0 0; display: flex; gap: 12px; align-items: center; justify-content: center; height: 46px; background: rgba(22, 30, 48, 0.88); color: #fff; font-size: 12px; }
  .bar b { width: 24px; height: 24px; border-radius: 6px; background: #5b8def; }
  .bar b:nth-child(2) { background: #f2b84b; }
  .bar b:nth-child(3) { background: #7fd18b; }
  .bar b:nth-child(4) { background: #e8506e; }
  .bar span { position: absolute; right: 14px; }
</style>
