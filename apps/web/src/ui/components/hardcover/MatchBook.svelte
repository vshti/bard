<script lang="ts">
  /** Plan 5: which book on Hardcover this is, and which version of it. */
  import { onDestroy, onMount, tick } from 'svelte';
  import { likelyEdition, type Edition, type FoundBook, type Hardcover, type Match } from '../../../app/hardcover';
  import { editionText, whyOf } from '../../hardcoverText';
  import Icon from '../../icons/Icon.svelte';

  let {
    hardcover,
    words: first,
    isAudio,
    seconds,
    matched,
    onChoose,
    onBack,
  }: {
    hardcover: Hardcover;
    words: string;
    isAudio: boolean;
    seconds?: number;
    /** The match that is changed. */
    matched: Match | null;
    onChoose: (m: Match) => void;
    onBack?: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  let words = $state(first.slice(0, 200));
  let busy = $state(false);
  let problem = $state('');
  let found = $state.raw<FoundBook[] | null>(null);
  let book = $state.raw<FoundBook | null>(null);
  let editions = $state.raw<Edition[]>([]);
  let running: AbortController | null = null;
  let lead = $state<HTMLElement | null>(null);
  let list = $state<HTMLElement | null>(null);
  const likely = $derived(likelyEdition(editions, { isAudio, seconds }));
  /** The proposed one first. */
  const offered = $derived(likely ? [likely, ...editions.filter((e) => e !== likely)] : editions);

  async function run(job: (signal: AbortSignal) => Promise<void>): Promise<void> {
    running?.abort();
    const mine = (running = new AbortController());
    busy = true;
    problem = '';
    try {
      await job(mine.signal);
    } catch (e) {
      if (!mine.signal.aborted) problem = whyOf(e);
    } finally {
      if (running === mine) busy = false;
    }
  }

  const search = (): Promise<void> =>
    run(async (signal) => {
      if (!words.trim()) return;
      found = null;
      const books = await hardcover.search(words, signal);
      if (!signal.aborted) found = books;
    });

  const open = (b: FoundBook): Promise<void> =>
    run(async (signal) => {
      const all = await hardcover.editions(b.id, signal);
      if (signal.aborted) return;
      editions = all;
      book = b;
      await tick();
      lead?.focus();
    });

  function choose(edition: Edition | null): void {
    const { id, title, author, slug, imageUrl } = book!;
    const picture = edition?.imageUrl ?? imageUrl;
    onChoose({ id, title, ...(author ? { author } : {}), ...(slug ? { slug } : {}), ...(picture ? { imageUrl: picture } : {}), edition });
  }

  async function leave(): Promise<void> {
    const id = book?.id;
    book = null;
    await tick();
    list?.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus();
  }

  onMount(() => void search());
  onDestroy(() => running?.abort());
</script>

{#snippet picture(url: string | undefined)}
  <span class="hc-picture">{#if url}<img src={url} alt="" loading="lazy" referrerpolicy="no-referrer" />{:else}<Icon name="book" size={20} />{/if}</span>
{/snippet}

{#if book}
  <p class="hc-lead" tabindex="-1" bind:this={lead}>Which version of <strong>{book.title}</strong> do you have?</p>
  <ul class="hc-list">
    {#each offered as e (e.id)}
      <li>
        <button onclick={() => choose(e)}>
          {@render picture(e.imageUrl)}
          <span class="hc-text">
            {editionText(e)}
            {#if e === likely}<small>{isAudio ? 'Closest to your audiobook' : 'Ebook, like yours'}</small>{/if}
          </span>
        </button>
      </li>
    {/each}
    <li><button onclick={() => choose(null)}>{@render picture(undefined)}<span class="hc-text">Not sure<small>No version. Hardcover keeps its own choice.</small></span></button></li>
  </ul>
  <div class="hc-actions"><button onclick={() => void leave()}>Back</button></div>
{:else}
  <form role="search" class="hc-search" autocomplete="off" onsubmit={(e) => (e.preventDefault(), void search())}>
    <input type="search" aria-label="Search Hardcover" enterkeyhint="search" maxlength="200" bind:value={words} />
    <button type="submit" aria-label="Search"><Icon name="search" size={20} /></button>
  </form>
  <p class="visually-hidden" role="status">{busy ? 'Searching…' : found ? (found.length === 1 ? '1 book found' : `${found.length} books found`) : ''}</p>
  {#if found}
    {#if found.length === 0}<p class="notice">No books found. Try fewer words.</p>{/if}
    <ul class="hc-list" bind:this={list}>
      {#each found as b (b.id)}
        <li>
          <button data-id={b.id} aria-pressed={matched?.id === b.id} onclick={() => void open(b)}>
            {@render picture(b.imageUrl)}
            <span class="hc-text">{b.title}<small>{[b.author, b.year, b.hasAudio && 'audiobook', b.hasEbook && 'ebook'].filter(Boolean).join(', ')}</small></span>
          </button>
        </li>
      {/each}
    </ul>
  {:else if busy}
    <p class="notice" aria-hidden="true">Searching…</p>
  {/if}
  {#if onBack}<div class="hc-actions"><button onclick={onBack}>Back</button></div>{/if}
{/if}
{#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
