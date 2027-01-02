<script lang="ts">
  /**
   * The books the listener wants next, in their own order. The handle of a row is dragged, or tapped for a small menu
   * that moves it, or takes the arrow keys. Below: the books on Hardcover's "Want to read" that aren't on the list.
   */
  import { tick } from 'svelte';
  import { readable } from 'svelte/store';
  import type { Link } from '../../app/hardcover';
  import { WANT } from '../../core/hardcover/types';
  import { isEbook, type Book } from '../../core/types';
  import { downloadedIds, getAppContext, indexEntries, countedProgress, showDetails, shownLibrary, upNextBooks } from '../stores/app';
  import { goBack } from '../stores/layout';
  import { bookStatusText, filterBooks, isUnderWay } from '../libraryView';
  import BookMenu from '../components/BookMenu.svelte';
  import CoverArt from '../components/CoverArt.svelte';
  import PlayerMenu from '../components/PlayerMenu.svelte';
  import Icon from '../icons/Icon.svelte';

  const ctx = getAppContext();
  const links = ctx?.hardcover?.links ?? readable<Record<string, Link>>({});

  /** As it was just put, until the store says the same. */
  let ahead = $state.raw<Book[] | null>(null);
  const books = $derived(ahead ?? $upNextBooks);
  const about = (book: Book): string => [$indexEntries[book.id]?.meta.author, bookStatusText({ index: $indexEntries, progress: $countedProgress }, book)].filter(Boolean).join(' · ');

  const wanted = $derived.by(() => {
    const listed = new Set($upNextBooks.map((b) => b.id));
    const state = { library: $shownLibrary, index: $indexEntries, progress: $countedProgress, downloaded: new Set<string>() };
    return filterBooks(state, '').filter((b) => {
      const rec = $countedProgress[b.id];
      if (listed.has(b.id) || rec?.finished || isUnderWay($indexEntries[b.id], rec)) return false;
      return ctx?.hardcover?.stateOf($links[b.id], rec).shelf?.status === WANT;
    });
  });

  let failed = $state(false);
  let said = $state('');
  let heading = $state<HTMLElement>();
  let list = $state<HTMLElement>();

  async function tried(work: Promise<void> | undefined): Promise<boolean> {
    failed = false;
    try {
      await work;
      return true;
    } catch {
      failed = true;
      return false;
    }
  }

  async function move(id: string, to: number): Promise<void> {
    const from = books.findIndex((b) => b.id === id);
    const at = Math.min(Math.max(to, 0), books.length - 1);
    if (from < 0 || at === from) return;
    const next = books.filter((b) => b.id !== id);
    next.splice(at, 0, books[from]!);
    ahead = next;
    if (await tried(ctx?.services.moveUpNext(id, at))) said = `${books[at]?.title ?? 'The book'} is number ${at + 1} of ${next.length}`;
    ahead = null;
    await tick();
  }

  async function add(ids: string[]): Promise<void> {
    if (!(await tried(ctx?.services.setUpNext(ids, true)))) return;
    said = ids.length === 1 ? `${$shownLibrary.books[ids[0]!]?.title} is on the list` : `${ids.length} books are on the list`;
    await tick();
    heading?.focus({ preventScroll: true }); // its button went with it
  }

  // ---- by hand

  /** The rows don't change places while one is dragged: they only show apart from where they are. */
  let drag = $state<{ id: string; from: number; to: number; by: number; height: number } | null>(null);
  /** A drag ends with a click on the handle, which is no tap. */
  let dragged = false;
  const STARTS_PX = 5;
  const EDGE_PX = 90;

  function grab(e: PointerEvent, id: string, from: number): void {
    if (e.button !== 0 || !list) return;
    dragged = false;
    const { pointerId } = e;
    const startY = e.clientY;
    const startScroll = window.scrollY;
    let y = startY;
    const rows = [...list.children].map((el) => {
      const { top, height } = el.getBoundingClientRect();
      return { top, height, middle: top + height / 2 };
    });
    const own = rows[from]!;
    const height = rows.length > 1 ? Math.abs(rows[from === 0 ? 1 : from]!.top - rows[from === 0 ? 0 : from - 1]!.top) : own.height;
    const place = (): void => {
      const by = y - startY + window.scrollY - startScroll;
      if (!drag && Math.abs(by) < STARTS_PX) return;
      dragged = true;
      const middle = own.middle + by;
      const to = rows.filter((r, i) => i !== from && (i < from ? r.middle < middle : r.middle <= middle)).length;
      drag = { id, from, to, by, height };
    };
    let frame = 0;
    const scroll = (): void => {
      frame = requestAnimationFrame(scroll);
      const step = y < EDGE_PX ? -8 : y > window.innerHeight - EDGE_PX * 2 ? 8 : 0; // the bars of the app lie below
      if (!drag || step === 0) return;
      window.scrollBy({ top: step, behavior: 'instant' });
      place();
    };
    frame = requestAnimationFrame(scroll);
    const onMove = (m: PointerEvent): void => {
      if (m.pointerId !== pointerId) return;
      y = m.clientY;
      place();
    };
    const end = (keep: boolean): void => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      const now = drag;
      drag = null;
      if (keep && now) void move(id, now.to);
    };
    const onUp = (u: PointerEvent): void => void (u.pointerId === pointerId && end(true));
    const onCancel = (u: PointerEvent): void => void (u.pointerId === pointerId && end(false));
    const onKey = (k: KeyboardEvent): void => {
      if (k.key !== 'Escape' || !drag) return;
      k.stopPropagation();
      end(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  }

  function shiftOf(i: number): number {
    if (!drag) return 0;
    if (i === drag.from) return drag.by;
    if (i > drag.from && i <= drag.to) return -drag.height;
    return i < drag.from && i >= drag.to ? drag.height : 0;
  }

  async function onHandleKey(e: KeyboardEvent, id: string, i: number): Promise<void> {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.stopPropagation();
    await move(id, i + (e.key === 'ArrowUp' ? -1 : 1));
    focusHandle(id);
  }
  const focusHandle = (id: string): void => list?.querySelector<HTMLElement>(`[data-handle="${CSS.escape(id)}"]`)?.focus();

  // ---- the two menus of a row

  let menu = $state<{ kind: 'move' | 'book'; id: string; anchor: HTMLElement } | null>(null);
  const menuBook = $derived(menu ? $shownLibrary.books[menu.id] : undefined);
  const menuAt = $derived(menu ? books.findIndex((b) => b.id === menu!.id) : -1);
  async function moveFromMenu(to: number): Promise<void> {
    if (!menu) return;
    const { id } = menu;
    menu = null;
    await move(id, to);
    focusHandle(id);
  }
</script>

<main class="up-next">
  <button class="back" onclick={() => goBack('#/')}><Icon name="chevron-left" size={16} /> Back</button>
  <h1 bind:this={heading} tabindex="-1">Up next</h1>
  <p class="visually-hidden" role="status">{said}</p>
  {#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}

  {#if books.length === 0}
    <p class="dim">What you want to read or listen to next, in your own order. Add a book with “Add to Up next” in its <Icon name="more" size={16} /> menu, and it gets a shelf on Home.</p>
  {:else}
    <p class="dim">Drag a book to change the order. It leaves the list once you're well into it.</p>
    <ol class="rows" bind:this={list}>
      {#each books as book, i (book.id)}
        <li class={['series-row', drag?.id === book.id && 'dragged']} style:transform={drag ? `translateY(${shiftOf(i)}px)` : undefined}>
          <button
            class="handle"
            data-handle={book.id}
            aria-label={`Move ${book.title}, number ${i + 1} of ${books.length}`}
            aria-haspopup="dialog"
            onpointerdown={(e) => grab(e, book.id, i)}
            onkeydown={(e) => void onHandleKey(e, book.id, i)}
            onclick={(e) => {
              if (dragged) dragged = false;
              else menu = { kind: 'move', id: book.id, anchor: e.currentTarget };
            }}><Icon name="grip" size={20} /></button
          >
          <button class="open" data-book={book.id} onclick={() => showDetails(book.id)}>
            <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
            <span class="row-text">{book.title}<small>{about(book)}</small></span>
          </button>
          <button class="more" aria-label={`Actions for ${book.title}`} aria-haspopup="dialog" onclick={(e) => (menu = { kind: 'book', id: book.id, anchor: e.currentTarget })}><Icon name="more" size={18} /></button>
        </li>
      {/each}
    </ol>
  {/if}

  <p class="link-pills"><a href="#/what-next">Help me pick a book <Icon name="chevron-right" size={14} /></a></p>

  {#if wanted.length > 0}
    <section aria-labelledby="want-to-read">
      <header>
        <h2 class="section-head" id="want-to-read">Want to read on Hardcover</h2>
        {#if wanted.length > 1}<button onclick={() => void add(wanted.map((b) => b.id))}>Add all {wanted.length}</button>{/if}
      </header>
      <ul class="rows">
        {#each wanted as book (book.id)}
          <li class="series-row">
            <span class="open">
              <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
              <span class="row-text">{book.title}<small>{about(book)}</small></span>
            </span>
            <button aria-label={`Add ${book.title} to Up next`} onclick={() => void add([book.id])}>Add</button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</main>

<PlayerMenu open={menu !== null && !!menuBook} anchor={menu?.anchor ?? null} title={menuBook ? (menu?.kind === 'move' ? `Move ${menuBook.title}` : menuBook.title) : ''} onClose={() => (menu = null)}>
  {#if menu?.kind === 'move'}
    <nav class="book-menu" aria-label={`Move ${menuBook?.title}`}>
      <button class="bm-item" disabled={menuAt <= 0} onclick={() => void moveFromMenu(0)}>To the top</button>
      <button class="bm-item" disabled={menuAt <= 0} onclick={() => void moveFromMenu(menuAt - 1)}>One up</button>
      <button class="bm-item" disabled={menuAt >= books.length - 1} onclick={() => void moveFromMenu(menuAt + 1)}>One down</button>
      <button class="bm-item" disabled={menuAt >= books.length - 1} onclick={() => void moveFromMenu(books.length - 1)}>To the end</button>
    </nav>
  {:else if menu && menuBook}
    <BookMenu
      book={menuBook}
      downloaded={$downloadedIds.has(menuBook.id)}
      finished={$countedProgress[menuBook.id]?.finished ?? false}
      onClose={() => (menu = null)}
    />
  {/if}
</PlayerMenu>

<style>
  .up-next {
    max-width: 640px;
  }
  h1 {
    margin: 0 0 8px;
  }
  h1:focus {
    outline: none;
    box-shadow: none;
  }
  .dim {
    margin: 0 0 16px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--text-dim);
  }
  .rows {
    display: grid;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .series-row {
    gap: 4px;
    padding: 6px;
  }
  .handle,
  .more {
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    background: none;
    color: var(--text-dim);
  }
  .handle {
    touch-action: none;
    cursor: grab;
  }
  .rows .dragged {
    position: relative;
    z-index: 1;
    background: var(--surface-solid) linear-gradient(var(--glass-strong), var(--glass-strong)); /* the others go under it */
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
  }
  .dragged .handle {
    cursor: grabbing;
  }
  .open {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
  }
  .row-text {
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    font-size: 13px;
    color: var(--text-dim);
  }
  section {
    margin-top: 32px;
  }
  section header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  section header h2 {
    margin: 0;
  }
  section button:not(.open) {
    flex: none;
    min-height: 44px;
  }
  section .open {
    padding-left: 6px;
  }
</style>
