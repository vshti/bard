<script lang="ts">
  // "Where was I?" for an audiobook that was left weeks ago. Every other bar goes first.
  import { readable } from 'svelte/store';
  import Icon from '../icons/Icon.svelte';
  import { awayText, isLongAgo, LEAST_READ } from '../reader/recap';
  import { swallowSecondTap } from '../secondTap';
  import { tellWhereIWas } from '../spokenActs';
  import { controllerState, getAppContext, jumpOffer, justHidden, napOffer, positionMove, progressByBook, resetDone, spokenExplained } from '../stores/app';

  /** Listened on for so long, or somewhere else: they know where they are, or this isn't about it. */
  const STAYS_MS = 10 * 60_000;

  const ctx = getAppContext();
  const before = ctx?.spoken?.before ?? readable(null);
  const now = ctx?.spoken?.now ?? readable(null);
  const canExplain = ctx?.explain?.hasKey ?? readable(false);
  /** The book that it was answered for. */
  let answered = $state<string | null>(null);

  const offer = $derived.by(() => {
    const st = $controllerState;
    if (!$canExplain || !st || !$before || !$now || $before.bookId !== st.bookId || $now.bookId !== st.bookId || answered === st.bookId) return null;
    const { bookId, heardAt, bookMs } = $before;
    if (!isLongAgo(heardAt, Date.now()) || $progressByBook[bookId]?.finished || st.awaitingDecision || Math.abs(st.bookMs - bookMs) > STAYS_MS) return null;
    const { text } = $now;
    return text.unitsBefore(text.placeAt(bookMs)) < LEAST_READ ? null : { bookId, text, bookMs, says: awayText(heardAt, Date.now(), 'heard') };
  });

  function press(e: MouseEvent, act?: () => unknown): void {
    swallowSecondTap(e);
    void act?.();
    answered = $before?.bookId ?? null;
  }
  const quiet = (e: Event): void => e.stopPropagation();
</script>

<div role="status">{#if offer && !$spokenExplained && !$jumpOffer && !$positionMove && !$resetDone && !$napOffer && !$justHidden}
  <div class="moved-bar" role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    <span class="moved-text">{offer.says}</span>
    <button class="moved-undo" aria-haspopup="dialog" onclick={(e) => press(e, () => tellWhereIWas(ctx!, offer.bookId, offer.text, offer.bookMs))}>Where was I?</button>
    <button class="moved-close" aria-label="Dismiss" onclick={(e) => press(e)}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>
