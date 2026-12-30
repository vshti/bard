<script lang="ts">
  // Plan 1.1 Task 8 (#14): bottom tabs below 900 px. Series and Finished are
  // Library filter chips, so five tabs cover every screen. Plan 1.3 Task 1:
  // the emoji/Unicode glyphs are replaced by the Bard icon set.
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths';
  import { platformHas } from '../stores/app';
  import { appInkNight, eInk, setAppInkNight } from '../stores/eInk';

  let { current }: { current: string } = $props();
  const TABS: Array<{ href: string; name: string; label: string; icon: IconName }> = [
    { href: '#/', name: 'home', label: 'Home', icon: 'home' },
    { href: '#/library', name: 'library', label: 'Library', icon: 'library' },
    { href: '#/statistics', name: 'statistics', label: 'Statistics', icon: 'statistics' },
    { href: '#/downloads', name: 'downloads', label: 'Downloads', icon: 'downloads' },
    { href: '#/settings', name: 'settings', label: 'Settings', icon: 'settings' },
  ];
</script>

<nav class="tabbar" aria-label="Tabs">
  {#each TABS.filter((t) => t.name !== 'downloads' || $platformHas.downloads) as t (t.href)}
    <a href={t.href} class={['tab', current === t.name ? 'active' : '']} aria-current={current === t.name ? 'page' : undefined}>
      <span class="tab-icon"><Icon name={t.icon} size={20} /></span>
      <span class="tab-label">{t.label}</span>
    </a>
  {/each}
  <!-- Plan 4b: all but the page of a book, at one tap. Like the button in a book, it shows what is. -->
  {#if $eInk}
    <button class="tab" aria-label={$appInkNight ? 'Switch to light' : 'Switch to dark'} onclick={() => setAppInkNight(!$appInkNight)}>
      <span class="tab-icon"><Icon name={$appInkNight ? 'moon' : 'sun'} size={20} /></span>
      <span class="tab-label">{$appInkNight ? 'Dark' : 'Light'}</span>
    </button>
  {/if}
</nav>
