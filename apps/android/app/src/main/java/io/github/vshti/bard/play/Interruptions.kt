package io.github.vshti.bard.play

/** What `AudioManager.mode` is while the phone rings, or is in a call of any app. */
private val CALL_MODES = 1..6

/**
 * Another app's sound, or a call, suspends the player, and it goes on by itself afterwards. This says when
 * it shouldn't. A pause by the listener, or headphones that are pulled out, end it in any case.
 */
class Interruptions {
    var suspended = false
        private set

    /** True when that is news. */
    fun suspended(on: Boolean): Boolean = (on != suspended).also { suspended = on }

    /** Whether it becomes a real pause: a call, and the listener doesn't want it to go on after one. */
    fun becomesPause(audioMode: Int, resumeAfterCall: Boolean): Boolean =
        suspended && !resumeAfterCall && audioMode in CALL_MODES
}
