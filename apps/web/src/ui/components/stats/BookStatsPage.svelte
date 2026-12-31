<script lang="ts">
  /** Plan 9: all that Bard counted of one book, in place of its details. */
  import { sittingsOf, secsOf, type Sitting } from '../../../core/stats/sums';
  import { isEbook, type Book } from '../../../core/types';
  import { dayText, durationText, pagesAnHour, paceOf, speedOf, switchesOf, times, timesText, usualChapter, whereText, type BookStats, type Mark } from '../../bookStats';
  import { pastTimes } from '../../readAgain';
  import { getAppContext, readingsBefore } from '../../stores/app';
  import { statistics } from '../../stores/statistics';
  import CoverArt from '../CoverArt.svelte';
  import GapNote from './GapNote.svelte';
  import HoursView from './HoursView.svelte';
  import ShareView from './ShareView.svelte';

  let { book, stats, marks, onDeleted }: { book: Book; stats: BookStats; marks: Mark[]; onDeleted: () => void } = $props();

  const FEW = 5;
  let isAll = $state(false);
  let failed = $state(false);

  const { share, list } = $derived(stats);
  const sittings = $derived(sittingsOf(list).reverse());
  const heardPace = $derived(paceOf(list, 'L'));
  const readPace = $derived(paceOf(list, 'R'));
  const paces = $derived([['Listening', 'heard', heardPace], ['Reading', 'read', readPace]].filter(([, , pace]) => pace) as Array<[name: string, kind: string, pace: number]>);
  const slowest = $derived(Math.min(...paces.map(([, , pace]) => pace)));
  const chapter = $derived(usualChapter(marks, stats.length));
  const left = $derived(share && !stats.isFinished ? share.length - share.reached : 0);
  const since = $derived.by(() => {
    const [first, last] = [list[0], list.at(-1)];
    if (!first || !last) return stats.isFinished ? 'Finished' : `Now at ${Math.floor(stats.place)}%`;
    if (!stats.isFinished) return `Since ${dayText(first.at)}, now at ${Math.floor(stats.place)}%`;
    const [a, z] = [dayText(first.at), dayText(last.at)];
    return a === z ? a : `${a} to ${z}`;
  });
  const before = $derived(pastTimes($readingsBefore.books[book.id]?.past, ($statistics?.lists.all ?? []).filter((s) => s.book === book.id)));
  /** Of rounds that ended with a reset. */
  const secsReset = $derived(stats.secsBefore - before.reduce((sum, b) => sum + b.secs, 0));
  const facts = $derived.by(() => {
    const [pages, speed] = [pagesAnHour(list), speedOf(list)];
    const out: Array<[string, string]> = [];
    if (share) out.push(['Listened', durationText(secsOf(list, 'L'))], ['Read', durationText(secsOf(list, 'R'))], ['Together', durationText(stats.secs)]);
    else if (stats.days > 0) out.push(['Per day with it', durationText(stats.secs / stats.days)]);
    out.push(['Days with this book', stats.days.toLocaleString('en')]);
    if (share) {
      out.push(['Switched between the two', times(switchesOf(list), 'time')]);
      if (share.both >= 1) out.push(['Went through both ways', `${Math.round(share.both)}% of the book`]);
      if (share.none > 0) out.push([share.guess ? 'Not gone through' : share.unseen < 1 ? 'Skipped' : 'Skipped or not counted', `${Math.round((share.none * share.reached) / share.length)}% of the book`]);
    }
    if (pages !== null) out.push(['Pages an hour', pages.toLocaleString('en')]);
    if (speed !== null) out.push(['Usual speed', `${speed}×`]);
    if (secsReset >= 1) out.push(['Before you reset it', durationText(secsReset)]);
    return out;
  });
  const minutes = (units: number, pace: number): string => `about ${durationText(units / pace)}`;

  function whereOf(s: Sitting): string {
    const where = whereText(s.from, s.to, marks, stats.length);
    return !where ? '' : marks.length > 0 ? `: ${where}` : ` ${where}`;
  }

  async function remove(): Promise<void> {
    if (!window.confirm(`Delete what Bard counted of ${book.title}, on all your devices? Your place in the book stays.`)) return;
    failed = false;
    try {
      await getAppContext()!.services.deleteStatistics(book.id);
      onDeleted();
    } catch {
      failed = true;
    }
  }
</script>

<div class="stat-book">
  <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
  <div><h2 tabindex="-1">{book.title}</h2><p>{since}</p></div>
</div>

{#if share && (list.length > 0 || share.guess)}
  <ShareView {stats} {share} {marks} />
{:else if !share}
  <div class="stat-big one"><p><b>{durationText(stats.secs)}</b><span><i class={['stat-key', stats.way === 'L' ? 'heard' : 'read']}></i>{stats.way === 'L' ? 'listened' : 'read'}</span></p></div>
{/if}
{#if share && (share.guess || share.skipped + share.unseen >= 1)}
  {#key book.id}<GapNote bookId={book.id} {share} />{/key}
{/if}

{#if list.length > 0 || stats.secsBefore > 0}
  <section class="details-part"><h3>Time</h3>
    <dl class="stat-facts">{#each facts as [name, value] (name)}<dt>{name}</dt><dd>{value}</dd>{/each}</dl>
  </section>
{/if}

{#if before.length > 0}
  <section class="details-part"><h3>Times before</h3>
    <dl class="stat-facts">{#each before as { days, secs }, i (i)}<dt>{days}</dt><dd>{secs > 0 ? durationText(secs) : 'Not counted'}</dd>{/each}</dl>
  </section>
{/if}

{#if share && chapter && paces.length > 0}
  <section class="details-part"><h3>A chapter takes you</h3>
    {#each paces as [name, kind, pace] (name)}
      <p class="stat-pace"><span>{name}</span><span>{minutes(chapter, pace)}</span></p>
      <div class="stat-split thin" aria-hidden="true"><i class={kind} style:width={`${(slowest / pace) * 100}%`}></i></div>
    {/each}
    {#if left > 0}<p class="stat-note">Still to come: {paces.map(([name, , pace]) => `${minutes(left, pace)} ${name.toLowerCase()}`).join(' or ')}.</p>{/if}
  </section>
{/if}

{#if list.length > 0}
  <section class="details-part"><h3>Time of day</h3><HoursView {list} /></section>
  <section class="details-part"><h3>Day by day</h3>
    <ul class="stat-days">
      {#each isAll ? sittings : sittings.slice(0, FEW) as s (`${s.at} ${s.way} ${s.from}`)}
        <li><i class={['stat-key', s.way === 'L' ? 'heard' : 'read']}></i><span>{s.way === 'L' ? 'Listened' : 'Read'}{whereOf(s)}<small>{dayText(s.at)}, {timesText(s.at, s.end)}</small></span><span class="stat-took">{durationText(s.secs)}</span></li>
      {/each}
    </ul>
    {#if sittings.length > FEW}<button class="stat-all" onclick={() => (isAll = !isAll)}>{isAll ? 'Show fewer' : `Show all ${sittings.length}`}</button>{/if}
  </section>
{/if}

{#if list.length > 0 || stats.secsBefore > 0 || share?.guess}
  <button class="stat-delete" onclick={() => void remove()}>Delete this book’s statistics</button>
{/if}
{#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
