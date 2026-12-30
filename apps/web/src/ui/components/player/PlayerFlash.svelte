<script lang="ts">
  // Plan 6.1: what a key, a double tap or a held finger does, over the scene.
  // Not for screen readers, which have the buttons and hear them.
  import { flash } from '../../skip';
  import Icon from '../../icons/Icon.svelte';

  /** The speed while a finger is held. */
  let { faster }: { faster: number | null } = $props();
</script>

<div class="player-flash" aria-hidden="true">
  {#if faster !== null}
    <span class="pf pf-top">{faster}× while held</span>
  {:else if $flash?.kind === 'skip'}
    <span class={['pf', $flash.ms < 0 ? 'pf-left' : 'pf-right'].join(' ')}>
      <Icon name={$flash.ms < 0 ? 'back' : 'forward'} size={26} />
      {$flash.ms < 0 ? '−' : '+'}{Math.round(Math.abs($flash.ms) / 1000)} s
    </span>
  {:else if $flash?.kind === 'volume'}
    <span class="pf pf-top"><Icon name="volume" size={18} /> {$flash.percent}%</span>
  {/if}
</div>

<style>
  .player-flash {
    position: fixed;
    inset: 0;
    z-index: 3;
    pointer-events: none;
  }

  .pf {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 10px 16px;
    border: 1px solid var(--glass-border);
    border-radius: 999px;
    background: var(--surface-solid);
    color: var(--text);
    font-size: 15px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .pf-left {
    top: 38%;
    left: max(24px, 14%);
  }

  .pf-right {
    top: 38%;
    right: max(24px, 14%);
  }

  .pf-top {
    top: calc(64px + env(safe-area-inset-top, 0px));
    left: 50%;
    transform: translateX(-50%);
  }

  @media (min-width: 900px) {
    .pf-left {
      left: calc(var(--rail, 0px) + 14%);
    }
  }
</style>
