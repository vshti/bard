<script lang="ts">
  /** Plan 4b: all black, then all white, which takes the traces of old pages off an e-ink screen. Every press goes through it. */
  const STEP_MS = 150;
  let step = $state<'black' | 'white' | 'done'>('black');
  $effect(() => {
    const timers = [setTimeout(() => (step = 'white'), STEP_MS), setTimeout(() => (step = 'done'), 2 * STEP_MS)];
    return () => timers.forEach(clearTimeout);
  });
</script>

{#if step !== 'done'}<div class="screen-clearer" style:background={step} aria-hidden="true"></div>{/if}

<style>
  .screen-clearer {
    position: fixed;
    inset: 0;
    z-index: 100;
    pointer-events: none;
  }
</style>
