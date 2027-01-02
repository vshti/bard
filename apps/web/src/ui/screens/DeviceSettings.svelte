<script lang="ts">
  // The listener's devices, linked: on or off for all of them, and which can be talked to now.
  import { onMount } from 'svelte';
  import { NoAnswerError } from '../../app/carryOn';
  import type { LinkedDevice, Links } from '../../app/links';
  import KeysFromDevices from '../components/KeysFromDevices.svelte';
  import { nameOfDevice } from '../linked';
  import { controllerState, getAppContext, library, settings } from '../stores/app';

  let { links }: { links: Links } = $props();
  const ctx = getAppContext()!;
  const { devices, near } = links;
  const permission = ctx.linkPermission;
  const step = ctx.together!.state;

  let isAllowed = $state(true);
  /** The system was asked, and Bard may not. */
  let isRefused = $state(false);
  let trouble = $state('');
  let busy = $state('');

  const look = async (): Promise<void> => void (isAllowed = (await permission?.isAllowed().catch(() => true)) ?? true);
  onMount(() => {
    void look();
    links.hurry();
  });
  const onVisible = (): void => void (document.visibilityState === 'visible' && look());

  async function allow(): Promise<void> {
    isRefused = !((await permission?.ask().catch(() => false)) ?? true);
    await look();
    if (isAllowed) links.hurry();
  }
  async function change(on: boolean): Promise<void> {
    if (on && !isAllowed) await allow();
    await ctx.persistSettings({ ...$settings, linkDevices: on }).catch(() => {});
    if (on) links.hurry();
  }

  const bookOf = (d: LinkedDevice) => (d.said?.book ? $library.books[d.said.book] : undefined);
  async function here(device: LinkedDevice, both = false): Promise<void> {
    const book = bookOf(device);
    if (!book) return;
    busy = device.id;
    trouble = '';
    try {
      await (both ? ctx.together! : { start: ctx.carryOn!.here }).start({ device, book });
    } catch (err) {
      trouble = err instanceof NoAnswerError ? `${nameOfDevice(device)} doesn’t answer.` : 'It couldn’t play here.';
    }
    busy = '';
  }
</script>

<svelte:document onvisibilitychange={onVisible} />

<label class="set-check">
  <input type="checkbox" aria-describedby="link-note" checked={$settings.linkDevices} onchange={(e) => void change(e.currentTarget.checked)} />
  <span>Link my devices</span>
</label>
<p class="set-note" id="link-note">Devices with Bard open in the same Wi-Fi find each other, and a book that plays on one can carry on at another with a tap, play in both rooms in step, or show its page, text and maps there. Hold a word on an e-ink screen, and its picture comes to your phone in colour. It counts for all your devices. They talk directly, and only Drive’s hidden folder helps them to meet.</p>

{#if $settings.linkDevices}
  {#if !isAllowed}
    <div class="set-dict">
      <span class="set-label">Android doesn’t let Bard talk to your other devices{#if isRefused}<small class="set-small">You can allow “Nearby devices” under Permissions.</small>{/if}</span>
      {#if isRefused}<button onclick={() => void permission?.openSettings().catch(() => {})}>App settings</button>{:else}<button onclick={() => void allow()}>Allow</button>{/if}
    </div>
  {/if}
  {#each $devices as device (device.id)}
    {@const book = bookOf(device)}
    <div class="set-dict">
      <span class="set-label">{nameOfDevice(device)}<small class="set-small">{$step?.deviceId === device.id ? 'In step: ' : ''}{book ? `${device.said?.plays ? 'Playing' : 'Paused'}: ${book.title}` : 'Linked'}</small></span>
      {#if book && device.said?.plays && ctx.showHere}<button onclick={() => ctx.showHere!({ device, book })}>Show here</button>{/if}
      {#if $step?.deviceId === device.id}<button onclick={() => void ctx.together!.end()}>Stop here</button>
      {:else if book && device.said?.plays && !$controllerState?.playing}<button disabled={busy !== ''} onclick={() => void here(device, true)}>Play here too</button>{/if}
      {#if book}<button disabled={busy !== ''} onclick={() => void here(device)}>{busy === device.id ? 'One moment…' : 'Carry on here'}</button>{/if}
    </div>
  {/each}
  {#if $near > $devices.length}
    <p class="set-note" role="status">Bard is open on {$devices.length ? 'one more' : 'another'} device, or was a few minutes ago, but this one can’t reach it. Both must be in the same Wi-Fi, and a VPN can be in the way.</p>
  {:else if !$devices.length}
    <p class="set-note" role="status">No other device has Bard open now.</p>
  {/if}
  {#if ctx.keyShare && ctx.explain}<KeysFromDevices />{/if}
  {#if trouble}<p class="set-note" role="alert">{trouble}</p>{/if}
{/if}
