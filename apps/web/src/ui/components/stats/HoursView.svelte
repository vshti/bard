<script lang="ts">
  /** Plan 8: at what time of day somebody listens and reads. */
  import { byHour, DAY_STARTS, type Listed } from '../../../core/stats/sums';
  import { durationText, habitText, hourText } from '../../bookStats';

  let { list }: { list: Listed[] } = $props();
  let chosen = $state<number | null>(null);

  const heard = $derived(byHour(list, 'L'));
  const read = $derived(byHour(list, 'R'));
  const most = $derived(Math.max(1, ...heard.map((h, i) => h + read[i]!)));
  const nameOf = (i: number): string => `${hourText((i + DAY_STARTS) % 24)} to ${hourText((i + DAY_STARTS + 1) % 24)}`;
  const saidOf = (i: number): string => `listened ${durationText(heard[i]!)}, read ${durationText(read[i]!)}`;
</script>

<p class="stat-text" role="status">{chosen === null ? habitText(list) : `From ${nameOf(chosen)}: ${saidOf(chosen)}.`}</p>
<div class="stat-hours" data-no-drag>
  {#each heard as h, i (i)}
    <button aria-pressed={chosen === i} aria-label={`${nameOf(i)}: ${saidOf(i)}`} onclick={() => (chosen = chosen === i ? null : i)}>
      {#if read[i]! > 0}<i class="read" style:height={`${(read[i]! / most) * 100}%`}></i>{/if}
      {#if h > 0}<i class="heard" style:height={`${(h / most) * 100}%`}></i>{/if}
    </button>
  {/each}
</div>
<div class="stat-hour-names" aria-hidden="true">{#each ['4 AM', '8 AM', 'Noon', '4 PM', '8 PM', '12 AM'] as name (name)}<span>{name}</span>{/each}</div>
