package io.github.vshti.bard.widget

import io.github.vshti.bard.keep.Keep
import io.github.vshti.bard.keep.Sent
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.canStartPlaying
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.withTimeoutOrNull

/** Android gives a broadcast ten seconds: with [SEND_MS] this stays below that. */
const val WORK_MS = 8_000L

/** The next press comes only after this one, so Drive can't take as long as it likes. */
private const val SEND_MS = 1_500L

/**
 * One press on the widget: [act], and what is stored and shown after it. When this ends Android may end the process.
 * By then the place is on disk, the widget is drawn, and Drive has it too or
 * [io.github.vshti.bard.keep.RetryJob] is set. An attempt to send that takes longer goes on without anybody waiting.
 */
suspend fun pressed(
    keep: Keep, playback: Playback, isSignedOut: () -> Boolean, act: (Playback.Session) -> Unit, redraw: suspend () -> Unit,
) {
    var sending: Deferred<Sent>? = null
    withTimeoutOrNull(WORK_MS) {
        keep.read().await()
        if (canStartPlaying(keep.state, isSignedOut())) {
            act(playback.session)
            playback.placeOnDisk()
            sending = playback.sendPlace()
        }
        // Also when nothing has changed: the widget may show what was before Android ended Bard.
        redraw()
    }
    withTimeoutOrNull(SEND_MS) { sending?.await() }
}
