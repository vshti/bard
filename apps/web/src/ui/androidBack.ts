/**
 * Plan 3.1 Task 11: Android's Back. One press takes away what is on top: a drag under way, a sheet or menu, the
 * player, the screen that isn't Home. With nothing left Bard goes to the background, where the page and the sound
 * live on.
 */
import { get } from 'svelte/store';
import { cancelDrag } from './gestures/drag';
import { closeTopLayer } from './openLayers';
import { leavePlayer, playerLayer } from './playerLayer';
import { parseRoute } from './router';
import { goBack } from './stores/layout';
import { openResult, type AppContext } from './stores/app';

/** Until the way back is called, Back does this; before and after, it only leads to the background. */
export function installAndroidBack(ctx: AppContext): () => void {
  const { backButton } = ctx;
  if (!backButton) return () => {};
  return backButton.handle(() => {
    if (cancelDrag()) return;
    // The question can't be put off, only answered; it is still there when Bard comes back.
    if (get(openResult)) return backButton.leaveScreen();
    if (closeTopLayer()) return;
    const route = parseRoute(location.hash);
    const { name } = route;
    if (name === 'player') return leavePlayer();
    if (get(playerLayer.phase) !== 'closed') return playerLayer.cancel(true); // on its way up
    // Without a folder there is no Home yet.
    const hasHome = name !== 'setup' || (ctx.auth.state() === 'signed-in' && ctx.getRootId() !== null);
    if (name === 'book' || (route.name === 'series' && route.seriesId)) goBack('#/library'); // to where it was opened
    else if (name === 'folders' || name === 'hidden' || name === 'checkup') location.hash = '#/settings';
    else if (name !== 'home' && hasHome) location.hash = '#/';
    else backButton.leaveScreen();
  });
}
