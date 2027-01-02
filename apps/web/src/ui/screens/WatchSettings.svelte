<script lang="ts">
  /** A Garmin watch as a remote. Its app shows a code, and the same code is here before it may do anything. */
  import { onMount } from 'svelte';
  import type { Watch, WatchLink } from '../../platform/types';

  const LOOK_MS = 2000;
  const GUIDE = 'https://github.com/vshti/bard/blob/main/docs/garmin-watch.md';

  let { link }: { link: WatchLink } = $props();

  let watch = $state.raw<Watch | null>(null);
  const look = async (): Promise<void> => void (watch = await link.look().catch(() => null));
  onMount(() => {
    void look();
    // A watch asks at any time.
    const timer = setInterval(() => void (watch?.on && document.visibilityState === 'visible' && look()), LOOK_MS);
    return () => clearInterval(timer);
  });

  async function change(box: HTMLInputElement): Promise<void> {
    await link.set(box.checked).catch(() => {});
    await look();
    box.checked = watch?.on === true;
  }
  async function allow(code: string): Promise<void> {
    await link.allow(code).catch(() => false);
    await look();
  }
  async function forget(): Promise<void> {
    await link.forget().catch(() => {});
    await look();
  }
</script>

{#if watch}
  <label class="set-check">
    <input type="checkbox" aria-describedby="watch-note" checked={watch.on} onchange={(e) => void change(e.currentTarget)} />
    <span>Garmin watch as a remote</span>
  </label>
  <p class="set-note" id="watch-note">
    See the chapter and the time left on your watch, and play, skip, bookmark or set the sleep timer there. It needs Bard's app on the watch:
    <a href={GUIDE} target="_blank" rel="noopener">how to set it up</a>. While this is on, a silent notification keeps Bard ready.
  </p>
  <div role="status">
    {#if watch.on && watch.code}
      <div class="set-dict">
        <span class="set-label">A watch shows {watch.code}<small class="set-small">Allow it only if that is the code on your watch.</small></span>
        <button onclick={() => void allow(watch!.code!)}>Allow</button>
      </div>
    {:else if watch.on && watch.watches === 0}
      <p class="set-note">Open Bard on your watch now. Its code will show here.</p>
    {/if}
  </div>
  {#if watch.on && watch.watches > 0}
    <div class="set-dict">
      <span class="set-label">{watch.watches === 1 ? 'Your watch is connected' : `${watch.watches} watches are connected`}</span>
      <button onclick={() => void forget()}>Remove</button>
    </div>
  {/if}
{/if}
