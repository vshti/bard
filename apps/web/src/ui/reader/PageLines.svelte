<script lang="ts">
  /** Plan 4.3.1: what stands below the text while no bars show. A tap here is one on the page. */
  import type { Snippet } from 'svelte';
  import { readingPace, USUAL_PACE } from '../bookStats';
  import { statistics } from '../stores/statistics';
  import type { Look } from './look';

  let {
    bookId,
    look,
    note,
    pagesLeft,
    unitsLeft,
    page,
    pages,
    percent,
    exact,
    battery,
    back,
  }: {
    bookId: string;
    look: Look;
    /** Something to know now, such as that there is no connection. Comes before what was chosen. */
    note: string;
    pagesLeft: string;
    /** Characters to the end of the chapter. */
    unitsLeft: number;
    page: number;
    pages: number;
    percent: number;
    exact: number;
    /** 0 to 1; null: the browser doesn't tell. */
    battery: number | null;
    /** The way back, in place of the left side. */
    back?: Snippet;
  } = $props();

  /** The reader's own, once it is known. Looked up once: what is read meanwhile changes it little, and costs a reading of all of it. */
  let pace = $state(USUAL_PACE);
  $effect(() => {
    if (!look.timeLeft) return;
    const id = bookId;
    let stop: (() => void) | undefined;
    let isKnown = false;
    stop = statistics.subscribe((s) => {
      if (!s || isKnown) return;
      isKnown = true;
      pace = readingPace(s.lists.all, id);
      stop?.();
    });
    if (isKnown) stop();
    return stop;
  });

  let now = $state(new Date());
  $effect(() => {
    if (look.clock === 'off') return;
    now = new Date();
    let timer: ReturnType<typeof setTimeout>;
    const wait = (): void => {
      timer = setTimeout(() => {
        now = new Date();
        wait();
      }, 60_000 - (Date.now() % 60_000) + 50);
    };
    wait();
    return () => clearTimeout(timer);
  });

  const minutes = $derived(Math.ceil(unitsLeft / pace));
  const time = $derived(minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min left` : minutes > 0 ? `${minutes} min left` : '');
  const left = $derived(note || [look.pagesLeft && pagesLeft, look.timeLeft && time].filter(Boolean).join(' · '));
  const right = $derived(
    [
      look.battery && battery !== null && `Battery ${Math.round(battery * 100)}%`,
      look.clock !== 'off' && now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: look.clock === '12' }),
      look.progress === 'percent' ? `${percent}%` : look.progress === 'page' && page > 0 && `Page ${page} of ${pages}`,
    ].filter(Boolean).join(' · '),
  );
</script>

{#if back || left || right || look.bar}
  <div class="reader-line resting" style:font-size={`${look.lineSize}px`}>
    {#if back}{@render back()}{:else}<span style:opacity={note ? 1 : look.lineOpacity}>{left}</span>{/if}
    <span style:opacity={look.lineOpacity}>{right}</span>
    {#if look.bar}<div class="reader-thin" style:opacity={look.lineOpacity} role="progressbar" aria-label="Read" aria-valuenow={percent} aria-valuemin="0" aria-valuemax="100"><div style:width={`${exact}%`}></div></div>{/if}
  </div>
{/if}
