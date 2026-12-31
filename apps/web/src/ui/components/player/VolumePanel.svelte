<script lang="ts">
  // Plan 1.3 Task 7: the volume panel — the slider (only where the platform
  // can set volume, A12) and the "boost quiet narration" switch of this book.
  // Opened from the tool row's Volume tool through `playerSheet`.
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

  function onBoost(e: Event): void {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    if (bookId) ctx?.services.setEffects(bookId, { volumeBoost: checked });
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
  <label class="vol-row vol-boost">
    <input type="checkbox" checked={$effectsNow.volumeBoost} onchange={onBoost} />
    <span>Boost quiet narration</span>
  </label>
  <p class="sheet-note">The boost is saved for this book only</p>
</div>