<script lang="ts">
  /** Plan 9: what was listened to and read, over a week, a month, a year or all of it. */
  import { dayOf, secsOf, sittingsOf, wholeParts, type Listed } from '../../core/stats/sums';
  import { isEbook } from '../../core/types';
  import { byBook, byDay, dayName, daysInRow, finishedIn, glanceOf, spanOf, within, type SpanKind } from '../allStats';
  import { bookStats, durationText, timesText } from '../bookStats';
  import MonthView from '../components/stats/MonthView.svelte';
  import BarsView from '../components/stats/BarsView.svelte';
  import CountRules from '../components/stats/CountRules.svelte';
  import CountSettings from '../components/stats/CountSettings.svelte';
  import HoursView from '../components/stats/HoursView.svelte';
  import CoverArt from '../components/CoverArt.svelte';
  import Icon from '../icons/Icon.svelte';
  import { keep, kept } from '../pageHistory';
  import { bookHash } from '../router';
  import { hiddenBooks, indexEntries, knownTitles, library, progressByBook, settings, shownLibrary } from '../stores/app';
  import { statistics } from '../stores/statistics';

  const KINDS: Array<[SpanKind, string]> = [['week', 'Week'], ['month', 'Month'], ['year', 'Year'], ['all', 'All']];
  const FEW = 5;

  let kind = $state<SpanKind>(kept('kind', 'week'));
  let back = $state(kept('back', 0));
  $effect(() => {
    keep('kind', kind);
    keep('back', back);
  });
  /** A bar or a day that is seen alone. */
  let only = $state<{ from: number; to: number; name: string } | null>(null);
  let isAll = $state(false);
  let sheet = $state<'rules' | 'settings' | null>(null);

  function show(next: SpanKind, ago = 0): void {
    [kind, back, only, isAll] = [next, ago, null, false];
  }
  function pick(part: { from: number; to: number; name: string }): void {
    only = only?.from === part.from ? null : { from: part.from, to: part.to, name: part.name };
    isAll = false;
  }

  const days = $derived(byDay($statistics?.lists.all ?? []));
  // With each change of the list: a page that stays open overnight goes on to the next day.
  const today = $derived.by(() => {
    void $statistics;
    return dayOf(Date.now() / 1000);
  });
  const first = $derived($statistics?.lists.all[0] ? dayOf($statistics.lists.all[0].at) : today);
  const span = $derived(spanOf(kind, back, today, first));
  const seen = $derived(only ?? span);
  const list = $derived(within(days, seen.from, seen.to));
  const [heard, read] = $derived([secsOf(list, 'L'), secsOf(list, 'R')]);
  const parts = $derived(heard + read > 0 ? wholeParts([(heard / (heard + read)) * 100, (read / (heard + read)) * 100]) : [0, 0]);
  const books = $derived(byBook(list, $hiddenBooks));
  const isOneDay = $derived(only !== null && only.from === only.to);
  const finished = $derived(finishedIn($statistics?.lists.finished ?? [], seen.from, seen.to));
  const shelf = $derived(finished.filter((id) => !$hiddenBooks.has(id)));
  const facts = $derived.by(() => {
    const { days: active, pages, pagesAnHour, heard: hours, speed } = glanceOf(list);
    const out: Array<[value: string, name: string]> = [
      [String(finished.length), 'finished'],
      [String(active), active === 1 ? 'active day' : 'active days'],
      [pages.toLocaleString('en'), pages === 1 ? 'page read' : 'pages read'],
      [pagesAnHour === null ? '–' : String(pagesAnHour), 'pages an hour'],
      [durationText(hours), `of audiobook heard${speed === null ? '' : `, at ${speed}×`}`],
    ];
    if ($settings.showDaysInRow) out.push([String(daysInRow(days, today)), 'days in a row, up to today']);
    return out;
  });

  const titleOf = (id: string): string => $library.books[id]?.title ?? $knownTitles[id]?.title ?? $statistics?.lists.books[id]?.title ?? 'A book that is gone';
  const isTall = (id: string): boolean => {
    const book = $library.books[id];
    return book ? isEbook(book) : $statistics?.lists.books[id]?.kind === 't';
  };
  function open(id: string): void {
    location.hash = bookHash(id, 'reading');
  }
  function wayOf(id: string): string {
    const book = $library.books[id];
    const share = book && $statistics ? bookStats($statistics, book, $indexEntries[id], $progressByBook[id])?.share : null;
    if (share) return `${share.guess ? 'about ' : ''}${share.listened}% listened`;
    return isTall(id) ? 'Ebook' : 'Audiobook';
  }
</script>

{#snippet split(of: Listed[])}{@render splitOf(secsOf(of, 'L'), secsOf(of, 'R'))}{/snippet}
{#snippet splitOf(l: number, r: number)}
  <span class="stat-split" role="img" aria-label={`Listened ${durationText(l)}, read ${durationText(r)}`}>
    {#if l > 0}<i class="heard" style:flex={l}></i>{/if}{#if r > 0}<i class="read" style:flex={r}></i>{/if}
  </span>
{/snippet}

<main class="stats-screen">
  <header class="stats-head">
    <h1>Statistics</h1>
    <button class="icon-btn" aria-label="How Bard counts" onclick={() => (sheet = 'rules')}><Icon name="info" size={20} /></button>
    <button class="icon-btn" aria-label="Statistics settings" onclick={() => (sheet = 'settings')}><Icon name="more" size={20} /></button>
  </header>

  {#if !$settings.countReading}
    <p class="notice">Bard isn’t counting now. <button class="link" onclick={() => (sheet = 'settings')}>Turn it on</button></p>
  {/if}

  {#if $statistics && $statistics.lists.all.length === 0 && $statistics.lists.finished.length === 0}
    <p class="stats-none">Nothing counted yet. Listen to a book or read a few pages, and it shows here.</p>
  {:else if $statistics}
    <div class="stats-kinds" role="group" aria-label="Time span">
      {#each KINDS as [id, name] (id)}<button aria-pressed={kind === id} onclick={() => show(id)}>{name}</button>{/each}
    </div>
    <div class="stats-when">
      <button class="icon-btn" aria-label="Earlier" disabled={!span.hasEarlier} onclick={() => show(kind, back + 1)}><Icon name="chevron-left" size={20} /></button>
      <p role="status">{span.name}</p>
      <button class="icon-btn" aria-label="Later" disabled={!span.hasLater} onclick={() => show(kind, back - 1)}><Icon name="chevron-right" size={20} /></button>
    </div>

    <div class="stats-columns">
      <div>
        <section aria-label="Time">
          <p class="stat-of">{only?.name ?? 'Reading and listening'}</p>
          <p class="stats-total">{durationText(heard + read)}</p>
          {@render split(list)}
          <div class="stats-two">
            {#each [['heard', 'Listened', heard, parts[0]], ['read', 'Read', read, parts[1]]] as [way, name, secs, share] (way)}
              <p><span><i class={['stat-key', way]}></i>{name}</span><b>{durationText(Number(secs))}</b><small>{share}% of the time</small></p>
            {/each}
          </div>
          {#if only}
            <p class="stats-only"><span>Showing only {only.name}</span><button onclick={() => (only = null)}>Show all</button></p>
          {/if}
          {#if kind === 'month'}
            <MonthView {span} {days} {today} chosen={only?.from ?? null} hidden={$hiddenBooks} {titleOf} {isTall} onPick={pick} />
          {:else}
            <BarsView parts={span.parts} {days} {today} chosen={only?.from ?? null} onPick={pick} />
          {/if}
          <p class="stat-note">{kind === 'month' ? 'Each day shows the book you spent most time with. Tap a day to see it alone.' : 'Tap a bar to see it alone.'}</p>
        </section>

        {#if isOneDay}
          <section aria-labelledby="stats-day">
            <h2 id="stats-day">That day</h2>
            <ul class="stat-days">
              {#each sittingsOf(list) as s (`${s.at} ${s.way} ${s.from}`)}
                <li>
                  <i class={['stat-key', s.way === 'L' ? 'heard' : 'read']}></i>
                  <span>{timesText(s.at, s.end)}<small>{s.way === 'L' ? 'Listened to' : 'Read'} {$hiddenBooks.has(s.book) ? 'a hidden book' : titleOf(s.book)}</small></span>
                  <span class="stat-took">{durationText(s.secs)}</span>
                </li>
              {:else}<li class="stats-nothing">Nothing read or listened to.</li>{/each}
            </ul>
          </section>
        {:else if list.length > 0}
          <section aria-labelledby="stats-hours"><h2 id="stats-hours">Time of day</h2>{#key seen}<HoursView {list} />{/key}</section>
        {/if}
      </div>

      <div>
        <section aria-labelledby="stats-books">
          <h2 id="stats-books">Books</h2>
          <ul class="stats-books">
            {#each isAll ? books : books.slice(0, FEW) as { id, list: of, secs } (id)}
              <li>
                {#if id !== null && $shownLibrary.books[id]}
                  <button onclick={() => open(id)}>{@render bookRow(id, of, secs)}</button>
                {:else}<div>{@render bookRow(id, of, secs)}</div>{/if}
              </li>
            {:else}<li class="stats-nothing">Nothing read or listened to.</li>{/each}
          </ul>
          {#if books.length > FEW}<button class="stat-all" onclick={() => (isAll = !isAll)}>{isAll ? 'Show fewer' : `Show all ${books.length}`}</button>{/if}
        </section>
        <section aria-labelledby="stats-glance">
          <h2 id="stats-glance">At a glance</h2>
          <ul class="stats-facts">{#each facts as [value, name], i (i)}<li><b>{value}</b><small>{name}</small></li>{/each}</ul>
        </section>
      </div>

      {#if shelf.length > 0 && kind !== 'week'}
        <section class="stats-finished" aria-labelledby="stats-done">
          <h2 id="stats-done">Finished</h2>
          <ul>
            {#each shelf as id (id)}
              <li>
                {#if $shownLibrary.books[id]}<button onclick={() => open(id)}>{@render finishedBook(id)}</button>
                {:else}<div>{@render finishedBook(id)}</div>{/if}
              </li>
            {/each}
          </ul>
        </section>
      {/if}
    </div>
  {/if}
</main>

{#snippet bookRow(id: string | null, of: Listed[], secs: number)}
  {#if id === null}<span class="row-cover stats-hidden"><Icon name="eye-off" size={18} /></span>
  {:else}<CoverArt bookId={id} title={titleOf(id)} ebook={isTall(id)} class="row-cover" />{/if}
  <span class="stats-book"><span>{id === null ? 'Hidden books' : titleOf(id)}</span>{@render split(of)}</span>
  <span class="stat-took">{durationText(secs)}</span>
{/snippet}
{#snippet finishedBook(id: string)}
  <CoverArt bookId={id} title={titleOf(id)} ebook={isTall(id)} class="stats-cover" />
  <b>{titleOf(id)}</b><small>{wayOf(id)}</small>
{/snippet}

<CountRules open={sheet === 'rules'} onClose={() => (sheet = null)} />
<CountSettings open={sheet === 'settings'} onClose={() => (sheet = null)} />
