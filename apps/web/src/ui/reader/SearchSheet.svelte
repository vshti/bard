<script lang="ts">
  /** Plan 4.2 Task 6: search in the book. */
  import type { Hit } from '../../core/reading/bookText';
  import Sheet from '../components/Sheet.svelte';
  import type { BookSearch } from './bookSearch';

  let {
    open,
    search,
    groupOf,
    pageOfHit,
    onPick,
    onClose,
  }: {
    open: boolean;
    search: BookSearch;
    /** The name of the part of the book that a hit is in. */
    groupOf: (hit: Hit) => string;
    pageOfHit: (hit: Hit) => number;
    onPick: (hit: Hit) => void;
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

  $effect(() => {
    if (!open) return;
    search.resume();
    return () => search.pause();
  });
</script>

<Sheet {open} title="Search in this book" {onClose}>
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
    {#if $search.state === 'searching'}Searching…{:else if $search.state === 'done' && groups.length === 0}Nothing found{/if}
  </p>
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
</Sheet>
