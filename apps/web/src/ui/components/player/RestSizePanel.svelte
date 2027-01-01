<script lang="ts">
  /** How large the player is while its controls are hidden. The player behind shows it as it changes. */
  import { controlsMode, restSize } from '../../stores/playerPrefs';
</script>

<div class="rest-size">
  <input type="range" aria-label="Size without controls" data-own-arrows min="0" max="100" step="5" bind:value={$restSize} />
  <div class="rest-size-ends" aria-hidden="true"><span>Normal</span><span>Largest</span></div>
</div>
<p class="sheet-note">
  {#if $controlsMode === 'pin'}
    Your controls always show. Choose Auto-hide or Hidden in the menu to use this size.
  {:else}
    The cover, the title and the text grow while the controls are hidden.
  {/if}
</p>
