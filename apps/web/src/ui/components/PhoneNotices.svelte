<script lang="ts">
  /**
   * Plan 3.1 Task 11: what went wrong with the player of this phone, its place, or the account on it. Every message
   * comes with the way on. The web has no such player: there it only says that a place could not be stored.
   */
  import {
    authState,
    controllerState,
    getAppContext,
    library,
    openAndShow,
    openFailed,
    placeAway,
    placeHeld,
    placeUnsaved,
    platformHas,
    playerTrouble,
    signOutState,
    type Book,
  } from '../stores/app';
  import type { PlayerTrouble } from '../../platform/types';
  import { putOff, untilLater } from '../askKey';

  interface Notice {
    text: string;
    button?: string;
    act?: () => unknown;
    /** It can wait. */
    later?: () => void;
  }

  /** In Setup, which says the same itself. */
  let { alone = false }: { alone?: boolean } = $props();

  const ctx = getAppContext;
  const st = $derived($controllerState);

  /** The open book, when the player could not load it. */
  const stuck = $derived(st?.stuck && st.bookId ? $library.books[st.bookId] : undefined);
  /** Another one that the listener wanted. It may have got there since, by itself. */
  const failed = $derived($openFailed && !(st?.bookId === $openFailed.book.id && !st.awaitingDecision) ? $openFailed : undefined);

  /** Play, not the button that may say Pause by now. */
  function play(): void {
    if (!st?.playing) void ctx()?.controller.togglePlay().catch(() => {});
  }
  const signIn = (): void => void ctx()?.auth.signIn().catch(() => {});

  const again = $derived(st?.bookId ? { button: 'Try again', act: play } : {});

  const notice = $derived.by((): Notice | null => {
    if (!$platformHas.phoneSettings) return failed?.unsavedIn !== undefined ? notOpened(failed.book, failed.unsavedIn) : $placeUnsaved ? unsaved : failed ? notOpened(failed.book) : null;
    if ($signOutState === 'failed') {
      return {
        text: "Bard couldn't sign out completely. After a restart you may still be signed in. If this phone is full, free some space, then try again.",
        button: 'Try again',
        act: () => ctx()?.services.signOut(),
      };
    }
    if ($placeAway) {
      return {
        text:
          $placeAway === 'disk'
            ? "Bard can't read or store your place on this phone, so no book can be opened. Free some space, then try again."
            : "Bard's player isn't giving your place back yet, so no book can be opened. Bard keeps trying.",
        button: 'Try again',
        act: () => ctx()?.handover?.tryAgain(),
      };
    }
    if ($placeUnsaved && failed?.unsavedIn === undefined) return unsaved; // the others say that it is saved
    // The newest first: `openFailed` is taken back when something stops the open book after that tap.
    if (failed) return notOpened(failed.book, failed.unsavedIn);
    return (stuck ? notOpened(stuck) : troubleOf($playerTrouble)) ?? ($placeHeld ? held($placeHeld) : null) ?? (asksKey ? ownKey : null);
  });

  /** Android before 2027: signed in without a key of their own. */
  let isLater = $state(untilLater());
  const asksKey = $derived(!isLater && !alone && $authState === 'signed-in' && ctx()?.auth.isOldWay?.() === true);
  const ownKey: Notice = {
    text: 'Bard now signs in with your own Google key. Add it once on this device; your books, places and downloads stay.',
    button: 'Add key',
    act: () => (location.hash = '#/setup/key'),
    later: () => {
      putOff();
      isLater = true;
    },
  };

  const unsaved: Notice = {
    text: "Bard can't save your place on this device, so it may be lost when you close Bard. If the device is full, free some space, then try again.",
    button: 'Try again',
    act: () => ctx()?.controller.saveNow().catch(() => {}),
  };

  function held(why: 'late' | 'disk'): Notice {
    return {
      text:
        why === 'disk'
          ? "Your place is saved here, but this phone is too full for Bard to send it to your other devices. Free some space, then try again."
          : "Your place is saved here, but Bard's player isn't answering, so your other devices don't get it yet. Bard keeps trying.",
      button: 'Try again',
      act: () => ctx()?.handover?.tryAgain(),
    };
  }

  function notOpened(book: Book, unsavedIn?: string): Notice {
    const text =
      unsavedIn === undefined
        ? `“${book.title}” couldn't be opened. Your place is saved.`
        : `“${book.title}” wasn't opened, because your place in “${unsavedIn}” couldn't be saved. If this device is full, free some space, then try again.`;
    return { text, button: 'Try again', act: () => openAndShow(book) };
  }

  function troubleOf(trouble: PlayerTrouble | null): Notice | null {
    switch (trouble) {
      case 'NoConnection':
        return { text: 'No connection, so the sound stopped. Your place is saved.', ...again };
      case 'SignInNeeded':
        if ($authState === 'expired') return null; // App says it
        return { text: 'Google needs you to sign in again before Bard can play on. Your place is saved.', button: 'Sign in again', act: signIn };
      case 'FileChanged':
        return { text: "This book's file changed in Drive. Press Play to go on from your place.", ...again, ...(again.button ? { button: 'Play' } : {}) };
      case 'CantPlay':
        return { text: "This file can't be played. Your place is saved.", ...again };
      case 'PhoneFile':
        return { text: "Bard can't read its own data on this phone. Nothing is wrong with your book.", ...again };
      default:
        return null;
    }
  }
</script>

{#if notice}
  {#key notice.text}
    <div class="banner" role="alert">
      {notice.text}
      {#if notice.button}<button class="primary" onclick={() => void notice.act?.()}>{notice.button}</button>{/if}
      {#if notice.later}<button onclick={notice.later}>Later</button>{/if}
    </div>
  {/key}
{/if}

<style>
  button {
    flex: none;
    white-space: nowrap;
  }
</style>
