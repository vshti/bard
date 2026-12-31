<script lang="ts">
  // Plan 1.7 Task 5: pulled down from the top of the page, by finger or mouse,
  // an indicator follows; let go from THRESHOLD_PX on, it refreshes.
  import { onDestroy, type Snippet } from 'svelte';
  import { get } from 'svelte/store';
  import { DRAG_SLOP_PX, draggable, type DragOptions } from '../gestures/drag';
  import { playerLayer, reducedMotion, settleMs } from '../playerLayer';
  import { eInk } from '../stores/eInk';
  import { isSelecting } from '../stores/selection';
  import Icon from '../icons/Icon.svelte';

  let { onRefresh, busy, children }: { onRefresh: () => Promise<void>; busy: boolean; children: Snippet } = $props();

  /** Of the finger's travel; the indicator goes half as far. */
  const THRESHOLD_PX = 80;
  const OVERLAYS = '.sheet, .sheet-backdrop, .popover, .popover-backdrop';

  let travel = $state(0);
  /** Ms of the way back; 0 while it follows the finger. */
  let back = $state(0);
  let timer: ReturnType<typeof setTimeout> | undefined;
  /**
   * It is refreshing, or a still finger chose a book (long press), or a menu lies over: this
   * drag pulls nothing. But it is one, so that its release clicks nothing.
   */
  let blocked = false;

  const ready = $derived(travel >= THRESHOLD_PX);

  const overlaid = (): boolean => document.querySelector(OVERLAYS) !== null;

  function settle(): void {
    if (travel === 0) return;
    const ms = reducedMotion() ? 0 : settleMs(Math.min(1, travel / THRESHOLD_PX));
    travel = 0;
    back = ms;
    if (ms) timer = setTimeout(() => (back = 0), ms);
  }

  const pull: DragOptions = {
    direction: 'down',
    // iOS rubber-banding reads below 0.
    canStart: () => window.scrollY <= 0 && get(playerLayer.phase) === 'closed' && !overlaid(),
    length: () => THRESHOLD_PX,
    onStart: () => {
      clearTimeout(timer);
      back = 0;
      blocked = busy || overlaid() || isSelecting();
    },
    onMove: (distance) => {
      if (!blocked) travel = distance > 0 ? distance + DRAG_SLOP_PX : 0;
    },
    // The way alone decides, not a flick.
    onEnd: () => {
      const go = ready && !busy;
      settle();
      // A failure is for the screen that refreshes; here it only must not go unhandled.
      if (go) void onRefresh().catch(() => {});
    },
    onCancel: settle,
  };

  onDestroy(() => clearTimeout(timer));
</script>

<div {@attach draggable(() => pull)}>
  {#if $eInk ? ready : travel > 0 || back > 0}
    <div
      class={['pull-indicator', ready ? 'ready' : '', back ? 'back' : '']}
      aria-hidden="true"
      style:transform={`translateY(${($eInk ? THRESHOLD_PX : travel) / 2}px)`}
      style:opacity={$eInk ? 1 : Math.min(1, travel / (THRESHOLD_PX / 2))}
      style:transition-duration={back ? `${back}ms` : null}
    >
      <Icon name={ready ? 'refresh' : 'chevron-down'} size={18} />
    </div>
  {/if}
  {@render children()}
</div>
