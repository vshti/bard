<script lang="ts">
  /** The reader's stars for a book that is matched on Hardcover, where they go. */
  import { onMount } from 'svelte';
  import { READ, type Hardcover, type Shelf } from '../../../app/hardcover';
  import { dayText, whyOf } from '../../hardcoverText';
  import { progressByBook } from '../../stores/app';

  let { hardcover, bookId }: { hardcover: Hardcover; bookId: string } = $props();
  const { account, links } = $derived(hardcover);
  const now = $derived(hardcover.stateOf($links[bookId], $progressByBook[bookId]));

  /** Whoever goes through them with a key or changes their mind sends one. */
  const REST_MS = 1_200;
  const HALVES = Array.from({ length: 10 }, (_, i) => (i + 1) / 2);

  let stars = $state<number | null>(null);
  let said = $state('');
  let there: Shelf | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  onMount(() => {
    if (now.match && $account) {
      hardcover.look(bookId).then(
        (shelf) => {
          there = shelf;
          stars ??= shelf?.rating ?? null;
        },
        () => {}, // the stars go later then
      );
    }
    return () => {
      if (timer !== undefined) void send();
    };
  });

  function choose(n: number): void {
    stars = n;
    said = '';
    clearTimeout(timer);
    timer = setTimeout(() => void send(), REST_MS);
  }

  async function send(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    const known = there?.status === READ ? there : now.shelf?.status === READ ? now.shelf : null;
    const began = known?.startedOn ?? there?.startedOn ?? now.shelf?.startedOn;
    const guessed: NonNullable<Shelf['guessed']> = [...(known?.guessed ?? []), ...(known?.finishedOn ? [] : (['finishedOn'] as const))];
    try {
      const result = await hardcover.setStatus(
        bookId,
        { status: READ, ...(began ? { startedOn: began } : {}), finishedOn: known?.finishedOn ?? dayText(), ...(guessed.length > 0 ? { guessed: [...new Set(guessed)] } : {}), rating: stars! },
        true,
      );
      if (timer === undefined) said = result === 'later' ? 'Hardcover gets your stars as soon as it answers.' : 'Your stars are on Hardcover.';
    } catch (e) {
      said = whyOf(e);
    }
  }
</script>

{#if $account && now.match}
  <fieldset class="stars">
    <legend class="visually-hidden">Your stars</legend>
    <div class="stars-row">
      <span class="stars-drawn" aria-hidden="true">{@render five()}</span>
      <span class="stars-drawn full" aria-hidden="true" style:clip-path={`inset(0 ${100 - (stars ?? 0) * 20}% 0 0)`}>{@render five()}</span>
      {#each HALVES as n (n)}
        <input type="radio" name="ending-stars" value={n} aria-label={`${n} ${n === 1 ? 'star' : 'stars'}`} checked={stars === n} onchange={() => choose(n)} />
      {/each}
    </div>
    <p role="status">{said || 'Your stars go to Hardcover, and mark it as read there.'}</p>
  </fieldset>
{/if}

{#snippet five()}
  {#each { length: 5 } as _, i (i)}
    <svg viewBox="0 0 24 24"><path d="M12 2.8l2.85 5.78 6.38.93-4.62 4.5 1.09 6.35L12 17.36l-5.7 3 1.09-6.35-4.62-4.5 6.38-.93z" /></svg>
  {/each}
{/snippet}

<style>
  .stars {
    margin: 22px 0 0;
    padding: 0;
    border: 0;
  }

  .stars-row {
    position: relative;
    display: grid;
    grid-template-columns: repeat(10, 23px);
    width: max-content;
    height: 46px;
    margin: 0 auto;
    border-radius: 12px;
  }

  .stars-row:focus-within:has(:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }

  .stars-drawn {
    position: absolute;
    inset: 0;
    display: flex;
    pointer-events: none;
  }

  svg {
    width: 46px;
    padding: 4px;
    fill: none;
    stroke: var(--text-dim);
    stroke-width: 1.4;
    stroke-linejoin: round;
  }

  .full svg {
    fill: var(--accent);
    stroke: var(--accent);
  }

  input {
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }

  p {
    margin: 8px 0 0;
    color: var(--text-dim);
    font-size: 13px;
  }

  :global(html.e-ink) svg {
    stroke: currentColor;
  }

  :global(html.e-ink) .full svg {
    fill: currentColor;
  }
</style>
