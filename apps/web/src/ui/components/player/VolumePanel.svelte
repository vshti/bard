<script lang="ts">
  // Plan 1.3 Task 7: the volume panel — the slider (only where the platform
  // can set volume, A12) and the switches of this book: "boost quiet narration" and "calm loud scenes".
  // Opened from the tool row's Volume tool through `playerSheet`.
  import type { Effects } from '../../../core/library/bookSound';
  import { controllerState, effectsNow, getAppContext, volumeRev } from '../../stores/app';

  const ctx = getAppContext();
  const canSetVolume = $derived(ctx?.controller.canSetVolume ?? false);
  const bookId = $derived($controllerState?.bookId);
  let vol = $state(ctx?.controller.volume ?? 1);

  function onSlider(e: Event): void {
    const value = Number((e.currentTarget as HTMLInputElement).value);
    ctx?.controller.setVolume(value);
    volumeRev.update((n) => n + 1);
  }

  function choose(effects: Partial<Effects>): void {
    if (bookId) ctx?.services.setEffects(bookId, effects);
  }
</script>

<div class="vol-panel">
  {#if canSetVolume}
    <label class="vol-row">
      <span class="vol-name">Volume</span>
      <input
        type="range"
        aria-label="Volume"
        data-own-arrows
        min="0"
        max="1"
        step="0.05"
        bind:value={vol}
        oninput={onSlider}
      />
    </label>
  {/if}
  <label class="set-check vol-boost">
    <input type="checkbox" checked={$effectsNow.volumeBoost} onchange={(e) => choose({ volumeBoost: e.currentTarget.checked })} />
    <span>Boost quiet narration</span>
  </label>
  <label class="set-check vol-boost">
    <input type="checkbox" aria-label="Calm loud scenes" aria-describedby="vol-calm" checked={$effectsNow.calmLoud} onchange={(e) => choose({ calmLoud: e.currentTarget.checked })} />
    <span>Calm loud scenes<small id="vol-calm">Loud battles and music play quieter</small></span>
  </label>
  <p class="sheet-note">Both are saved for this book only</p>
</div>
