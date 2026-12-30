<script lang="ts">
  /** The order of the Library page and all its filters. What is chosen counts at once: the books behind it can be seen. */
  import { isChosen, SORTS, tagOptions, toggleTag, type ChoiceState, type LibraryChoice, type LibrarySort, type TagGroup } from '../libraryChoice';
  import Sheet from './Sheet.svelte';

  let {
    open,
    libState,
    choice,
    sort,
    kinds,
    statuses,
    downloads,
    result,
    onChoice,
    onSort,
    onReset,
    onClose,
  }: {
    open: boolean;
    libState: ChoiceState;
    choice: LibraryChoice;
    sort: LibrarySort;
    kinds: Array<{ id: NonNullable<LibraryChoice['kind']>; label: string }>;
    statuses: Array<{ id: NonNullable<LibraryChoice['status']>; label: string }>;
    downloads: boolean;
    /** "23 books". */
    result: string;
    onChoice: (c: LibraryChoice) => void;
    onSort: (s: LibrarySort) => void;
    onReset: () => void;
    onClose: () => void;
  } = $props();

  const GROUPS: Array<{ id: TagGroup; name: string }> = [
    { id: 'genres', name: 'Genres' },
    { id: 'moods', name: 'Moods' },
    { id: 'authors', name: 'Authors' },
  ];
  /** So many show at first. */
  const FEW = 10;
  let all = $state<Record<TagGroup, boolean>>({ genres: false, moods: false, authors: false });

  const order = $derived(SORTS.find((s) => s.by === sort.by));
  const ways = $derived(order?.ways);
  const groups = $derived(
    GROUPS.map((g) => {
      const options = open ? tagOptions(libState, choice, g.id) : [];
      // What is chosen stays in sight.
      return { ...g, options, shown: all[g.id] ? options : options.filter((o, i) => i < FEW || isChosen(choice, g.id, o.tag)) };
    }).filter((g) => g.options.length > 0),
  );
  const hasTags = $derived(Object.values(libState.tags).some((t) => t.genres?.length || t.moods?.length));
  function pickTag(group: TagGroup, tag: string): void {
    // Or a button beyond the first few would go from under the finger.
    if (isChosen(choice, group, tag)) all[group] = true;
    onChoice(toggleTag(choice, group, tag));
  }
</script>

{#snippet pick(label: string, on: boolean, act: () => void, count?: number)}
  <button class="pick" aria-pressed={on} onclick={act}>
    {label}{#if count !== undefined}<span class="pick-count" aria-label={`, ${count} ${count === 1 ? 'book' : 'books'}`}>{count}</span>{/if}
  </button>
{/snippet}

<Sheet {open} clear side title="Sort and filter" aside={result} {onClose}>
  <div class="library-sheet">
    <p class="visually-hidden" role="status">{result}</p>
    {#if !choice.series}
      <h3 id="sort-by">Sort by</h3>
      <div class="picks" role="group" aria-labelledby="sort-by">
        {#each SORTS as s (s.by)}{@render pick(s.name, sort.by === s.by, () => onSort({ by: s.by, turned: false }))}{/each}
      </div>
      {#if ways}
        <div class="picks" role="group" aria-label="Direction">
          {#each ways as way, i (way)}{@render pick(way, sort.turned === (i === 1), () => onSort({ by: sort.by, turned: i === 1 }))}{/each}
        </div>
        {#if order?.note}<p class="library-note">{order.note}</p>{/if}
      {/if}
    {/if}

    {#if kinds.length > 0}
      <h3 id="filter-kind">Kind</h3>
      <div class="picks" role="group" aria-labelledby="filter-kind">
        {#each kinds as k (k.id)}{@render pick(k.label, choice.kind === k.id, () => onChoice({ ...choice, kind: choice.kind === k.id ? null : k.id }))}{/each}
      </div>
    {/if}

    <h3 id="filter-status">Status</h3>
    <div class="picks" role="group" aria-labelledby="filter-status">
      {#each statuses as s (s.id)}{@render pick(s.label, choice.status === s.id, () => onChoice({ ...choice, status: choice.status === s.id ? null : s.id }))}{/each}
      {#if downloads}{@render pick('Downloaded', choice.downloaded, () => onChoice({ ...choice, downloaded: !choice.downloaded }))}{/if}
    </div>

    {#each groups as g (g.id)}
      <h3 id={`filter-${g.id}`}>{g.name}</h3>
      <div class="picks" role="group" aria-labelledby={`filter-${g.id}`}>
        {#each g.shown as o (o.tag.trim().toLowerCase())}{@render pick(o.tag, isChosen(choice, g.id, o.tag), () => pickTag(g.id, o.tag), o.count)}{/each}
      </div>
      {#if g.options.length > FEW}
        <button class="link" aria-expanded={all[g.id]} onclick={() => (all[g.id] = !all[g.id])}>
          {all[g.id] ? 'Show fewer' : `Show all ${g.options.length} ${g.name.toLowerCase()}`}
        </button>
      {/if}
    {/each}
    {#if !hasTags}<p class="library-note">Genres and moods show here once a book has them, from Hardcover or from Edit book.</p>{/if}

    <div class="library-sheet-end">
      <button onclick={onReset}>Reset</button>
      <button class="primary" onclick={onClose}>Show {result}</button>
    </div>
  </div>
</Sheet>
