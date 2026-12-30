<script lang="ts">
  /** Plan 8: a month as a calendar. Each day shows the book that had most of it. */
  import { dateOf, secsOf, type Listed } from '../../../core/stats/sums';
  import { byBook, dayName, type Part, type Span } from '../../allStats';
  import { durationText } from '../../bookStats';
  import Icon from '../../icons/Icon.svelte';
  import CoverArt from '../CoverArt.svelte';

  let {
    span, days, today, chosen, hidden, titleOf, isTall, onPick,
  }: {
    span: Span;
    days: Map<number, Listed[]>;
    today: number;
    chosen: number | null;
    hidden: ReadonlySet<string>;
    titleOf: (id: string) => string;
    isTall: (id: string) => boolean;
    onPick: (p: Part) => void;
  } = $props();

  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const cells = $derived(
    Array.from({ length: span.to - span.from + 1 }, (_, i) => {
      const day = span.from + i;
      const list = days.get(day) ?? [];
      return { day, date: i + 1, name: dayName(day), book: byBook(list, hidden)[0], heard: secsOf(list, 'L'), read: secsOf(list, 'R') };
    }),
  );
</script>

<div class="stats-month" data-no-drag>
  {#each WEEKDAYS as name (name)}<span aria-hidden="true">{name.slice(0, 1)}</span>{/each}
  {#each cells as { day, date, name, book, heard, read }, i (day)}
    <button
      style:grid-column-start={i === 0 ? ((dateOf(day).getDay() + 6) % 7) + 1 : undefined}
      class={{ today: day === today }}
      aria-pressed={chosen === day}
      aria-label={`${name}: ${book ? `${durationText(heard + read)}, mostly ${book.id === null ? 'a hidden book' : titleOf(book.id)}` : 'nothing'}`}
      disabled={!book}
      onclick={() => onPick({ from: day, to: day, short: '', name })}
    >
      {date}
      {#if book}
        {#if book.id === null}<span class="stats-day-cover stats-hidden"><Icon name="eye-off" size={16} /></span>
        {:else}<CoverArt bookId={book.id} title={titleOf(book.id)} ebook={isTall(book.id)} class="stats-day-cover" />{/if}
        <span class="stat-split">{#if heard > 0}<i class="heard" style:flex={heard}></i>{/if}{#if read > 0}<i class="read" style:flex={read}></i>{/if}</span>
      {/if}
    </button>
  {/each}
</div>
