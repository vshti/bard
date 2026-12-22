<script lang="ts">
import type { Book, IndexEntry, ProgressRecord } from '../stores/app';
import { coverUrls, openAndShow, placeholderGradient, placeMs } from '../stores/app';
import Icon from '../icons/Icon.svelte';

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

const url = $derived($coverUrls[book.id] as string | undefined);
const totalMs = $derived(entry?.parts.reduce((sum, p) => sum + (p.durationMs ?? 0), 0) ?? 0);
const positionMs = $derived(record && placeMs(record, entry?.parts));
const remainingMs = $derived(positionMs === undefined ? 0 : Math.max(0, totalMs - positionMs));
const chapterTitle = $derived(chapterTitleOf(entry, positionMs));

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

function resume(): Promise<void> {
  return openAndShow(book);
}
</script>

<section class="hero" aria-label="Continue listening">
  <button
    class="hero-cover"
    style={url ? `background-image: url("${url}")` : `background: ${placeholderGradient(book.id)}`}
    onclick={resume}
    aria-label={`Resume ${book.title}`}
  ></button>
  <div class="hero-text">
    <span class="hero-label">Continue the tale</span>
    <h2 class="hero-title">{book.title}</h2>
    <!-- Plan 1.2 Task 8: the line is always there, so durations arriving after the first paint don't shift the page. -->
    <span class="hero-sub">
      {[chapterTitle, remainingMs > 0 ? remainingLabel(remainingMs) : ''].filter(Boolean).join(' · ') || '\u00a0'}
    </span>
    <button class="hero-play" onclick={resume}><Icon name="play" size={16} /> Resume</button>
  </div>
</section>