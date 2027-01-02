<script lang="ts">
  /**
   * A second screen for what another linked device plays: the text as a page, the book's maps, or its cover. The voice
   * stays there. An ebook that is read aloud has the reader for this (`following.ts`).
   */
  import { onDestroy, onMount } from 'svelte';
  import { NoAnswerError } from '../../app/carryOn';
  import type { LinkedDevice } from '../../app/links';
  import { spotOf, type OtherSpot } from '../../app/otherPlayer';
  import type { Written } from '../../app/spoken';
  import type { Sentence } from '../../core/reading/narration';
  import { isEbook } from '../../core/types';
  import CoverArt from '../components/CoverArt.svelte';
  import MapsPanel from '../components/player/MapsPanel.svelte';
  import SpokenPage from '../components/SpokenPage.svelte';
  import Icon from '../icons/Icon.svelte';
  import { inSentence, nameOfDevice } from '../linked';
  import { chapterBounds } from '../progress';
  import { getAppContext, indexEntries, library } from '../stores/app';
  import { eInk } from '../stores/eInk';
  import { goBack } from '../stores/layout';

  let { deviceId }: { deviceId: string } = $props();
  const ctx = getAppContext()!;
  const devices = ctx.links?.devices;

  /** As it was heard last: a line that breaks leaves the page as it is. */
  let device = $state.raw<LinkedDevice | null>(null);
  let isHere = $state(false);
  $effect(() =>
    devices?.subscribe((all) => {
      const found = all.find((d) => d.id === deviceId);
      isHere = !!found;
      if (found) device = found;
    }),
  );
  onMount(() => ctx.links?.hurry());

  const name = $derived(device ? nameOfDevice(device) : 'The other device');
  const book = $derived(device?.said?.book ? $library.books[device.said.book] : undefined);
  const bookId = $derived(book?.id);
  const entry = $derived(bookId ? $indexEntries[bookId] : undefined);
  const plays = $derived(isHere && !!device?.said?.plays);
  $effect(() => {
    if (bookId && !entry) void ctx.learnBook?.(bookId).catch(() => {});
  });

  // ---- where the voice is

  let spot = $state.raw<OtherSpot | null>(null);
  const look = (): void => void (spot = device && spotOf(device, entry));
  $effect(look);
  $effect(() => {
    if (!plays) return;
    const timer = setInterval(look, $eInk ? 500 : 250);
    return () => clearInterval(timer);
  });

  const chapters = $derived(entry?.chapters ?? []);
  const totalMs = $derived(entry?.parts.reduce((sum, p) => sum + p.durationMs, 0) ?? 0);
  const chapter = $derived(spot ? Math.max(0, chapters.filter((c) => c.startMs <= spot!.bookMs).length - 1) : 0);
  const bounds = $derived(chapterBounds(chapters, chapter, totalMs));
  const share = $derived(spot && bounds.endMs > bounds.startMs ? Math.min(1, (spot.bookMs - bounds.startMs) / (bounds.endMs - bounds.startMs)) : 0);
  const minutesLeft = $derived(spot ? Math.max(0, Math.ceil((bounds.endMs - spot.bookMs) / 60_000 / (device?.said?.rate || 1))) : 0);

  // ---- its words

  let written = $state.raw<Written | null>(null);
  let writtenOf = '';
  const { books } = ctx.spoken;
  $effect(() => {
    const id = bookId;
    void $books; // more of it may have come
    if (id !== writtenOf) written = null;
    writtenOf = id ?? '';
    if (!id || !entry) return;
    let gone = false;
    void ctx.spoken.textOf(id).then((w) => void (gone || (written = w))).catch(() => {});
    return () => (gone = true);
  });
  const now = $derived(written && spot ? written.text.at(spot.partIndex, spot.offsetMs) : null);

  // ---- what is shown

  const extras = $derived(book?.extras ?? null);
  let choice = $state<'text' | 'maps'>('text');
  const view = $derived(extras && (choice === 'maps' || !written) ? 'maps' : written ? 'text' : 'cover');

  // ---- the buttons

  let trouble = $state('');
  let busy = $state(false);
  async function ask(what: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    trouble = '';
    try {
      await what();
    } catch (err) {
      trouble = err instanceof NoAnswerError ? `${name} doesn’t answer.` : 'That didn’t work. Try again.';
    }
    busy = false;
  }
  const call = (what: Parameters<NonNullable<typeof ctx.links>['ask']>[1]) => async (): Promise<void> => {
    if (!(await ctx.links!.ask(deviceId, what))?.ok) throw new NoAnswerError(name);
  };
  const toggle = (): void => void ask(call(plays ? { do: 'pause' } : { do: 'play', book: bookId! }));
  const pick = (s: Sentence): void => {
    const file = entry?.parts[s.file]?.fileId;
    if (file) void ask(call({ do: 'seek', book: bookId!, file, ms: Math.round(s.beginMs) }));
  };
  const here = (): void => void ask(() => ctx.carryOn!.here({ device: device!, book: book! }));

  const hereToo = (): void => void ask(async () => {
    await ctx.together!.start({ device: device!, book: book! });
    location.hash = '#/player';
  });

  // Nobody touches a screen that only shows.
  const lock = ctx.createScreenLock?.({ onRefused: () => {} });
  $effect(() => lock?.set(plays));
  onDestroy(() => lock?.dispose());
</script>

<main class={['second', `shows-${view}`]}>
  <header>
    <button class="icon" aria-label="Close" onclick={() => goBack('#/')}><Icon name="close" size={22} /></button>
    <span class="from" role="status">{!device ? 'Looking for your other device…' : isHere ? `${plays ? 'Playing' : 'Paused'} on ${inSentence(name)}` : `Bard can’t hear ${inSentence(name)} any more. It keeps trying.`}</span>
    {#if extras && written && !isEbook(book!)}
      <div class="ways" role="group" aria-label="Show">
        <button aria-pressed={view === 'text'} onclick={() => (choice = 'text')}>Text</button>
        <button aria-pressed={view === 'maps'} onclick={() => (choice = 'maps')}>Maps</button>
      </div>
    {/if}
  </header>

  {#if book}
    <section class="what" aria-label="Book">
      <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} voice class="second-cover" />
      <div class="names">
        <h1>{book.title}</h1>
        {#if entry?.meta.author}<p>{entry.meta.author}</p>{/if}
        {#if spot && !isEbook(book)}
          <p class="chapter">{chapters[chapter]?.title || `Chapter ${chapter + 1}`}</p>
          <div class="bar" aria-hidden="true"><i style:width={`${($eInk ? Math.round(share * 20) * 5 : share * 100).toFixed(1)}%`}></i></div>
          <p class="left">{minutesLeft} min left in this chapter</p>
        {/if}
      </div>
      <div class="acts">
        {#if isEbook(book)}
          <button class="primary" disabled={!isHere} onclick={() => ctx.showHere!({ device: device!, book })}>Show the page</button>
        {:else}
          <button class="icon big" aria-label={plays ? 'Pause' : 'Play'} disabled={!isHere || busy} onclick={toggle}><Icon name={plays ? 'pause' : 'play'} size={28} /></button>
          <button disabled={!isHere || busy} onclick={here}>Carry on here</button>
          {#if plays}<button disabled={busy} onclick={hereToo}>Play here too</button>{/if}
        {/if}
      </div>
      {#if trouble}<p class="trouble" role="alert">{trouble}</p>{/if}
    </section>
    {#if view === 'text' && written}
      <section class="page">
        <SpokenPage text={written.text} {now} onPick={pick} />
        {#if !now && spot}<p class="left" role="status">This part of the book isn’t written down yet.</p>{/if}
      </section>
    {:else if view === 'maps' && extras}
      <section class="page">{#key book.id}<MapsPanel {extras} playing={plays} inside />{/key}</section>
    {/if}
  {:else if device}
    <p class="nothing">{isHere ? `Play a book on ${inSentence(name)}, and it shows here.` : ''}</p>
  {/if}
</main>

<style>
  .second {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: calc(12px + env(safe-area-inset-top, 0px)) calc(20px + env(safe-area-inset-right, 0px)) calc(16px + env(safe-area-inset-bottom, 0px)) calc(20px + env(safe-area-inset-left, 0px));
    background: var(--bg);
  }
  :global(.app-shell:has(.title-bar)) .second {
    top: 40px;
  }
  header {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
  }
  .from {
    flex: 1;
    min-width: 0;
    color: var(--text-dim);
    font-size: 14px;
  }
  .icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 44px;
    height: 44px;
    padding: 0;
    border-radius: 50%;
  }
  .big {
    width: 56px;
    height: 56px;
  }
  .ways {
    display: flex;
    gap: 6px;
  }
  .ways button {
    min-height: 44px;
  }
  .ways button[aria-pressed='true'] {
    background: var(--tint-accent);
    color: var(--tint-accent-on);
  }
  .what {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px 16px;
  }
  .what :global(.second-cover) {
    height: 72px;
    width: auto;
    aspect-ratio: var(--shape, 1);
    border-radius: 8px;
  }
  h1 {
    margin: 0;
    font-family: var(--serif);
    font-size: 20px;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .names p {
    margin: 2px 0 0;
    font-size: 14px;
    color: var(--text-dim);
  }
  .names .chapter {
    color: var(--text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bar {
    height: 3px;
    margin-top: 6px;
    border-radius: 2px;
    background: var(--glass-strong);
  }
  .bar i {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--tint-accent);
  }
  .acts {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .trouble {
    grid-column: 1 / -1;
    margin: 0;
  }
  .page {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 46em;
    margin: 0 auto;
    padding-top: 8px;
  }
  .shows-maps .page {
    max-width: none;
  }
  .nothing {
    margin: auto;
    color: var(--text-dim);
    text-align: center;
  }

  /* Only the cover: it has the whole screen. */
  .shows-cover .what {
    flex: 1;
    min-height: 0;
    grid-template: minmax(0, 1fr) auto auto / minmax(0, 1fr);
    justify-items: center;
    gap: 20px;
    text-align: center;
  }
  .shows-cover .names {
    width: min(100%, 480px);
  }
  .shows-cover .what :global(.second-cover) {
    height: auto;
    width: min(100%, 52vh * var(--shape, 1));
    align-self: center;
  }
  .shows-cover h1 {
    font-size: 28px;
    white-space: normal;
  }

  @media (max-width: 559px) {
    .what {
      grid-template-columns: auto minmax(0, 1fr);
    }
    .what .acts {
      grid-column: 1 / -1;
      justify-content: center;
    }
  }

  /* An iPad on its side: the book left, the page right. */
  @media (min-width: 900px) and (min-aspect-ratio: 1/1) {
    .second {
      display: grid;
      grid-template: auto minmax(0, 1fr) / minmax(220px, 30%) minmax(0, 1fr);
      gap: 12px 40px;
    }
    .second > header {
      grid-column: 1 / -1;
    }
    .second:not(.shows-cover) .what {
      align-content: center;
      grid-template-columns: minmax(0, 1fr);
      justify-items: center;
      gap: 18px;
      text-align: center;
    }
    .second:not(.shows-cover) .names {
      width: 100%;
    }
    .second:not(.shows-cover) .what :global(.second-cover) {
      height: auto;
      width: min(100%, 44vh * var(--shape, 1));
    }
    h1 {
      font-size: 24px;
      white-space: normal;
    }
    .shows-cover .what,
    .nothing {
      grid-column: 1 / -1;
    }
  }
</style>
