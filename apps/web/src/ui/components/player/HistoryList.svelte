<script lang="ts">
  // What was listened to and read lately in the open book, on every device, with a way to both ends of each stretch.
  // It comes from what the statistics count anyway.
  import { get } from 'svelte/store';
  import { isEbook } from '../../../core/types';
  import type { Narration } from '../../../core/reading/narration';
  import { historyOf, placeOfUnit, type Past } from '../../../core/stats/history';
  import { roundOf } from '../../../core/stats/marks';
  import type { FilePlace } from '../../../core/sync/place';
  import { dayText, durationText, timesText } from '../../bookStats';
  import { controllerState, formatClock, getAppContext, indexEntries, library, progressByBook, settings } from '../../stores/app';
  import { statistics } from '../../stores/statistics';

  /** So long before its end a stretch is taken up again. */
  const BEFORE_END_SECS = 3;

  const ctx = getAppContext();
  // Primitives and rare changes only: the controller tells of its state at every tick.
  const bookId = $derived($controllerState?.bookId ?? null);
  const book = $derived(bookId ? $library.books[bookId] : undefined);
  const chapters = $derived(bookId ? ($indexEntries[bookId]?.chapters ?? []) : []);
  const totalMs = $derived($controllerState?.totalMs ?? 0);
  const names = $derived(new Map(Object.values($progressByBook).map((r) => [r.deviceId, r.deviceName?.trim()])));

  let settled = $state(false);
  let narration = $state.raw<Narration | null>(null);
  let failed = $state(false);
  $effect(() => {
    void ctx?.stats.settle().finally(() => (settled = true));
  });
  $effect(() => {
    narration = null;
    failed = false;
    const id = bookId;
    if (!ctx || !id || !book || !isEbook(book)) return;
    void ctx.reading.narrationOf(id).then(
      (n) => id === get(controllerState)?.bookId && (narration = n),
      () => id === get(controllerState)?.bookId && (failed = true),
    );
  });

  interface Row extends Past {
    start: { ms: number; place: FilePlace };
    stop: { ms: number; place: FilePlace };
  }
  const rows = $derived.by((): Row[] | null => {
    if (!ctx || !book || !settled || !$statistics || (isEbook(book) && !narration)) return null;
    const { controller } = ctx;
    const since = roundOf($statistics.marks, book.id) / 1000;
    const list = $statistics.lists.all.filter((s) => s.at >= since);
    const spot = (unit: number): Row['start'] => {
      if (!narration) {
        // The book may have become shorter, and going to its very end would finish it.
        const ms = Math.max(0, Math.min(unit, totalMs / 1000 - BEFORE_END_SECS)) * 1000;
        return { ms, place: controller.placeAt(ms) };
      }
      const place = placeOfUnit(narration, unit);
      return { ms: controller.msOf(place), place };
    };
    return historyOf(list, book.id, narration ? 't' : 'a').map((p) => ({ ...p, start: spot(p.from), stop: spot(Math.max(p.from, p.to - (narration ? 1 : BEFORE_END_SECS))) }));
  });

  function dayOf(at: number): string {
    const [day, today] = [new Date(at * 1000), new Date()].map((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) as [number, number];
    const ago = Math.round((today - day) / 86_400_000);
    return ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : dayText(at);
  }
  function aboutOf(p: Row): string {
    const chapter = chapters.filter((c) => c.startMs <= p.start.ms).at(-1)?.title;
    const device = p.device === ctx?.device.id ? '' : `on ${names.get(p.device) || 'another device'}`;
    return [`${p.way === 'L' ? 'Listened' : 'Read'} ${durationText(p.secs)}`, chapter, device].filter(Boolean).join(' · ');
  }
  const go = (place: FilePlace): void => void ctx?.jumps.by(() => ctx.controller.seekPlace(place));
</script>

{#if !$settings.countReading}
  <p class="notice">History needs “Count my reading and listening”, which is off. You can turn it on in Statistics, under ⋮.</p>
{/if}
{#if rows?.length === 0}
  {#if $settings.countReading}<p class="notice">Nothing yet. What you listen to and read in this book shows here.</p>{/if}
{:else if rows}
  <ul class="bm-list">
    {#each rows as p (`${p.at} ${p.way} ${p.device} ${p.from}`)}
      <li class="past">
        <p class="past-when">{dayOf(p.at)}, {timesText(p.at, p.end)}</p>
        <p class="past-what">{aboutOf(p)}</p>
        <div class="past-ways">
          <button aria-label={`Go to where this began, ${formatClock(p.start.ms)}`} onclick={() => go(p.start.place)}>Start {formatClock(p.start.ms)}</button>
          <button aria-label={`Go to where this ended, ${formatClock(p.stop.ms)}`} onclick={() => go(p.stop.place)}>End {formatClock(p.stop.ms)}</button>
        </div>
      </li>
    {/each}
  </ul>
{:else if failed}
  <p class="notice">Bard couldn't read this book's narration, so it can't show where you were. Try again when you are online.</p>
{:else}
  <p class="notice" role="status">Loading…</p>
{/if}
