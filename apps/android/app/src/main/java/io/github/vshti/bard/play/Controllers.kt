package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Stored

/**
 * Who may see and command the session: Bard itself and what Android trusts with that, such as its own
 * controls, a watch or a car. Any app can claim a package name, so that is not asked: the user id comes
 * from Android. A press of a headset button reaches the service without connecting.
 */
fun mayConnect(uid: Int, ownUid: Int, trusted: Boolean): Boolean = trusted || uid == ownUid

/**
 * Whether a headset button may start the service when Bard isn't running. Once started it has to play:
 * Android ends an app that asks for a service in front and then has nothing to show. Null: the phone does not
 * give what is stored, now or at all. Then Play waits for it, or says so.
 */
fun canStartPlaying(stored: Stored?, signedOut: Boolean): Boolean = !signedOut &&
    (stored == null || (stored.handoff?.book?.isReady == true && !stored.isPastSound))
