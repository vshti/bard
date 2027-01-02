<script lang="ts">
  /** Keys that this device lacks and a linked one has: the listener says yes there. */
  import { SHARED_KEYS, type SharedKey } from '../../app/keyShare';
  import { inSentence, nameOfDevice } from '../linked';
  import { namesOfKeys, takeKeys } from '../sharedKeys';
  import { getAppContext, oldSignIn } from '../stores/app';

  let { only = undefined }: { only?: SharedKey } = $props();
  const ctx = getAppContext()!;
  const share = ctx.keyShare!;
  const { offers } = share;
  const { devices } = ctx.links!;
  const held = ctx.explain!.keys;

  const lacks = $derived(SHARED_KEYS.filter((k) => (!only || k === only) && (k === 'google' ? $oldSignIn : !$held[k])));
  const from = $derived($devices.map((device) => ({ device, keys: lacks.filter((k) => $offers[device.id]?.includes(k)) })).filter(({ keys }) => keys.length > 0));
  let waits = $state('');
  let says = $state('');

  async function ask(id: string, name: string, keys: SharedKey[]): Promise<void> {
    waits = id;
    says = `Say yes on ${inSentence(name)}.`;
    const given = await share.ask(id, keys);
    const names = given && Object.keys(given).length ? (Object.keys(given) as SharedKey[]) : [];
    if (!names.length) says = `No key came from ${inSentence(name)}.`;
    else {
      const { failed } = await takeKeys(ctx, given!);
      says = failed.length ? `This device couldn’t keep the ${namesOfKeys(failed)}. Try again with a connection.` : `The ${namesOfKeys(names)} ${names.length > 1 ? 'are' : 'is'} on this device now.`;
      if (names.includes('google') && !failed.includes('google')) location.hash = '#/setup/signin';
    }
    waits = '';
  }
</script>

{#each from as { device, keys } (device.id)}
  {@const name = nameOfDevice(device)}
  <div class="set-dict">
    <span class="set-label">{name} has your {namesOfKeys(keys)}<small class="set-small">It asks you there first, and then sends {keys.length > 1 ? 'them' : 'it'} straight to this device.</small></span>
    <button disabled={waits !== ''} onclick={() => void ask(device.id, name, keys)}>{waits === device.id ? 'Waiting…' : keys.length > 1 ? 'Get them' : 'Get it'}</button>
  </div>
{/each}
<div role="status">{#if says}<p class="set-note">{says}</p>{/if}</div>
