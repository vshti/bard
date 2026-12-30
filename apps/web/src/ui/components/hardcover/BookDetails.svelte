<script lang="ts">
  /** Plan 5, part 2: what Hardcover says of the book. */
  import type { Details } from '../../../app/hardcover';

  let { details }: { details: Omit<Details, 'askedOn' | 'bookId' | 'editionId'> } = $props();

  /** A long description starts closed. */
  const LONG = 280;
  let all = $state(false);
  const long = $derived((details.description?.length ?? 0) > LONG);
  const facts = $derived(
    [
      details.series,
      details.year && `First published ${details.year}`,
      details.rating && `${details.rating.toFixed(1)} of 5${details.ratings ? ` from ${details.ratings.toLocaleString('en')} ${details.ratings === 1 ? 'reader' : 'readers'}` : ''}`,
      details.narrators && `Read by ${details.narrators.join(', ')}`,
    ].filter(Boolean),
  );
</script>

{#snippet tags(name: string, list: string[] | undefined)}
  {#if list}
    <h3>{name}</h3>
    <ul class="hc-tags">
      {#each list as t (t)}<li>{t}</li>{/each}
    </ul>
  {/if}
{/snippet}

<div class="hc-details">
  {#each facts as fact (fact)}<p class="hc-fact">{fact}</p>{/each}
  {#if details.description}
    <p class={['hc-description', long && !all ? 'cut' : '']}>{details.description}</p>
    {#if long}<button class="link" aria-expanded={all} onclick={() => (all = !all)}>{all ? 'Show less' : 'Show more'}</button>{/if}
  {/if}
  {@render tags('Genres', details.genres)}
  {@render tags('Moods', details.moods)}
  {#if facts.length === 0 && !details.description && !details.genres && !details.moods}<p class="hc-fact">Hardcover has no details of this book yet.</p>{/if}
</div>
