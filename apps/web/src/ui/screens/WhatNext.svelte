<script lang="ts">
  /**
   * "What next?": the listener says how long it may take and how it should feel, and Bard picks from their own books:
   * one that stands out, and two others. Nothing of it leaves the device.
   */
  import { onDestroy, onMount, tick } from 'svelte';
  import { get } from 'svelte/store';
  import type { Link } from '../../app/hardcover';
  import { isEbook, type Book } from '../../core/types';
  import { bookBackdrop } from '../bookBackdrop.svelte';
  import { saidOf } from '../bookFacts';
  import { speedOf, times } from '../bookStats';
  import BookMenu from '../components/BookMenu.svelte';
  import CoverArt from '../components/CoverArt.svelte';
  import PlayerMenu from '../components/PlayerMenu.svelte';
  import { secsFor, usualDay } from '../finishDay';
  import Icon from '../icons/Icon.svelte';
  import { formatLength } from '../libraryView';
  import { keep, kept } from '../pageHistory';
  import { growFrom } from '../playerLayer';
  import { bookHash } from '../router';
  import { downloadedIds, getAppContext, indexEntries, library, libraryStatus, openAndShow, countedProgress, readingsBefore, shownLibrary, upNextBooks } from '../stores/app';
  import { bookTags } from '../stores/bookTags';
  import { goBack } from '../stores/layout';
  import { statistics } from '../stores/statistics';
  import { ANYTHING, candidates, choices, picks, reasonOf, SPANS, type Candidate, type Wanted, type Way } from '../whatNext';

  const WAYS: Record<Way, string> = { listen: 'Listen', read: 'Read' };
  const SHOWN = 3;
  const today = new Date().toDateString();
  const now = Date.now();

  let want = $state.raw<Wanted>(kept('wanted', ANYTHING));
  /** How many were passed over. */
  let from = $state(kept('from', 0));
  function choose(change: Partial<Wanted>): void {
    want = { ...want, ...change };
    from = 0;
    keep('wanted', want);
    keep('from', 0);
  }
  const toggleMood = (tag: string): void => {
    const rest = want.moods.filter((m) => m.toLowerCase() !== tag.toLowerCase());
    choose({ moods: rest.length < want.moods.length ? rest : [...rest, tag] });
  };
  const isChosen = (tag: string): boolean => want.moods.some((m) => m.toLowerCase() === tag.toLowerCase());

  const tags = bookTags();
  const all = $derived($statistics?.lists.all ?? []);
  const speed = $derived(speedOf(all) ?? 1);
  const found = $derived(
    candidates({
      library: $shownLibrary,
      whole: $library,
      index: $indexEntries,
      progress: $countedProgress,
      tags: $tags,
      listed: new Set($upNextBooks.map((b) => b.id)),
      isKnown: (id) => ($readingsBefore.books[id]?.past.length ?? 0) > 0,
      secsFor: (book, units) => secsFor(all, book, units, speed),
    }),
  );
  const offers = $derived(choices(found, want));
  const fitting = $derived(picks(found, want, today));
  const start = $derived(from < fitting.length ? from : 0);
  const shown = $derived(fitting.slice(start, start + SHOWN));
  const first = $derived(shown[0]);

  let heading = $state<HTMLElement>();
  function more(): void {
    from = start + SHOWN < fitting.length ? start + SHOWN : 0;
    keep('from', from);
    void tick().then(() => heading?.focus({ preventScroll: true }));
  }

  const aDay = $derived(usualDay(all, now));
  function daysText({ secs }: Candidate): string {
    if (secs === null || aDay === null) return '';
    const days = Math.ceil(secs / aDay);
    return days > 365 ? '' : `about ${times(days, 'day')} at your usual pace`;
  }
  const lengthOf = ({ book, length }: Candidate): string =>
    length === null ? '' : isEbook(book) ? `about ${length < 3600 ? formatLength(length * 1000) : times(Math.round(length / 3600), 'hour')} to read` : formatLength(length * 1000);
  const facts = (c: Candidate): string => [lengthOf(c), daysText(c)].filter(Boolean).join(', ');
  /** With its series: the title alone can be no more than "Book 1". */
  const byWhom = (book: Book): string => [$indexEntries[book.id]?.meta.author, $shownLibrary.series[book.seriesId ?? '']?.title].filter(Boolean).join(' · ');

  // ---- what Hardcover's readers say of them
  const hardcover = getAppContext()?.hardcover;
  const about = $derived.by(() => {
    if (!first) return '';
    const link: Link | undefined = hardcover && get(hardcover.links)[first.book.id];
    void $tags; // it may be learned while this shows
    return saidOf($indexEntries[first.book.id], hardcover?.stateOf(link, undefined).details).description;
  });
  /** The moods of a book are only asked for once somebody looks at it. So many are asked for here, one after another. */
  const MOST_ASKED = 40;
  let isOver = false;
  onMount(async () => {
    if (!hardcover) return;
    const missing = found.filter((c) => {
      const s = hardcover.stateOf(get(hardcover.links)[c.book.id], undefined);
      return s.match && !s.details;
    });
    for (const { book } of missing.slice(0, MOST_ASKED)) {
      if (isOver) return;
      try {
        await hardcover.learn(book.id);
      } catch {
        return; // offline, or it asks for a break: what is known does
      }
    }
  });
  onDestroy(() => (isOver = true));

  const back = bookBackdrop(() => first?.book.id);
  let cover = $state<HTMLElement>();
  function open(book: Book): void {
    growFrom(cover?.querySelector('.wn-cover') ?? null);
    void openAndShow(book);
  }
  let menu = $state<{ id: string; anchor: HTMLElement } | null>(null);
  const menuBook = $derived(menu ? $shownLibrary.books[menu.id] : undefined);
</script>

{#snippet chip(label: string, on: boolean, act: () => void)}
  <button class={['chip', on && 'active']} aria-pressed={on} onclick={act}>{label}</button>
{/snippet}

<main class="what-next">
  <button class="back" onclick={() => goBack('#/')}><Icon name="chevron-left" size={16} /> Back</button>
  <h1>What next?</h1>
  {#if found.length === 0}
    <p class="notice">{$libraryStatus === 'refreshing' && Object.keys($library.books).length === 0 ? 'Loading…' : 'Every book you have here is begun or finished.'}</p>
  {:else}
    <div class="wn-ask">
      {#if offers.spans.length > 0}
        <div role="group" aria-labelledby="wn-time">
          <h2 id="wn-time">How much time do you have?</h2>
          <div class="chips">
            {#each SPANS.filter((s) => offers.spans.includes(s.id)) as s (s.id)}{@render chip(s.name, want.span === s.id, () => choose({ span: want.span === s.id ? null : s.id }))}{/each}
          </div>
        </div>
      {/if}
      {#if offers.moods.length > 0}
        <div role="group" aria-labelledby="wn-mood">
          <h2 id="wn-mood">What are you in the mood for?</h2>
          <div class="chips">
            {#each offers.moods as tag (tag.toLowerCase())}{@render chip(tag[0]!.toUpperCase() + tag.slice(1), isChosen(tag), () => toggleMood(tag))}{/each}
          </div>
        </div>
      {/if}
      {#if offers.ways.length > 0}
        <div role="group" aria-labelledby="wn-way">
          <h2 id="wn-way">Listen or read?</h2>
          <div class="chips">
            {#each offers.ways as way (way)}{@render chip(WAYS[way], want.way === way, () => choose({ way: want.way === way ? null : way }))}{/each}
          </div>
        </div>
      {/if}
    </div>

    {#if first}
      <article class={['wn-first', back.picture && 'pictured']} aria-labelledby="wn-title" bind:this={cover}>
        {#if back.glow}<span class="wn-glow" aria-hidden="true" style:--glow-1={back.glow[0]} style:--glow-2={back.glow[1] ?? back.glow[0]}></span>{/if}
        <CoverArt bookId={first.book.id} title={first.book.title} ebook={isEbook(first.book)} class="wn-cover" />
        <div class="wn-text">
          {#if reasonOf(first, want)}<p class="wn-reason">{reasonOf(first, want)}</p>{/if}
          <h2 id="wn-title" bind:this={heading} tabindex="-1"><a href={bookHash(first.book.id)}>{first.book.title}</a></h2>
          {#if byWhom(first.book)}<p>{byWhom(first.book)}</p>{/if}
          {#if facts(first)}<p>{facts(first)}</p>{/if}
          {#if about}<p class="wn-about">{about}</p>{/if}
          <div class="wn-acts">
            <button class="primary" onclick={() => open(first.book)}><Icon name={isEbook(first.book) ? 'book' : 'play'} size={18} /> {isEbook(first.book) ? (first.narrated ? 'Start' : 'Read') : 'Play'}</button>
            <button class="wn-details" onclick={() => (location.hash = bookHash(first.book.id))}>Details</button>
            <button class="wn-more" aria-label={`Actions for ${first.book.title}`} aria-haspopup="dialog" onclick={(e) => (menu = { id: first.book.id, anchor: e.currentTarget })}><Icon name="more" size={20} /></button>
          </div>
        </div>
      </article>
      {#if shown.length > 1}
        <h2 class="section-head">{shown.length > 2 ? 'Or one of these' : 'Or this one'}</h2>
        <ul class="wn-others">
          {#each shown.slice(1) as c (c.book.id)}
            <li class="series-row">
              <a class="wn-open" href={bookHash(c.book.id)}>
                <CoverArt bookId={c.book.id} title={c.book.title} ebook={isEbook(c.book)} class="row-cover" />
                <span>{c.book.title}<small>{[byWhom(c.book), facts(c)].filter(Boolean).join(' · ')}</small>{#if reasonOf(c, want)}<small>{reasonOf(c, want)}</small>{/if}</span>
              </a>
              <button class="wn-more" aria-label={`Actions for ${c.book.title}`} aria-haspopup="dialog" onclick={(e) => (menu = { id: c.book.id, anchor: e.currentTarget })}><Icon name="more" size={18} /></button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if fitting.length > SHOWN}
        <p class="wn-again"><button onclick={more}><Icon name="refresh" size={18} /> Something else</button></p>
      {/if}
    {:else}
      <p class="notice">No book fits all of that. <button onclick={() => choose(ANYTHING)}>Start over</button></p>
    {/if}
  {/if}
</main>

<PlayerMenu open={menu !== null && !!menuBook} anchor={menu?.anchor ?? null} title={menuBook?.title ?? ''} onClose={() => (menu = null)}>
  {#if menuBook}
    <BookMenu book={menuBook} downloaded={$downloadedIds.has(menuBook.id)} finished={$countedProgress[menuBook.id]?.finished ?? false} onClose={() => (menu = null)} />
  {/if}
</PlayerMenu>

<style>
  .what-next {
    max-width: 900px;
  }
  h1 {
    margin: 0 0 16px;
  }
  .wn-ask {
    display: grid;
    gap: 14px;
    margin-bottom: 24px;
  }
  .wn-ask h2 {
    margin: 0 0 8px;
    font-family: inherit;
    font-size: 15px;
    font-weight: 500;
    color: var(--text-dim);
  }
  .wn-ask .chips {
    margin: 0;
  }
  .wn-first {
    position: relative;
    isolation: isolate;
    display: flex;
    gap: 20px;
    align-items: flex-start;
    padding: 20px;
    border-radius: 20px;
    background: var(--surface-solid);
    overflow: hidden;
  }
  .wn-glow {
    position: absolute;
    inset: 0;
    z-index: -1;
    opacity: 0.35;
    background: radial-gradient(90% 120% at 0% 0%, var(--glow-1), transparent), radial-gradient(70% 100% at 100% 100%, var(--glow-2), transparent);
  }
  .wn-first :global(.wn-cover) {
    flex: none;
    height: 220px;
    width: auto;
    aspect-ratio: var(--shape);
    border-radius: 8px;
  }
  .wn-text {
    flex: 1;
    min-width: 0;
  }
  .wn-text p {
    margin: 0 0 6px;
    font-size: 15px;
    color: color-mix(in srgb, var(--text) 80%, transparent);
  }
  .wn-text h2 {
    margin: 0 0 6px;
    font-family: var(--serif);
    font-weight: 500;
    font-size: 30px;
    line-height: 1.15;
    overflow-wrap: anywhere;
    outline: none;
  }
  .wn-text h2 a {
    color: inherit;
    text-decoration: none;
  }
  .wn-text h2 a:hover {
    text-decoration: underline;
  }
  .wn-text .wn-reason {
    color: var(--accent);
    font-size: 14px;
  }
  .wn-text .wn-about {
    display: -webkit-box;
    margin-top: 10px;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    line-height: 1.5;
  }
  .wn-acts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 16px;
  }
  .wn-acts button,
  .wn-again button {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
  }
  .wn-more {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    color: var(--text-dim);
  }
  .section-head {
    margin: 28px 0 8px;
  }
  .wn-others {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr));
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .series-row {
    gap: 4px;
    padding: 6px;
  }
  .wn-open {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    min-height: 44px;
    color: inherit;
    text-decoration: none;
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    font-size: 13px;
    color: var(--text-dim);
  }
  .wn-again {
    margin: 20px 0 0;
  }

  @media (min-width: 1600px) {
    .what-next {
      max-width: 1320px;
    }
  }
  /* The questions take a line each, so that the answer is in sight. */
  @media (max-width: 899px) {
    .wn-ask .chips {
      flex-wrap: nowrap;
      margin-inline: -16px;
      padding-inline: 16px;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .wn-ask .chips > :global(*) {
      flex: none;
    }
    .wn-first {
      gap: 14px;
      padding: 14px;
    }
    .wn-first :global(.wn-cover) {
      height: auto;
      width: 112px;
    }
    .wn-text h2 {
      font-size: 24px;
    }
  }
  /* Its title leads there too. */
  @media (max-width: 479px) {
    .wn-acts .wn-details {
      display: none;
    }
  }

  :global(html.e-ink) .wn-glow {
    display: none;
  }
  :global(html.e-ink) .wn-first {
    border: 1px solid currentColor;
    background: none;
  }
</style>
