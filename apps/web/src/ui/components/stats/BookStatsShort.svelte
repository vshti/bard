<script lang="ts">
  /** Plan 9: a book's statistics in its details, in short. */
  import { byHour } from '../../../core/stats/sums';
  import { durationText, peakText, times, type BookStats, type Mark } from '../../bookStats';
  import Icon from '../../icons/Icon.svelte';
  import ShareView from './ShareView.svelte';

  let { stats, marks, onAll }: { stats: BookStats; marks: Mark[]; onAll: () => void } = $props();
  const when = $derived(peakText(byHour(stats.list)));
</script>

<section class="details-part details-stats" aria-label="Your reading">
  <h3>Your reading</h3>
  {#if stats.share && (stats.list.length > 0 || stats.share.guess)}<ShareView {stats} share={stats.share} {marks} />{/if}
  <p class="stat-text">
    {#if stats.secs > 0}{durationText(stats.secs)} on {times(stats.days, 'day')}{when ? `, mostly between ${when}` : ''}.
    {:else if stats.secsBefore > 0}Nothing since the book began anew, {durationText(stats.secsBefore)} before that.
    {:else if !stats.share?.guess}Bard hasn’t counted this book yet. You can say roughly how you went through it.{/if}
  </p>
  <button class="stat-all" onclick={onAll}>See all <Icon name="chevron-right" size={16} /></button>
</section>
