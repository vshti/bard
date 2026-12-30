<script lang="ts">
  /** Plan 4.2 Task 6: search in the book. */
  import { MOST_HITS, type Hit } from '../../core/reading/bookText';
  import SheetOrPanel from './SheetOrPanel.svelte';
  import type { BookSearch } from './bookSearch';

  let {
    open,
    docked = false,
    search,
    groupOf,
    pageOfHit,
    onPick,
    onLookUp = undefined,
    onClose,
  }: {
    open: boolean;
    /** In the side panel. */
    docked?: boolean;
    search: BookSearch;
    /** The name of the part of the book that a hit is in. */
    groupOf: (hit: Hit) => string;
    pageOfHit: (hit: Hit) => number;
    onPick: (hit: Hit) => void;
    onLookUp?: (word: string) => void;
    onClose: () => void;
  } = $props();

  const groups = $derived.by(() => {
    const out: Array<{ name: string; hits: Hit[] }> = [];
    for (const { hits } of $search.found) {
      for (const hit of hits) {
        const name = groupOf(hit);
        if (out.at(-1)?.name !== name) out.push({ name, hits: [] });
        out.at(-1)!.hits.push(hit);
      }
    }
    return out;
  });

  /** One word: it can be looked up without holding it on the page. */
  const single = $derived(/^\p{L}[\p{L}\p{M}'’-]{0,59}$/u.exec($search.query.trim())?.[0] ?? null);
  const count = $derived($search.found.reduce((sum, { hits }) => sum + hits.length, 0));
  const note = $derived.by(() => {
    const { state, notHere } = $search;
    if (state === 'searching') return 'Searching…';
    if (state === 'short') return '';
    const found = count === 0 ? 'Nothing found' : count >= MOST_HITS ? `The first ${MOST_HITS} are shown` : '';
    const left = notHere === 0 ? '' : `${notHere === 1 ? "1 chapter isn't" : `${notHere} chapters aren't`} on this device yet and couldn't be searched`;
    return [found, left].filter(Boolean).join('. ');
  });

  $effect(() => {
    if (!open) return;
    search.resume();
    return () => search.pause();
  });
</script>

<SheetOrPanel {docked} {open} title="Search in this book" {onClose}>
  <input
    class="reader-search"
    type="search"
    aria-label="Search in this book"
    placeholder="Search in this book"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    enterkeyhint="search"
    value={$search.query}
    oninput={(e) => search.type(e.currentTarget.value)}
    onkeydown={(e) => {
      if (e.key === 'Enter') e.currentTarget.blur();
    }}
  />
  <p class="reader-note" role="status">
    {note}
  </p>
  {#if single && onLookUp}<button class="word-again" onclick={() => onLookUp(single)}>Look up “{single}”</button>{/if}
  {#each groups as group, g (g)}
    <h3 class="reader-group">{group.name}</h3>
    <ul class="reader-rows">
      {#each group.hits as hit, i (i)}
        <li>
          <button class="reader-row reader-hit" onclick={() => onPick(hit)}>
            <span class="reader-row-name">{hit.before}<b>{hit.match}</b>{hit.after}</span>
            <span class="reader-row-page">{pageOfHit(hit)}</span>
          </button>
        </li>
      {/each}
    </ul>
  {/each}
</SheetOrPanel>
