<script lang="ts">
  /** A new version of the Android or Windows app. Nothing happens before the listener asks for it, and what plays goes on until it is here. */
  import { appUpdate, updateDismissed, updateNow } from '../../app/appUpdate';
  import { updateText } from '../updateText';
  import { getAppContext } from '../stores/app';
  import Icon from '../icons/Icon.svelte';

  const u = $derived($appUpdate);
  const busy = $derived(u.is === 'loading' || u.is === 'installing');
</script>

{#if u.is !== 'none' && $updateDismissed !== u.version}
  <div class="update-toast" role="status" aria-live={u.is === 'loading' && u.part > 0 ? 'off' : 'polite'}>
    <span>{updateText(u)}</span>
    {#if !busy}<button class="primary" onclick={() => { const ctx = getAppContext(); if (ctx) void updateNow(ctx); }}>{u.is === 'failed' ? 'Try again' : 'Update'}</button>{/if}
    <button class="update-dismiss" aria-label="Dismiss" onclick={() => updateDismissed.set(u.version)}><Icon name="close" size={16} /></button>
  </div>
{/if}
