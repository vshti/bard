<script lang="ts">
import { untrack } from 'svelte';
import type { Book, IndexEntry, ProgressRecord } from '../stores/app';
import { bookBackgrounds, coverUrls, detailsOf, getAppContext, openAndShow, placeMs } from '../stores/app';
import { eInk } from '../stores/eInk';
import { isEbook } from '../../core/types';
import { progressOf, readText } from '../libraryView';
import Icon from '../icons/Icon.svelte';
import { growFrom } from '../playerLayer';
import { glowOf } from '../theme/coverGlow';
import { shadeOf } from '../theme/heroShade';
import CoverArt from './CoverArt.svelte';
import HardcoverMark from './hardcover/HardcoverMark.svelte';

// The "continue listening" hero (mockup §2): cover, title, chapter, time left.
let {
  book,
  entry = undefined,
  record = undefined,
}: {
  book: Book;
  entry?: IndexEntry;
  record?: ProgressRecord;
} = $props();

const totalMs = $derived(entry?.parts.reduce((sum, p) => sum + (p.durationMs ?? 0), 0) ?? 0);
const positionMs = $derived(record && placeMs(record, entry?.parts));
const remainingMs = $derived(positionMs === undefined ? 0 : Math.max(0, totalMs - positionMs));
/** 0 to 1; null while the length isn't known. */
const part = $derived.by(() => {
  const p = record && progressOf(entry, record);
  return p && p.totalMs > 0 ? Math.min(1, Math.max(0, p.ms / p.totalMs)) : null;
});
const chapterTitle = $derived(chapterTitleOf(entry, positionMs));

/** Plan 4.2 Task 8: an ebook is gone on with by reading. */
const ebook = $derived(isEbook(book));
const isNarrated = $derived(ebook && entry?.ebook?.narrated === true && !entry.ebook.locked);
const sub = $derived(
  ebook
    ? readText({ index: entry ? { [book.id]: entry } : {} }, record)
    : [chapterTitle, remainingMs > 0 ? remainingLabel(remainingMs) : ''].filter(Boolean).join(' · '),
);

function chapterTitleOf(entry: IndexEntry | undefined, positionMs: number | undefined): string {
  if (!entry || positionMs === undefined || entry.chapters.length === 0) return '';
  let title = '';
  for (const ch of entry.chapters) {
    if (ch.startMs <= positionMs) title = ch.title;
    else break;
  }
  return title;
}

function remainingLabel(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (h > 0) return `${h}h${m > 0 ? ` ${m}m` : ''} left`;
  return `${Math.max(1, m)}m left`;
}

/** The light behind it, once the cover's colours are known. The last one stays until then. */
let glow = $state.raw<string[] | null>(null);
const coverUrl = $derived($coverUrls[book.id]);
$effect(() => {
  const url = coverUrl;
  if (!url) return void (glow = null);
  let isOld = false;
  void glowOf(url).then((colours) => {
    if (!isOld) glow = colours;
  });
  return () => (isOld = true);
});

/** The user's own picture for this window's shape, else the other one. An e-ink screen has none. */
const ctx = getAppContext();
/** As in app.css: from here on the text stands beside the cover. */
const wideWindow = window.matchMedia?.('(min-width: 900px)');
let isWide = $state(wideWindow?.matches ?? true);
$effect(() => {
  const look = (): void => void (isWide = wideWindow.matches);
  wideWindow?.addEventListener('change', look);
  return () => wideWindow?.removeEventListener('change', look);
});
const wanted = $derived.by(() => {
  const all = $bookBackgrounds[book.id];
  if (!all || $eInk) return [];
  return (isWide ? [all.wide, all.tall] : [all.tall, all.wide]).filter((name) => name !== undefined);
});
let picture = $state.raw<{ name: string; url: string; shade: number } | null>(null);
/** Not the last book's, until this one's is there. */
const shown = $derived(picture && wanted.includes(picture.name) ? picture : null);
/** One is looked for: the colours would only flash by. Not for long, as it may have to come from Drive. */
let waits = $state(false);
$effect(() => {
  const names = wanted;
  waits = false; // of an earlier look, which counts no more
  if (names.length === 0) return void (picture = null);
  if (untrack(() => picture?.name) === names[0]) return;
  let isOld = false;
  waits = true;
  const timer = setTimeout(() => (waits = false), 600);
  void (async () => {
    for (const name of names) {
      const image = (await ctx?.services.background(name)) ?? null;
      const shade = image ? await shadeOf(image) : 0;
      if (isOld) return;
      if (!image) continue;
      picture = { name, url: URL.createObjectURL(image), shade };
      return;
    }
    picture = null; // none to be had now: the colours
  })().finally(() => {
    if (!isOld) waits = false;
  });
  return () => {
    isOld = true;
    clearTimeout(timer);
  };
});
$effect(() => {
  const url = picture?.url;
  return () => void (url && URL.revokeObjectURL(url));
});

let coverEl = $state<HTMLElement | null>(null);

function resume(): Promise<void> {
  growFrom(coverEl);
  return openAndShow(book);
}

function listen(): Promise<void> {
  growFrom(coverEl);
  return openAndShow(book, { as: 'listen' });
}
</script>

{#snippet more()}
  <button class="hero-more" onclick={() => detailsOf.set(book.id)}><Icon name="info" size={16} /> Details</button>
{/snippet}

<section class={['hero', shown && 'pictured']} style:--shade={shown?.shade} aria-label={ebook ? 'Continue reading' : 'Continue listening'}>
  <!-- Plan 10: the colours of its cover, behind it. The one place for them outside the player (the owner's wish). -->
  {#if shown}
    <span class="hero-glow hero-picture" aria-hidden="true" style:background-image={`url("${shown.url}")`}></span>
  {:else if glow && !waits}
    <span class="hero-glow" aria-hidden="true" style:--glow-1={glow[0]} style:--glow-2={glow[1] ?? glow[0]} style:--glow-3={glow[2] ?? glow[0]}></span>
  {/if}
  <button bind:this={coverEl} class="hero-cover" onclick={resume} aria-label={`${isNarrated ? 'Go on with' : ebook ? 'Read' : 'Resume'} ${book.title}`}>
    <CoverArt bookId={book.id} title={book.title} {ebook} class="hero-art" />
  </button>
  <div class="hero-text">
    <span class="hero-label">Continue the tale</span>
    <h2 class="hero-title">{book.title}</h2>
    <!-- Plan 1.2 Task 8: the line is always there, so durations arriving after the first paint don't shift the page. -->
    <span class="hero-sub">
      <HardcoverMark bookId={book.id} class="hero-mark" />{sub || '\u00a0'}
    </span>
    <span class="hero-line" aria-hidden="true"><span style:width={`${((part ?? 0) * 100).toFixed(1)}%`}></span></span>
    {#if isNarrated}
      <div class="hero-both">
        <button class="hero-play" onclick={() => openAndShow(book, { as: 'read' })}><Icon name="book" size={16} /> Read</button>
        <button class="hero-play" onclick={listen}><Icon name="headphones" size={16} /> Listen</button>
        {@render more()}
      </div>
    {:else}
      <div class="hero-both">
        <button class="hero-play" onclick={resume}><Icon name={ebook ? 'book' : 'play'} size={16} /> {ebook ? 'Read' : 'Resume'}</button>
        {@render more()}
      </div>
    {/if}
  </div>
</section>