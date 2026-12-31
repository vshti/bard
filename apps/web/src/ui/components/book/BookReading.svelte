<script lang="ts">
  /** What Bard counted of a book: in short among its details, or all of it. Nothing where nothing was counted. */
  import type { Narration } from '../../../core/reading/narration';
  import { isEbook, type Book } from '../../../core/types';
  import { bookStats, marksOf } from '../../bookStats';
  import { getAppContext, indexEntries, progressByBook } from '../../stores/app';
  import { statistics } from '../../stores/statistics';
  import BookStatsPage from '../stats/BookStatsPage.svelte';
  import BookStatsShort from '../stats/BookStatsShort.svelte';

  let {
    book,
    all = false,
    onAll = undefined,
    onNothing = undefined,
  }: {
    book: Book;
    all?: boolean;
    onAll?: () => void;
    /** Of the full page: there is nothing to show, or no longer. */
    onNothing?: () => void;
  } = $props();

  const entry = $derived($indexEntries[book.id]);
  const counted = $derived($statistics ? bookStats($statistics, book, entry, $progressByBook[book.id]) : null);
  let narration = $state.raw<{ id: string; is: Narration } | null>(null);
  // The names of its chapters. Only the full page asks for them where they aren't at hand, as that can take a while.
  $effect(() => {
    if (!isEbook(book) || !counted?.share) return;
    const { id } = book;
    const reading = getAppContext()?.reading;
    const here = reading?.heard(id);
    if (here) narration = { id, is: here };
    else if (all && narration?.id !== id) void reading?.narrationOf(id).then((is) => (narration = { id, is }), () => {});
  });
  const marks = $derived(marksOf(entry, narration?.id === book.id ? narration.is : undefined));
  $effect(() => {
    if (all && $statistics && !counted) onNothing?.();
  });
</script>

{#if counted && all}
  <BookStatsPage {book} stats={counted} {marks} onDeleted={() => onNothing?.()} />
{:else if counted}
  <BookStatsShort stats={counted} {marks} onAll={() => onAll?.()} />
{/if}
