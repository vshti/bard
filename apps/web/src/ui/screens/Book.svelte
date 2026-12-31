<script lang="ts">
  /** The page of one book, and the one of what Bard counted of it. */
  import { onMount, tick } from 'svelte';
  import BookReading from '../components/book/BookReading.svelte';
  import BookView from '../components/book/BookView.svelte';
  import BookViewMenu, { type MenuKind } from '../components/book/BookViewMenu.svelte';
  import Icon from '../icons/Icon.svelte';
  import { growFrom } from '../playerLayer';
  import { bookHash } from '../router';
  import { hiddenBooks, library, libraryStatus, openAndShow, statusOf } from '../stores/app';
  import { goBack } from '../stores/layout';
  import { storyOf } from '../stores/storySoFar';

  let { bookId, page = undefined }: { bookId: string; page?: 'reading' } = $props();

  const book = $derived($library.books[bookId]);
  let menu = $state<MenuKind | null>(null);
  let anchor = $state<HTMLElement | null>(null);
  let root = $state<HTMLElement | null>(null);

  // Whoever came by the keyboard or a screen reader is told where they are.
  onMount(() => void tick().then(() => root?.querySelector<HTMLElement>('h1, h2')?.focus({ preventScroll: true })));

  function start(as?: 'read' | 'listen'): void {
    growFrom(root?.querySelector('.book-cover') ?? null);
    void openAndShow(book!, as ? { as } : {});
  }
  const back = (): void => goBack(page ? bookHash(bookId) : '#/library');
</script>

<main class="book-screen" bind:this={root}>
  <button class="back" onclick={back}><Icon name="chevron-left" size={16} /> Back</button>
  {#if !book}
    <p class="notice">{$libraryStatus === 'refreshing' && Object.keys($library.books).length === 0 ? 'Loading…' : "That book isn't in your library."}</p>
  {:else if page}
    <div class="book-counted">
      <BookReading {book} all onNothing={() => location.replace(bookHash(bookId))} />
    </div>
  {:else}
    <BookView
      {book}
      isPage
      onStart={start}
      onSeries={(id) => (location.hash = `#/series/${id}`)}
      onShow={(id) => (location.hash = bookHash(id))}
      onStats={() => (location.hash = bookHash(bookId, 'reading'))}
      onStatus={() => statusOf.set({ bookId })}
      onStory={() => storyOf.set(bookId)}
      onMenu={(kind, from) => ([menu, anchor] = [kind, from])}
    />
  {/if}
</main>

<BookViewMenu {book} kind={menu} {anchor} canHide={!$hiddenBooks.has(bookId)} onClose={() => (menu = null)} />
