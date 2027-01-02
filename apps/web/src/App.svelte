<script lang="ts">
import { onMount, tick } from 'svelte';
import { get } from 'svelte/store';
import { STREAMING_UNAVAILABLE_MESSAGE, authState, desktop, getAppContext, platformHas, startApp, streamingAvailable } from './ui/stores/app';
import LibraryScreen from './ui/screens/Library.svelte';
import PlayerScreen from './ui/screens/Player.svelte';
import BookScreen from './ui/screens/Book.svelte';
import SeriesScreen from './ui/screens/Series.svelte';
import SetupScreen from './ui/screens/Setup.svelte';
import DownloadsScreen from './ui/screens/Downloads.svelte';
import StatisticsScreen from './ui/screens/Statistics.svelte';
import SettingsScreen from './ui/screens/Settings.svelte';
import FoldersScreen from './ui/screens/Folders.svelte';
import UpNextScreen from './ui/screens/UpNext.svelte';
import InsideScreen from './ui/screens/Inside.svelte';
import WhatNextScreen from './ui/screens/WhatNext.svelte';
import HiddenScreen from './ui/screens/Hidden.svelte';
import CheckupScreen from './ui/screens/Checkup.svelte';
import PhoneNotices from './ui/components/PhoneNotices.svelte';
import MiniPlayer from './ui/components/MiniPlayer.svelte';
import GuideScreen from './ui/screens/Guide.svelte';
import ConflictHost from './ui/components/ConflictHost.svelte';
import EditHost from './ui/components/edit/EditHost.svelte';
import StatusHost from './ui/components/hardcover/StatusHost.svelte';
import HardcoverQuestion from './ui/components/hardcover/Question.svelte';
import DetailsSheet from './ui/components/DetailsSheet.svelte';
import EbookSheet from './ui/components/EbookSheet.svelte';
import AddBooks from './ui/components/AddBooks.svelte';
import DeleteHost from './ui/components/DeleteHost.svelte';
import { installAdding } from './ui/addBooks';
import AskHow from './ui/components/AskHow.svelte';
import ListenNotice from './ui/components/ListenNotice.svelte';
import UpdateToast from './ui/components/UpdateToast.svelte';
import AppUpdateToast from './ui/components/AppUpdateToast.svelte';
import { watchForAppUpdates } from './app/appUpdate';
import MovedBar from './ui/components/MovedBar.svelte';
import ResetBar from './ui/components/ResetBar.svelte';
import HiddenBar from './ui/components/HiddenBar.svelte';
import SeveralBar from './ui/components/SeveralBar.svelte';
import SelectionBar from './ui/components/SelectionBar.svelte';
import NapBar from './ui/components/NapBar.svelte';
import EndingHost from './ui/components/EndingHost.svelte';
import StoryHost from './ui/components/StoryHost.svelte';
import { ending } from './ui/bookEnd.svelte';
import AwayBar from './ui/components/AwayBar.svelte';
import TryBar from './ui/components/TryBar.svelte';
import JumpBar from './ui/components/JumpBar.svelte';
import SecondScreen from './ui/screens/SecondScreen.svelte';
import KeysAskHost from './ui/components/KeysAskHost.svelte';
import LinkedWordHost from './ui/components/LinkedWordHost.svelte';
import CarryBar from './ui/components/CarryBar.svelte';
import SpokenHost from './ui/components/spoken/SpokenHost.svelte';
  import PairHost from './ui/components/pairing/PairHost.svelte';
import BardMark from './ui/components/BardMark.svelte';
import TintHost from './ui/components/TintHost.svelte';
import TabBar from './ui/components/TabBar.svelte';
import TitleBar from './ui/components/TitleBar.svelte';
import SearchPanel from './ui/components/SearchPanel.svelte';
import PlayerBar from './ui/components/PlayerBar.svelte';
import Icon from './ui/icons/Icon.svelte';
import type { IconName } from './ui/icons/paths';
import { isWide, playerChromeHidden, searchOpen } from './ui/stores/layout';
import { selection } from './ui/stores/selection';
import { APP_NAME } from './ui/constants';
import { installAndroidBack } from './ui/androidBack';
import { installOutsideTaps } from './ui/outsideTaps';
import { installLastBooks } from './ui/lastBooks';
import { installPageKeys } from './ui/pageKeys';
import { installPlayerKeys } from './ui/playerKeys';
import { appDark, appInkNight, eInk, eInkNews, setAppInkNight, meetDevice, setEInk } from './ui/stores/eInk';
import { keepFieldInView } from './ui/keyboard';
import { doForTray, trayNow } from './ui/tray';
import { isBack, turnPage } from './ui/pageHistory';
import { guardRedirect, parseRoute, type Route } from './ui/router';
import { notePlayerEntry, playerLayer, setUnder, swapLayer, type LayerPhase } from './ui/playerLayer';

// Hash router (plan Task 15, A15 routes; plan 1.1 Task 2 guard). At ≥900px:
// sidebar + desktop player bar; below: tab bar + mini player (plan 1.1 Task 8).
// Plan 1.7 Task 2: the player is a layer over `under`, the last other screen,
// which stays mounted. `playerLayer` says how far open it is.
let route = $state<Route>({ name: 'home' });
let under = $state<Route>({ name: 'home' });
let underHash = '#/';
/** The address before the present one; `null` when Bard starts. */
let lastHash: string | null = null;
let booting = $state(true);
let bootError = $state('');

// Plan 1.3 Task 1: sidebar links get icons from the Bard icon set.
const NAV_ITEMS: Array<{ href: string; name: Route['name']; label: string; icon: IconName }> = [
  { href: '#/', name: 'home', label: 'Home', icon: 'home' },
  { href: '#/library', name: 'library', label: 'Library', icon: 'library' },
  { href: '#/series', name: 'series', label: 'Series', icon: 'series' },
  { href: '#/statistics', name: 'statistics', label: 'Statistics', icon: 'statistics' },
  { href: '#/downloads', name: 'downloads', label: 'Downloads', icon: 'downloads' },
  { href: '#/finished', name: 'finished', label: 'Finished', icon: 'finished' },
  { href: '#/settings', name: 'settings', label: 'Settings', icon: 'settings' },
];

const SEARCH_KEYS = /Mac|iP/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

/** The entry of the menu that a screen belongs to. */
const menuName = (r: Route): Route['name'] =>
  r.name === 'folders' || r.name === 'hidden' || r.name === 'checkup' ? 'settings' : r.name === 'upNext' || r.name === 'whatNext' ? 'home' : r.name === 'book' || r.name === 'inside' ? 'library' : r.name;

/** The phone has no entry for these; they are the Library's. */
const OF_LIBRARY: ReadonlyArray<Route['name']> = ['finished', 'series', 'downloads'];
const tabName = (r: Route): Route['name'] => (OF_LIBRARY.includes(r.name) ? 'library' : menuName(r));

const { phase } = playerLayer;

/** Plan 1.2 Task 13 (M10): Setup, the guide and the second screen stand alone, without menu or player. */
const standsAlone = (r: Route): boolean => r.name === 'setup' || r.name === 'guide' || r.name === 'screen';
const alone = $derived(standsAlone(under));
const reading = $derived(route.name === 'read');

/** What lies over a screen: the player, and since plan 4.2 an ebook. */
const isLayer = (r: Route): boolean => r.name === 'player' || r.name === 'read';

/** Back to where the book was opened, or Home when Bard was opened with it. */
let closingBook = false;
/** What had the focus when a book was opened: it gets it back. By the time the reader is here, it has lost it. */
let opener = $state.raw<Element | null>(null);
function closeBook(): void {
  if (closingBook) return;
  closingBook = true;
  if (typeof history.state?.from === 'string') history.back();
  else location.replace('#/');
}

/** Takes over the address, and the player with it. */
function follow(): void {
  const before = route;
  route = parseRoute(location.hash);
  if (route.name === 'read' && before.name !== 'read') opener = document.activeElement;
  const open = route.name === 'player';
  const over = isLayer(route);
  if (over) notePlayerEntry(lastHash);
  closingBook = false;
  lastHash = location.hash;
  // The page under the player keeps its place: the browser must not put it where it was the last time.
  history.scrollRestoration = over ? 'manual' : 'auto';
  if (!over && location.hash !== underHash) {
    const left = parseRoute(underHash);
    const y = turnPage(location.hash, window.scrollY);
    under = route;
    underHash = location.hash;
    void tick().then(() => {
      window.scrollTo(0, y);
      // Back from a book's page: on with the book it was opened by, for the keyboard.
      if (left.name === 'book' && isBack()) document.querySelector<HTMLElement>(`.under [data-book="${CSS.escape(left.bookId)}"]`)?.focus({ preventScroll: true });
    });
  } else if (over && standsAlone(under)) {
    under = { name: 'home' };
    underHash = '#/';
  }
  setUnder(underHash);
  if (!booting && !bootError) playerLayer.routeChanged(open, standsAlone(before) || standsAlone(route) || (isLayer(before) && isLayer(route)));
}

/** The page's scrollbar goes while the player is there; its room stays, so nothing under it moves. */
let gutter = $state(0);

/** Hears of each phase before the page changes, so it still sees where the focus is. */
function onPhase(p: LayerPhase): void {
  if (p === 'closed') {
    gutter = 0;
    if (!document.querySelector('.player')?.contains(document.activeElement)) return;
    void tick().then(() => document.querySelector<HTMLElement>('.mini-open, .pbar-now')?.focus({ preventScroll: true }));
    return;
  }
  if (!document.querySelector('.player')) {
    // Not `clientWidth`, which counts an empty gutter in.
    gutter = window.innerWidth - document.documentElement.offsetWidth;
  }
  if (p === 'open') {
    void tick().then(() => {
      const player = document.querySelector<HTMLElement>('.player');
      const active = document.activeElement;
      // Not from a prompt or the edit sheet, which lie over the player.
      if (player?.contains(active) || active?.closest('[role="dialog"], [role="alertdialog"]')) return;
      player?.focus({ preventScroll: true });
    });
  }
}

/**
 * Turned, or across 900 px: perhaps another small player, so no movement goes on.
 * Not for the height alone, which a phone's address bar changes as it comes and goes.
 */
let width = window.innerWidth;
function onResize(): void {
  if (window.innerWidth === width) return;
  width = window.innerWidth;
  playerLayer.cancel(true);
}

/** Plan 6.2: the listener is awake. */
const touched = (): void => getAppContext()?.controller.touched();

onMount(() => {
  follow();
  window.addEventListener('hashchange', follow);
  window.addEventListener('resize', onResize);
  const signs = ['pointerdown', 'keydown', 'visibilitychange'];
  for (const sign of signs) window.addEventListener(sign, touched, true);
  const stop = phase.subscribe(onPhase);
  let stopPhone = (): void => {};
  let gone = false;
  void boot().then(() => {
    const ctx = getAppContext();
    if (!ctx || gone) return;
    void ctx.maker?.().then(meetDevice, () => {});
    const stopKeys = installPageKeys(ctx);
    const stopPlayerKeys = installPlayerKeys(ctx, () => reading || alone || get(ending) !== null);
    // The reader sees to its own page.
    const stopBars = appDark.subscribe((dark) => void (route.name !== 'read' && ctx.systemBarsOver?.(dark)));
    const stopTray = ctx.desktop?.tray(trayNow(ctx), (ask) => doForTray(ctx, ask)) ?? (() => {});
    const stopAdding = installAdding();
    const stopUpdates = ctx.appUpdates ? watchForAppUpdates(ctx.appUpdates) : () => {};
    stopPhone = () => [stopKeys, stopPlayerKeys, stopBars, stopTray, stopUpdates, stopAdding].forEach((s) => s());
    if (!ctx.backButton) return;
    const stops = [stopKeys, stopPlayerKeys, stopBars, stopUpdates, stopAdding, installAndroidBack(ctx), installOutsideTaps(ctx), installLastBooks(ctx), keepFieldInView()];
    stopPhone = () => stops.forEach((s) => s());
  });
  return () => {
    gone = true;
    stopPhone();
    stop();
    window.removeEventListener('hashchange', follow);
    window.removeEventListener('resize', onResize);
    for (const sign of signs) window.removeEventListener(sign, touched, true);
    playerLayer.routeChanged(false, true);
  };
});

// ---- the banners: in the page, but over the player while it is open ----------

/** As tall as the banners are now: the room the player leaves for them. */
let noticesHeight = $state(0);
/** As tall as they were in the page, which keeps that room while they are away. */
let keptHeight = $state(0);

$effect(() => {
  if ($phase !== 'open') keptHeight = noticesHeight;
});

function measureNotices(el: HTMLElement): (() => void) | void {
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => (noticesHeight = el.offsetHeight));
  observer.observe(el);
  return () => observer.disconnect();
}

async function boot(): Promise<void> {
  try {
    await startApp();
  } catch (e) {
    bootError = e instanceof Error ? e.message : String(e);
  } finally {
    booting = false;
    if (!applyGuard() && !bootError) playerLayer.routeChanged(route.name === 'player', true);
  }
}

/** First-run guard (finding #13): send each auth state to the right Setup step. True when it does. */
function applyGuard(): boolean {
  const ctx = getAppContext();
  if (!ctx) return false;
  const { downloads } = get(platformHas);
  const target =
    guardRedirect(get(authState), !!ctx.getRootId(), route) ??
    (route.name === 'downloads' && !downloads ? '#/' : null);
  if (target) location.hash = target;
  return target !== null;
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

<div
  class={['app-shell', $phase === 'open' ? 'player-open' : '']}
  style:--gutter={`${gutter}px`}
  style:--notices={`${noticesHeight}px`}
  style:--kept={`${keptHeight}px`}
>
  {#if $desktop}<TitleBar desktop={$desktop} canSearch={!booting && !bootError && !alone} quiet={reading || $phase !== 'closed'} />{/if}
  {#if !alone}
  <!-- Plan 1.3 Task 6: fade the sidebar out on the player while its chrome is
       hidden. Opacity-only (see .chrome-hidden in app.css) — no layout shift. -->
  <nav inert={reading} class={['sidebar', $phase === 'open' && $playerChromeHidden ? 'chrome-hidden' : '']} aria-label="Main">
    <span class="logo"><BardMark /><span class="nav-label">{APP_NAME}</span></span>
    <!-- The Windows app has it in its title bar. -->
    {#if !$desktop}
      <button class="nav-item" aria-label="Search" aria-haspopup="dialog" onclick={() => searchOpen.set(true)}>
        <Icon name="search" size={20} /><span class="nav-label">Search <kbd>{SEARCH_KEYS}</kbd></span>
      </button>
    {/if}
    {#each NAV_ITEMS.filter((i) => i.name !== 'downloads' || $platformHas.downloads) as item (item.href)}
      <a
        href={item.href}
        class={['nav-item', menuName(route) === item.name ? 'active' : '']}
        aria-current={menuName(route) === item.name ? 'page' : undefined}
      >
        <Icon name={item.icon} size={20} /><span class="nav-label">{item.label}</span>
      </a>
    {/each}
    {#if $eInk}
      <button class="nav-item" aria-label={$appInkNight ? 'Switch to light' : 'Switch to dark'} onclick={() => setAppInkNight(!$appInkNight)}>
        <Icon name={$appInkNight ? 'moon' : 'sun'} size={20} /><span class="nav-label">{$appInkNight ? 'Dark' : 'Light'}</span>
      </button>
    {/if}
  </nav>
  {/if}

  <div class="content">
    <!-- Plan 1.7 Task 2: one of each, always here, so that a screen reader hears
         only what is new. On the open player they lie over it (app.css). -->
    <div class="notices" {@attach measureNotices}>
      {#if $authState === 'expired'}
        <div class="banner" role="alert">
          Your Google session expired.
          <button class="primary" onclick={resSignIn}>Sign in again</button>
        </div>
      {/if}

      {#if !$streamingAvailable}
        <div class="banner" role="alert">{STREAMING_UNAVAILABLE_MESSAGE}</div>
      {/if}

      <!-- Plan 4b: once, on an e-reader that Bard knows. -->
      {#if $eInkNews}
        <div class="banner" role="status">
          Bard is set for your e-ink screen: black on white, and nothing moves.
          <button class="primary" onclick={() => eInkNews.set(false)}>OK</button>
          <button onclick={() => setEInk(false)}>Turn off</button>
        </div>
      {/if}

      <PhoneNotices {alone} />
      <ListenNotice />
      {#if !booting && !alone && getAppContext()?.hardcover}<HardcoverQuestion hardcover={getAppContext()!.hardcover!} />{/if}

      <!-- Plan 1.5 Task 3: takes no space. Here, so that on the player it hangs
           under the header, whatever the banners above take. -->
      {#if !booting && !alone}
        <div class="moved-slot"><MovedBar /><ResetBar /><NapBar /><HiddenBar /><SeveralBar /><AwayBar /><TryBar inPlayer={$phase === 'open'} /><JumpBar /><CarryBar /></div>
      {/if}
    </div>

    <div class="under" inert={$phase !== 'closed' || reading} style:visibility={$phase === 'open' || reading ? 'hidden' : null}>
      {#if booting}
        <p class="notice">Loading…</p>
      {:else if bootError}
        <p class="notice error" role="alert">Something went wrong starting {APP_NAME}: {bootError}</p>
      {:else if under.name === 'setup'}
        {#key `${under.step} ${under.code}`}<SetupScreen />{/key}
      {:else if under.name === 'guide'}
        <GuideScreen />
      {:else if under.name === 'screen'}
        {#key under.deviceId}<SecondScreen deviceId={under.deviceId} />{/key}
      {:else if under.name === 'home' || under.name === 'library'}
        <LibraryScreen mode={under.name === 'home' ? 'home' : 'library'} asked={under.name === 'library' ? under.filter : undefined} />
      {:else if under.name === 'finished'}
        <LibraryScreen mode="finished" />
      {:else if under.name === 'book'}
        {#key `${under.bookId} ${under.page}`}<BookScreen bookId={under.bookId} page={under.page} />{/key}
      {:else if under.name === 'series'}
        <SeriesScreen seriesId={under.seriesId} />
      {:else if under.name === 'upNext'}
        <UpNextScreen />
      {:else if under.name === 'whatNext'}
        <WhatNextScreen />
      {:else if under.name === 'inside'}
        <InsideScreen />
      {:else if under.name === 'statistics'}
        <StatisticsScreen />
      {:else if under.name === 'downloads'}
        <DownloadsScreen />
      {:else if under.name === 'folders'}
        <FoldersScreen />
      {:else if under.name === 'hidden'}
        <HiddenScreen />
      {:else if under.name === 'checkup'}
        <CheckupScreen />
      {:else}
        <SettingsScreen />
      {/if}
    </div>
  </div>

  {#if !alone && !(booting && route.name === 'player')}
    <div class="under-bars" inert={$phase !== 'closed' || reading} style:visibility={$phase === 'open' || reading ? 'hidden' : null}>
      {#if $isWide}
        <!-- It takes the app context as it is mounted, and stays. -->
        {#if !booting}<PlayerBar />{/if}
      {:else}
        <MiniPlayer />
        <TabBar current={tabName(under)} />
      {/if}
    </div>
  {/if}
  {#if $selection && !alone}<SelectionBar />{/if}
  {#if $phase !== 'closed'}<PlayerScreen phase={$phase} />{/if}
  {#if !booting && !bootError && route.name === 'read'}
    <!-- Late, as most starts of Bard are for listening. -->
    {#await import('./ui/reader/Reader.svelte') then { default: Reader }}
      {#key route.bookId}<Reader bookId={route.bookId} {opener} onClose={closeBook} onListen={() => swapLayer('#/player')} />{/key}
    {:catch}
      <div class="no-reader" role="alert">
        <p>Bard couldn't load the reader. Check your connection, then try again.</p>
        <button class="primary" onclick={() => location.reload()}>Try again</button>
        <button onclick={closeBook}>Close book</button>
      </div>
    {/await}
  {/if}
  {#if !$desktop}<SearchPanel canSearch={!booting && !bootError && !alone} />{/if}
  {#if !booting}<DetailsSheet />
  <StoryHost /><EbookSheet /><AskHow /><EditHost /><StatusHost /><SpokenHost /><LinkedWordHost /><KeysAskHost /><PairHost /><ConflictHost /><TintHost />
  {#if !alone}<EndingHost {reading} inPlayer={$phase === 'open'} />{/if}
  <DeleteHost />
  {#if !bootError && getAppContext()?.adding}<AddBooks canDrop={!alone && !reading} />{/if}{/if}
  <!-- The page's own new version, or that of the app around it, which Settings has a row for. -->
  {#if $platformHas.phoneSettings || $platformHas.desktop}{#if !reading && route.name !== 'settings'}<AppUpdateToast />{/if}{:else}<UpdateToast />{/if}
</div>