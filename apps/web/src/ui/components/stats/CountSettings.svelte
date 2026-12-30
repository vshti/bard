<script lang="ts">
  /** Plan 9: whether Bard counts, and what of it shows. */
  import type { Settings } from '../../stores/app';
  import { getAppContext, settings } from '../../stores/app';
  import Sheet from '../Sheet.svelte';

  let { open, onClose }: { open: boolean; onClose: () => void } = $props();

  let failed = $state(false);

  function persist(patch: Partial<Settings>): void {
    void getAppContext()?.persistSettings({ ...$settings, ...patch });
  }
  async function deleteAll(): Promise<void> {
    if (!window.confirm('Delete all statistics, on all your devices? This can’t be undone. Your places in your books stay.')) return;
    failed = false;
    try {
      const { stats } = getAppContext()!;
      await stats.store.deleteAll();
      void stats.sync();
      onClose();
    } catch {
      failed = true;
    }
  }
</script>

<Sheet {open} side title="Statistics settings" {onClose}>
  <label class="set-check">
    <input type="checkbox" aria-describedby="count-note" checked={$settings.countReading} onchange={(e) => persist({ countReading: e.currentTarget.checked })} />
    <span>Count my reading and listening</span>
  </label>
  <p class="set-note" id="count-note">Kept in your own Drive, about 0.4 MB a year.</p>
  <label class="set-check">
    <input type="checkbox" checked={$settings.showDaysInRow} onchange={(e) => persist({ showDaysInRow: e.currentTarget.checked })} />
    <span>Days in a row</span>
  </label>
  <button class="stat-delete" onclick={() => void deleteAll()}>Delete all statistics</button>
  {#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
</Sheet>
