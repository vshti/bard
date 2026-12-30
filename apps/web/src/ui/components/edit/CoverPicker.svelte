<script lang="ts">
  // Plan 4.1 Task 8 (mockup "Change covers"): the ways to another cover. It only finds them; the sheet takes the
  // picture, whichever way it comes. Nothing is asked of Open Library before Enter or the button.
  import { onDestroy, onMount, tick, type Snippet } from 'svelte';
  import { webSearchUrl, type FoundCover } from '../../../core/covers/openLibrary';
  import Icon from '../../icons/Icon.svelte';
  import { getAppContext } from '../../stores/app';

  let {
    title,
    author,
    ebook,
    bookId,
    chosen,
    onPick,
    onPaste,
    onDevice,
    notice,
  }: {
    title: string;
    author: string;
    ebook: boolean;
    bookId?: string;
    /** The id of the result that is the cover now, or is about to be. */
    chosen: number | null;
    onPick: (c: FoundCover) => void;
    /** Left out where a page gets no picture from the clipboard. */
    onPaste?: () => void;
    onDevice: () => void;
    /** Why the last choice came to nothing. */
    notice: Snippet;
  } = $props();

  const LONGEST_WORDS = 200;

  const ctx = getAppContext();
  // svelte-ignore state_referenced_locally
  let words = $state([title, author].map((s) => s.trim()).filter(Boolean).join(' ').slice(0, LONGEST_WORDS));
  let search = $state<'none' | 'busy' | 'done' | 'failed' | 'offline'>('none');
  let found = $state.raw<FoundCover[]>([]);
  /** Results whose picture doesn't show: their title does. */
  let blank = $state.raw<ReadonlySet<number>>(new Set());
  let button = $state<HTMLButtonElement | null>(null);
  let running: AbortController | null = null;
  const closing = new AbortController();
  /** Plan 5. */
  let fromHardcover = $state.raw<FoundCover[]>([]);

  /** Read out, and shown as long as there are no results. */
  const said = $derived.by(() => {
    if (search === 'busy') return 'Searching…';
    if (search !== 'done') return '';
    if (found.length === 0) return 'No covers found. Try fewer words, or use one of the ways below.';
    return found.length === 1 ? '1 cover found' : `${found.length} covers found`;
  });

  // Not the field: that would bring up a phone's keyboard, and take Ctrl+V.
  onMount(() => {
    button?.focus();
    if (!bookId) return;
    // The versions of the matched book. Without an answer the other ways are there.
    void ctx?.hardcover?.covers(bookId, ebook ? 'ebook' : 'audio', closing.signal).then((list) => (fromHardcover = list), () => {});
  });
  onDestroy(() => {
    running?.abort();
    closing.abort();
  });

  async function find(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (!words.trim()) return;
    // A phone's keyboard would cover the results.
    if (window.matchMedia?.('(pointer: coarse)').matches) button?.focus();
    running?.abort();
    const mine = (running = new AbortController());
    found = [];
    blank = new Set();
    if (!navigator.onLine) {
      search = 'none';
      await tick(); // a new message each time: only that is read out
      if (!mine.signal.aborted) search = 'offline';
      return;
    }
    search = 'busy';
    try {
      const covers = await ctx!.services.findCovers(words, mine.signal);
      if (mine.signal.aborted) return;
      found = covers;
      search = 'done';
    } catch {
      if (!mine.signal.aborted) search = 'failed';
    }
  }

  /** A single dot is what Open Library sends for a picture it doesn't have. */
  function check(img: HTMLImageElement, id: number): void {
    if (img.naturalWidth <= 1) blank = new Set([...blank, id]);
  }
</script>

{#snippet covers(list: FoundCover[])}
  <ul>
    {#each list as c (c.id)}
      <li>
        <button
          type="button"
          aria-label={[c.title, c.author, c.year].filter(Boolean).join(', ')}
          aria-pressed={chosen === c.id}
          onclick={() => onPick(c)}
        >
          {#if blank.has(c.id)}
            <span>{c.title}</span>
          {:else}
            <img
              loading="lazy"
              referrerpolicy="no-referrer"
              src={c.thumbUrl}
              alt=""
              width="100"
              height="150"
              draggable="false"
              onload={(e) => check(e.currentTarget as HTMLImageElement, c.id)}
              onerror={(e) => check(e.currentTarget as HTMLImageElement, c.id)}
            />
          {/if}
        </button>
      </li>
    {/each}
  </ul>
{/snippet}

<form class="cover-search" role="search" onsubmit={find} autocomplete="off">
  <label for="cover-words">Find a cover</label>
  <div class="cover-words">
    <input type="search" id="cover-words" enterkeyhint="search" maxlength={LONGEST_WORDS} aria-describedby="cover-words-go" bind:value={words} />
    <button type="submit" aria-label="Search" bind:this={button}><Icon name="search" size={21} /></button>
  </div>
  <p class="edit-note" id="cover-words-go">Bard sends these words to openlibrary.org.</p>
</form>

<p class="visually-hidden" role="status">{said}</p>
{#if search !== 'none' || fromHardcover.length > 0}
  <div class="cover-results">
    {#if fromHardcover.length > 0}
      <h3>From Hardcover</h3>
      {@render covers(fromHardcover)}
    {/if}
    {#if search === 'none'}
      <!-- Nothing was looked for yet. -->
    {:else if search === 'offline'}
      <p class="notice error" role="alert">You're offline. Connect to the internet to find a cover.</p>
    {:else if search === 'failed'}
      <p class="notice error" role="alert">Open Library didn't answer. Try again later, or use one of the ways below.</p>
    {:else if found.length === 0}
      <p class="notice" aria-hidden="true">{said}</p>
    {:else}
      {@render covers(found)}
    {/if}
  </div>
{/if}

{@render notice()}
<div class="cover-ways">
  <!-- Android opens it outside Bard, as it does every address that is not Bard's own. -->
  <a href={webSearchUrl(title, author, ebook ? 'book' : 'audiobook')} target="_blank" rel="noopener noreferrer"><Icon name="search" size={21} />Search the web</a>
  {#if onPaste}<button type="button" onclick={onPaste}><Icon name="paste" size={21} />Paste image</button>{/if}
  <button type="button" onclick={onDevice}><Icon name="picture" size={21} />From device</button>
</div>
