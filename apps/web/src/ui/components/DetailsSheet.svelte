<script lang="ts">
  /**
   * Plan 7: a book's details over the open player or ebook, which stay as they are under it; anywhere else they are a
   * page (`screens/Book.svelte`). Once at the app root like the edit sheet. On a phone from below, on a wide window at
   * the side. Like a page it takes a step of the browser's history, so that Back closes it.
   */
  import { onMount, tick } from 'svelte';
  import { isEbook } from '../../core/types';
  import { dropLeftStep, historyStep } from '../historyStep';
  import { openLayer } from '../openLayers';
  import { returnFocus } from '../returnFocus';
  import { parseRoute } from '../router';
  import { controllerState, detailsOf, hiddenBooks, library, openAndShow, statusOf } from '../stores/app';
  import { storyOf } from '../stores/storySoFar';
  import Icon from '../icons/Icon.svelte';
  import BookReading from './book/BookReading.svelte';
  import BookView from './book/BookView.svelte';
  import BookViewMenu, { type MenuKind } from './book/BookViewMenu.svelte';
  import Sheet from './Sheet.svelte';

  /** The books that were left for another one here, the last at the end. */
  let trail = $state<string[]>([]);
  let body = $state<HTMLElement | null>(null);
  let menu = $state<MenuKind | null>(null);
  let anchor = $state<HTMLElement | null>(null);
  /** All that was counted of it, in place of its details. */
  let onStats = $state(false);

  const id = $derived($detailsOf);
  const book = $derived(id === null ? undefined : $library.books[id]);
  const open = $derived(book !== undefined);

  let top = 0;
  async function showStats(isOn: boolean): Promise<void> {
    const sheet = body?.closest('.sheet');
    if (isOn) top = sheet?.scrollTop ?? 0;
    onStats = isOn;
    await tick();
    if (sheet) sheet.scrollTop = isOn ? 0 : top;
    body?.querySelector<HTMLElement>('h2, .stat-all')?.focus({ preventScroll: true });
  }
  const toDetails = (): void => void showStats(false);
  $effect(() => (open && onStats ? openLayer(toDetails) : undefined)); // Android's Back

  // ---- open and closed
  function close(): void {
    detailsOf.set(null);
    onStats = false;
    menu = null;
    void returnFocus();
  }
  /** Back in the browser. From the statistics it leads to the details, which are the step before. */
  function stepBack(e?: Event): void {
    if (e?.type !== 'popstate' || !onStats) return close();
    history.pushState({ detailsSheet: true }, '');
    toDetails();
  }
  $effect(() => {
    if ($detailsOf !== null && !open) close();
    if ($detailsOf === null) trail = [];
  });
  onMount(() => {
    if ($detailsOf === null) dropLeftStep('detailsSheet');
  });
  $effect(() => (open ? historyStep('detailsSheet', stepBack) : undefined));

  /** The sheet's step in the browser's history goes first, or it would take away what opens next. */
  function leave(then: () => void): void {
    if (history.state?.detailsSheet) window.addEventListener('popstate', () => setTimeout(then), { once: true });
    else then();
    close();
  }

  async function show(bookId: string, back = false): Promise<void> {
    if (!back && id !== null) trail.push(id);
    detailsOf.set(bookId);
    await tick();
    const sheet = body?.closest('.sheet');
    if (sheet) sheet.scrollTop = 0;
    body?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  }
  const goBack = (): void => void show(trail.pop()!, true);
  // They get what they need now: once the sheet is closed, it has no book.
  const toSeries = (seriesId: string): void => leave(() => (location.hash = `#/series/${seriesId}`));
  const toStory = (bookId: string): void => leave(() => storyOf.set(bookId));
  const toStatus = (bookId: string): void => leave(() => statusOf.set({ bookId }));
  function start(as?: 'read' | 'listen'): void {
    const shown = book!;
    leave(() => {
      // What is said while a book gets ready, or can't be played, stands on the page under the reader.
      const isRead = isEbook(shown) && as !== 'listen';
      if (!isRead && parseRoute(location.hash).name === 'read') location.hash = '#/';
      void openAndShow(shown, as ? { as } : {});
    });
  }
  /** Its page has the place then, and would store it again. */
  const isRead = $derived.by(() => {
    const route = parseRoute(location.hash);
    return id !== null && route.name === 'read' && route.bookId === id;
  });
  /** It lies open under this sheet, which has its own Read and Listen. */
  const isUnder = $derived(isRead || (id !== null && parseRoute(location.hash).name === 'player' && $controllerState?.bookId === id));
</script>

<Sheet {open} side title={onStats ? 'Your reading' : 'Details'} onClose={close}>
  {#if book && onStats}
    <div class="details" bind:this={body}>
      <button class="details-back" onclick={toDetails}><Icon name="chevron-left" size={16} /> Details</button>
      <BookReading {book} all onNothing={toDetails} />
    </div>
  {:else if book}
    <div class="details" bind:this={body}>
      {#if trail.length > 0}
        <button class="details-back" onclick={goBack} aria-label={`Back to ${$library.books[trail.at(-1)!]?.title ?? 'the last book'}`}><Icon name="chevron-left" size={16} /> {$library.books[trail.at(-1)!]?.title ?? 'Back'}</button>
      {/if}
      <BookView
        {book}
        {isUnder}
        onStart={start}
        onSeries={toSeries}
        onShow={(bookId) => void show(bookId)}
        onStats={() => void showStats(true)}
        onStatus={() => toStatus(book.id)}
        onStory={() => toStory(book.id)}
        onMenu={(kind, from) => ([menu, anchor] = [kind, from])}
      />
    </div>
  {/if}
</Sheet>

<BookViewMenu {book} kind={menu} {anchor} canReset={!isRead} canHide={!!book && !$hiddenBooks.has(book.id) && !isUnder} canDelete={!isUnder} onLeave={(then) => ((menu = null), leave(then))} onDone={close} onClose={() => (menu = null)} />
