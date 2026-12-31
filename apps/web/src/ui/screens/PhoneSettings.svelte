<script lang="ts">
  /**
   * Reading along with a paired phone: the phone lets others do so, and the e-reader chooses the phone. Which of the two
   * this device is goes by its screen.
   */
  import { onMount } from 'svelte';
  import type { Along, PhoneLink } from '../../platform/types';
  import { eInk } from '../stores/eInk';
  import { voicePhone } from '../stores/playerPrefs';

  let { link }: { link: PhoneLink } = $props();

  let along = $state.raw<Along | null>(null);
  /** Android was asked, and Bard may not. */
  let isRefused = $state(false);
  const look = async (): Promise<void> => void (along = await link.look().catch(() => null));
  onMount(() => void look());
  /** Back from Android's settings. */
  const onVisible = (): void => void (document.visibilityState === 'visible' && look());

  async function allow(): Promise<boolean> {
    isRefused = !(await link.allow().catch(() => false));
    await look();
    return !isRefused;
  }
  async function change(box: HTMLInputElement): Promise<void> {
    const on = box.checked;
    if (!on || (await allow())) await link.setTells(on).catch(() => {});
    await look();
    box.checked = !!along?.tells && along.state !== 'not-allowed';
  }

  const paired = $derived.by(() => {
    const all = along?.paired ?? [];
    const mine = $voicePhone;
    return mine && !all.some((d) => d.address === mine.address) ? [...all, mine] : all;
  });
  const isUnpaired = $derived(along?.state === 'on' && !!$voicePhone && !along.paired.some((d) => d.address === $voicePhone?.address));
  function choose(address: string): void {
    voicePhone.set(paired.find((d) => d.address === address) ?? null);
  }
</script>

<svelte:document onvisibilitychange={onVisible} />

{#snippet android(says: string, what: 'bluetooth' | 'app', name: string)}
  <div class="set-dict">
    <span class="set-label" role="status">{says}</span>
    <button onclick={() => void link.openSettings(what).catch(() => {})}>{name}</button>
  </div>
{/snippet}

{#if along && along.state !== 'none'}
  {#if $eInk}
    {#if along.state === 'not-allowed'}
      <div class="set-dict">
        <span class="set-label">Follow my phone<small class="set-small">Bard needs to see your paired devices for this.</small></span>
        <button onclick={() => void allow()}>Allow</button>
      </div>
    {:else}
      <label class="set-row">
        <span class="set-label">Follow my phone</span>
        <select aria-label="Follow my phone" aria-describedby="phone-note" value={$voicePhone?.address ?? ''} onchange={(e) => choose(e.currentTarget.value)}>
          <option value="">Off</option>
          {#each paired as d (d.address)}<option value={d.address}>{d.name}</option>{/each}
        </select>
      </label>
    {/if}
    <p class="set-note" id="phone-note">Your phone reads a narrated ebook aloud, and the pages turn here. It goes over Bluetooth, also without internet. On the phone, turn on “Let my e-reader follow along” in Bard's settings.</p>
    {#if along.state === 'on' && (paired.length === 0 || isUnpaired)}{@render android(isUnpaired ? 'This phone is no longer paired with this device.' : 'Pair your phone with this device first.', 'bluetooth', 'Bluetooth settings')}{/if}
  {:else}
    <label class="set-check">
      <input type="checkbox" aria-describedby="phone-note" checked={along.tells && along.state !== 'not-allowed'} onchange={(e) => void change(e.currentTarget)} />
      <span>Let my e-reader follow along</span>
    </label>
    <p class="set-note" id="phone-note">While this phone reads a narrated ebook aloud, Bard on a paired e-reader turns the pages. It goes over Bluetooth, also without internet. On the e-reader, choose this phone in Bard's settings.</p>
  {/if}
  {#if along.state === 'off' && (along.tells || $voicePhone || $eInk)}{@render android('Bluetooth is off.', 'bluetooth', 'Bluetooth settings')}{/if}
  {#if isRefused && along.state === 'not-allowed'}{@render android('Android doesn’t let Bard use nearby devices. You can allow it under Permissions.', 'app', 'App settings')}{/if}
{/if}
