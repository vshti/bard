<script lang="ts">
import { onMount } from 'svelte';
import { get } from 'svelte/store';
import { STREAMING_UNAVAILABLE_MESSAGE, authState, getAppContext, startApp, streamingAvailable } from './ui/stores/app';
import LibraryScreen from './ui/screens/Library.svelte';
import PlayerScreen from './ui/screens/Player.svelte';
import SeriesScreen from './ui/screens/Series.svelte';
import SetupScreen from './ui/screens/Setup.svelte';
import DownloadsScreen from './ui/screens/Downloads.svelte';
import SettingsScreen from './ui/screens/Settings.svelte';
import MiniPlayer from './ui/components/MiniPlayer.svelte';
import GuideScreen from './ui/screens/Guide.svelte';
import ConflictHost from './ui/components/ConflictHost.svelte';
import EditHost from './ui/components/edit/EditHost.svelte';
import UpdateToast from './ui/components/UpdateToast.svelte';
import MovedBar from './ui/components/MovedBar.svelte';
import BardMark from './ui/components/BardMark.svelte';
import TintHost from './ui/components/TintHost.svelte';
import TabBar from './ui/components/TabBar.svelte';
import PlayerBar from './ui/components/PlayerBar.svelte';
import Icon from './ui/icons/Icon.svelte';
import type { IconName } from './ui/icons/paths';
import { isWide, playerChromeHidden } from './ui/stores/layout';
import { APP_NAME } from './ui/constants';
import { guardRedirect, parseRoute, type Route } from './ui/router';
import { rememberScroll, withPlayerTransition } from './ui/routeTransition';

// Hash router (plan Task 15, A15 routes; plan 1.1 Task 2 guard). At ≥900px:
// sidebar + desktop player bar; below: tab bar + mini player (plan 1.1 Task 8).
let route = $state<Route>({ name: 'home' });
let booting = $state(true);
let bootError = $state('');

// Plan 1.3 Task 1: sidebar links get icons from the Bard icon set.
const NAV_ITEMS: Array<{ href: string; name: Route['name']; label: string; icon: IconName }> = [
  { href: '#/', name: 'home', label: 'Home', icon: 'home' },
  { href: '#/library', name: 'library', label: 'Library', icon: 'library' },
  { href: '#/series', name: 'series', label: 'Series', icon: 'series' },
  { href: '#/downloads', name: 'downloads', label: 'Downloads', icon: 'downloads' },
  { href: '#/finished', name: 'finished', label: 'Finished', icon: 'finished' },
  { href: '#/settings', name: 'settings', label: 'Settings', icon: 'settings' },
];

function parseHash(): Route {
  return parseRoute(location.hash);
}

onMount(() => {
  route = parseHash();
  let shownHash = location.hash;
  window.addEventListener('hashchange', () => {
    // Read the address when it is applied: a second change may have come in.
    const apply = (): void => {
      route = parseHash();
      shownHash = location.hash;
    };
    const opening = parseHash().name === 'player';
    if (opening && route.name !== 'player') rememberScroll(shownHash);
    if ((route.name === 'player') !== opening) withPlayerTransition(apply);
    else apply();
  });
  void boot();
});

async function boot(): Promise<void> {
  try {
    await startApp();
  } catch (e) {
    bootError = e instanceof Error ? e.message : String(e);
  } finally {
    booting = false;
    applyGuard();
  }
}

/** First-run guard (finding #13): send each auth state to the right Setup step. */
function applyGuard(): void {
  const ctx = getAppContext();
  if (!ctx) return;
  const target = guardRedirect(get(authState), !!ctx.getRootId(), route);
  if (target) location.hash = target;
}

async function resSignIn(): Promise<void> {
  const ctx = getAppContext();
  if (ctx) {
    try {
      await ctx.auth.signIn();
    } catch {
      // The banner stays; the user can retry.
    }
  }
}

$effect(() => {
  if (!booting) applyGuard();
});
</script>

<div class="app-shell">
  <!-- Plan 1.2 Task 13 (M10): Setup and the guide stand alone. -->
  {#if route.name !== 'setup' && route.name !== 'guide'}
  <!-- Plan 1.3 Task 6: fade the sidebar out on the player while its chrome is
       hidden. Opacity-only (see .chrome-hidden in app.css) — no layout shift. -->
  <nav class={['sidebar', route.name === 'player' && $playerChromeHidden ? 'chrome-hidden' : '']} aria-label="Main">
    <span class="logo"><BardMark /><span class="nav-label">{APP_NAME}</span></span>
    {#each NAV_ITEMS as item (item.href)}
      <a
        href={item.href}
        class={['nav-item', route.name === item.name ? 'active' : '']}
        aria-current={route.name === item.name ? 'page' : undefined}
      >
        <Icon name={item.icon} size={20} /><span class="nav-label">{item.label}</span>
      </a>
    {/each}
  </nav>
  {/if}

  <!-- Plan 1.3 Task 7: the player route spans the full width (no centre column),
       so its grid can centre the cover on the window itself. -->
  <div class={['content', route.name === 'player' ? 'content-player' : ''].join(' ')}>
    {#if $authState === 'expired'}
      <div class="banner" role="alert">
        Your Google session expired.
        <button class="primary" onclick={resSignIn}>Sign in again</button>
      </div>
    {/if}

    {#if !$streamingAvailable}
      <div class="banner" role="alert">{STREAMING_UNAVAILABLE_MESSAGE}</div>
    {/if}

    <!-- Plan 1.5 Task 3: takes no space. Here, so that on the player it hangs
         under the header, whatever the banners above take. -->
    {#if !booting && route.name !== 'setup' && route.name !== 'guide'}
      <div class="moved-slot"><MovedBar /></div>
    {/if}

    {#if booting}
      <p class="notice">Loading…</p>
    {:else if bootError}
      <p class="notice error" role="alert">Something went wrong starting {APP_NAME}: {bootError}</p>
    {:else if route.name === 'setup'}
      {#key route.step}<SetupScreen />{/key}
    {:else if route.name === 'guide'}
      <GuideScreen />
    {:else if route.name === 'home' || route.name === 'library'}
      <LibraryScreen mode={route.name === 'home' ? 'home' : 'library'} />
    {:else if route.name === 'finished'}
      <LibraryScreen mode="finished" />
    {:else if route.name === 'series'}
      <SeriesScreen seriesId={route.seriesId} />
    {:else if route.name === 'player'}
      <PlayerScreen />
    {:else if route.name === 'downloads'}
      <DownloadsScreen />
    {:else}
      <SettingsScreen />
    {/if}
  </div>

  {#if route.name !== 'setup' && route.name !== 'guide'}
    {#if $isWide}
      {#if route.name !== 'player'}<PlayerBar />{/if}
    {:else}
      {#if route.name !== 'player'}
        <MiniPlayer />
        <!-- Plan 1.2 Task 9 (L1): the full player has the whole screen. -->
        <TabBar current={route.name} />
      {/if}
    {/if}
  {/if}
  {#if !booting}<EditHost /><ConflictHost /><TintHost />{/if}
  <UpdateToast />
</div>