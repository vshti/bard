<script lang="ts">
  // Plan 4.1 Task 6: what a tap on an ebook shows, once at the app root, until
  // Bard can open one. Like a page it takes a step of the browser's history,
  // so that Back closes it there too.
  import { indexEntries, library, shownEbook } from '../stores/app';
  import { ebookLockText, formatLength } from '../libraryView';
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

  $effect(() => {
    if (!open) return;
    history.pushState({ ebookSheet: true }, '');
    window.addEventListener('popstate', close);
    window.addEventListener('hashchange', close); // to another screen, from outside the sheet
    return () => {
      window.removeEventListener('popstate', close);
      window.removeEventListener('hashchange', close);
      // Closed otherwise, its step goes. After Back, or on another screen, this one isn't it any more.
      if (history.state?.ebookSheet) history.back();
    };
  });
</script>

<Sheet {open} title={book?.title} onClose={close}>
  {#if book}
    <div class="ebook-sheet">
      <CoverArt bookId={book.id} title={book.title} shape="tall" class="cover" />
      <div>
        {#if entry?.meta.author}<p>{entry.meta.author}</p>{/if}
        {#if narrationMs}<p>{formatLength(narrationMs)} of narration</p>{/if}
        <p class="ebook-note">{ebookLockText(entry) || 'Reading comes in the next part of Bard.'}</p>
      </div>
    </div>
  {/if}
</Sheet>
