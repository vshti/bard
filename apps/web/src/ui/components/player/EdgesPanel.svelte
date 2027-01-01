<script lang="ts">
  /** How long the opening and the credits are that the player leaves out, for the whole series of the open book. */
  import { edgesOf, LONGEST_EDGE_MS, type Edges } from '../../../core/library/edges';
  import { formatClock } from '../../libraryView';
  import { bookEdges, controllerState, getAppContext, indexEntries, library } from '../../stores/app';
  import { drawnState } from '../../stores/drawnState';

  const STEP_MS = 5_000;

  const ctx = getAppContext();
  const st = $derived($drawnState);
  const book = $derived($library.books[st?.bookId ?? '']);
  const series = $derived($library.series[book?.seriesId ?? '']?.title);
  const edges = $derived(edgesOf($bookEdges, $library, st?.bookId ?? ''));
  /** Only then is it known where the credits begin. */
  const isMeasured = $derived.by(() => {
    const entry = $indexEntries[st?.bookId ?? ''];
    return !!entry && !entry.unread && !entry.durationEstimated;
  });

  let failed = $state(false);
  async function set(to: Partial<Edges>): Promise<void> {
    if (!st?.bookId) return;
    failed = false;
    await ctx?.services.setEdges(st.bookId, to).catch(() => (failed = true));
  }

  const spentMs = (which: keyof Edges, s: { bookMs: number; totalMs: number }): number => (which === 'openingMs' ? s.bookMs : s.totalMs - s.bookMs);
  const isNear = (which: keyof Edges): boolean => {
    const ms = st ? spentMs(which, st) : 0;
    return ms >= 1_000 && ms <= Math.min(LONGEST_EDGE_MS, st!.totalMs / 3);
  };
  function setHere(which: keyof Edges): void {
    const now = $controllerState; // on an e-ink screen, later than what is drawn
    if (now) void set({ [which]: spentMs(which, now) });
  }
</script>

{#snippet edge(which: keyof Edges, name: string, here: string, hint: string)}
  <section class="edge" aria-label={name}>
    <div class="edge-row">
      <span class="edge-name">{name}</span>
      <span class="edge-length">{edges[which] > 0 ? `Skips ${formatClock(edges[which])}` : 'Plays'}</span>
      <button class="speed-step" aria-label={`${name}: 5 seconds less`} disabled={edges[which] <= 0} onclick={() => void set({ [which]: edges[which] - STEP_MS })}>−</button>
      <button class="speed-step" aria-label={`${name}: 5 seconds more`} onclick={() => void set({ [which]: edges[which] + STEP_MS })}>+</button>
    </div>
    {#if isNear(which) || edges[which] > 0}
      <div class="sheet-actions">
        {#if isNear(which)}<button onclick={() => setHere(which)}>{here}</button>{/if}
        {#if edges[which] > 0}<button onclick={() => void set({ [which]: 0 })}>Don't skip</button>{/if}
      </div>
    {:else}
      <p class="sheet-note">{hint}</p>
    {/if}
  </section>
{/snippet}

{#if st && book}
  <div class="edges">
    {@render edge('openingMs', 'Opening', 'The story starts here', 'Set it with − and +. Or listen to where the story starts, then open this again.')}
    {#if isMeasured}
      {@render edge('creditsMs', 'Credits', 'The credits start here', 'Set it with − and +. Or go to where the credits start, then open this again.')}
    {/if}
  </div>
  <p class="sheet-note">{series ? `For all audiobooks in ${series}` : 'For this book'}. A part you go to yourself still plays.</p>
  {#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
{/if}

<style>
  .edges {
    display: flex;
    flex-direction: column;
    gap: 20px;
    min-width: min(300px, 100%);
  }

  .edge-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
  }

  .edge-name {
    font-weight: 600;
  }

  .edge-length {
    flex: 1;
    color: var(--text-dim);
    font-variant-numeric: tabular-nums;
  }

  .edge .sheet-note,
  .edge .sheet-actions {
    margin-top: 0;
  }
</style>
