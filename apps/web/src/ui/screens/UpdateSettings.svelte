<script lang="ts">
  /** Settings: which version of the app this is, and whether there is a newer one. */
  import { onMount } from 'svelte';
  import { appUpdate, lookForUpdate, updateNow, versionText } from '../../app/appUpdate';
  import type { AppUpdates } from '../../platform/types';
  import type { AppContext } from '../stores/app';
  import { updateText } from '../updateText';

  let { ctx, updates }: { ctx: AppContext; updates: AppUpdates } = $props();
  let version = $state('');
  let looked = $state<'' | 'looking' | 'newest' | 'offline'>('');
  onMount(() => void updates.version().then((v) => (version = v), () => {}));

  const u = $derived($appUpdate);
  const busy = $derived(u.is === 'loading' || u.is === 'installing');
  const says = $derived(u.is !== 'none' ? updateText(u) : looked === 'newest' ? 'This is the newest version.' : looked === 'offline' ? "Bard couldn't look for a new version. Check your connection." : '');

  async function look(): Promise<void> {
    looked = 'looking';
    looked = await lookForUpdate(updates).then((is) => (is ? '' : 'newest'), () => 'offline');
  }
</script>

<div class="set-dict">
  <span class="set-label">Version of Bard<small class="set-small">{version && versionText(version)}</small><small class="set-small" role="status">{says}</small></span>
  {#if u.is === 'none'}
    <button disabled={looked === 'looking'} onclick={() => void look()}>{looked === 'looking' ? 'Looking…' : 'Check for updates'}</button>
  {:else}
    <button class="primary" disabled={busy} onclick={() => void updateNow(ctx)}>{u.is === 'failed' ? 'Try again' : 'Update'}</button>
  {/if}
</div>
{#if u.is === 'failed' && u.why === 'not-allowed'}
  <p class="set-note">Android asks once whether Bard may install apps. If its switch is grey, turn off Auto Blocker in Android's Settings, under Security and privacy.</p>
{/if}
