package io.github.vshti.bard.play

import io.github.vshti.bard.drive.OTHER_RANGE
import io.github.vshti.bard.drive.OutOfRange
import io.github.vshti.bard.drive.SignInNeeded
import java.io.FileNotFoundException
import java.io.IOException

/** Why it stopped by itself. Play tries again after any of them. [PhoneFile]: Bard's own file, not the book's. */
enum class Trouble { NoConnection, SignInNeeded, FileChanged, CantPlay, PhoneFile }

/** Why nothing is heard though Play was pressed: there is none yet, or another app or a call has the sound. */
enum class Silence { Waiting, Held }

private const val FIRST_WAIT_MS = 1_000L
private const val LONGEST_WAIT_MS = 10_000L

private fun Throwable.causes() = generateSequence(this) { it.cause }.take(20)

/** Only the types and Bard's own texts are looked at: no text of an error is shown or logged. */
fun troubleOf(error: Throwable): Trouble {
    val causes = error.causes()
    return when {
        causes.any { it is SignInNeeded } -> Trouble.SignInNeeded
        causes.any { it is IOException && it.message == OTHER_RANGE } -> Trouble.FileChanged
        // Drive no longer has the file, or it ends before the place that was read.
        causes.any { it is FileNotFoundException || it is OutOfRange } -> Trouble.CantPlay
        causes.any { it is IOException } -> Trouble.NoConnection
        else -> Trouble.CantPlay
    }
}

/**
 * How long to wait before reading on after the [times]th failure in a row; null when that is of no use.
 * It never gives up on a missing connection: what is loaded plays on, and [Playback] says when to stop.
 */
fun waitBeforeRetry(error: Throwable, times: Int): Long? {
    if (troubleOf(error) != Trouble.NoConnection) return null
    return minOf(FIRST_WAIT_MS shl (times - 1).coerceIn(0, 10), LONGEST_WAIT_MS)
}
