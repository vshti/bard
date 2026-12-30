<script lang="ts">
import type { Book, IndexEntry, ProgressRecord } from '../stores/app';
import { coverUrls, detailsOf, openAndShow, placeMs } from '../stores/app';
import { isEbook } from '../../core/types';
import { progressOf, readText } from '../libraryView';
import Icon from '../icons/Icon.svelte';
import { growFrom } from '../playerLayer';
import { glowOf } from '../theme/coverGlow';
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

<section class="hero" aria-label={ebook ? 'Continue reading' : 'Continue listening'}>
  <!-- Plan 10: the colours of its cover, behind it. The one place for them outside the player (the owner's wish). -->
  {#if glow}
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