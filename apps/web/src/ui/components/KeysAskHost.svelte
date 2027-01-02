<script lang="ts">
  /** Another linked device asks for keys of this one: only the listener gives them. */
  import { readable } from 'svelte/store';
  import { inSentence, nameOfDevice } from '../linked';
  import { namesOfKeys } from '../sharedKeys';
  import { getAppContext } from '../stores/app';
  import Sheet from './Sheet.svelte';

  const share = getAppContext()?.keyShare;
  const asked = share?.asked ?? readable(null);
  const name = $derived($asked ? inSentence(nameOfDevice($asked.device)) : '');
</script>

<Sheet open={!!$asked} title={`Give your keys to ${name}?`} onClose={() => void share?.answer(false)}>
  {#if $asked}
    <p class="keys-say">It asks for your {namesOfKeys($asked.keys)}. Say yes only if you asked for {$asked.keys.length > 1 ? 'them' : 'it'} there just now.</p>
    <p class="keys-say">{$asked.keys.length > 1 ? 'They go' : 'It goes'} straight to that device, and not through Drive.</p>
    <div class="keys-acts">
      <button class="primary" onclick={() => void share!.answer(true)}>{$asked.keys.length > 1 ? 'Give them' : 'Give it'}</button>
      <button onclick={() => void share!.answer(false)}>No</button>
    </div>
  {/if}
</Sheet>

<style>
  .keys-say {
    margin: 0 0 12px;
    line-height: 1.5;
  }
  .keys-acts {
    display: flex;
    gap: 10px;
    margin-top: 18px;
  }
  .keys-acts button {
    min-height: 44px;
    flex: 1;
  }
</style>
