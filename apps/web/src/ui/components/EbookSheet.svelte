<script lang="ts">
  // Plan 4.1 Task 6: what a tap on an ebook shows where it can't be read, once at the
  // app root. Like a page it takes a step of the browser's history,
  // so that Back closes it there too.
  import { onMount } from 'svelte';
  import { indexEntries, library, shownEbook } from '../stores/app';
  import { ebookLockText, formatLength } from '../libraryView';
  import { dropLeftStep, historyStep } from '../historyStep';
  import CoverArt from './CoverArt.svelte';
  import Sheet from './Sheet.svelte';

  const book = $derived($shownEbook === null ? undefined : $library.books[$shownEbook]);
  const entry = $derived(book && $indexEntries[book.id]);
  const open = $derived(book !== undefined);
  const narrationMs = $derived(entry?.ebook?.narrated ? entry.ebook.narrationMs : undefined);

  function close(): void {
    shownEbook.set(null);
  }

  /** The book left the library: it must not open by itself when it comes back. */
  $effect(() => {
    if ($shownEbook !== null && !open) close();
  });

  onMount(() => {
    if ($shownEbook === null) dropLeftStep('ebookSheet');
  });

  $effect(() => (open ? historyStep('ebookSheet', close) : undefined));
</script>

<Sheet {open} title={book?.title} onClose={close}>
  {#if book}
    <div class="ebook-sheet">
      <CoverArt bookId={book.id} title={book.title} shape="tall" class="cover" />
      <div>
        {#if entry?.meta.author}<p>{entry.meta.author}</p>{/if}
        {#if narrationMs}<p>{formatLength(narrationMs)} of narration</p>{/if}
        <p class="ebook-note">{ebookLockText(entry) || 'Reading comes to the Android app in a later part of Bard.'}</p>
      </div>
    </div>
  {/if}
</Sheet>
