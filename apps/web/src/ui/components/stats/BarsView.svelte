<script lang="ts">
  /** Plan 8: the days of a week, or the months of a year, as bars. */
  import { secsOf, type Listed } from '../../../core/stats/sums';
  import { linesFor, lineText, within, type Part } from '../../allStats';
  import { durationText } from '../../bookStats';

  let { parts, days, today, chosen, onPick }: { parts: Part[]; days: Map<number, Listed[]>; today: number; chosen: number | null; onPick: (p: Part) => void } = $props();

  const bars = $derived(
    parts.map((part) => {
      const list = within(days, part.from, part.to);
      return { part, heard: secsOf(list, 'L'), read: secsOf(list, 'R') };
    }),
  );
  const top = $derived(Math.max(60, ...bars.map((b) => b.heard + b.read)) * 1.04);
</script>

<div class="stats-plot" data-no-drag>
  {#each linesFor(top) as at (at)}<div class="stats-line" style:bottom={`${(at / top) * 100}%`} aria-hidden="true"><span>{lineText(at)}</span></div>{/each}
  <div class="stats-bars">
    {#each bars as { part, heard, read } (part.from)}
      <button aria-pressed={chosen === part.from} aria-label={`${part.name}: listened ${durationText(heard)}, read ${durationText(read)}`} disabled={part.from > today} onclick={() => onPick(part)}>
        {#if read > 0}<i class="read" style:height={`${(read / top) * 100}%`}></i>{/if}
        {#if heard > 0}<i class="heard" style:height={`${(heard / top) * 100}%`}></i>{/if}
      </button>
    {/each}
  </div>
</div>
<div class="stats-bar-names" aria-hidden="true">{#each bars as { part } (part.from)}<span>{part.short}</span>{/each}</div>
