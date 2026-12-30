package io.github.vshti.bard.play

/**
 * An MP3 that doesn't say how long it is, and whose bit rate changes. ExoPlayer takes its first bit rate for that of
 * the whole file, so its times are shares of the file's bytes, and no times of the sound. The web app has measured
 * where its times really are (`uneven.ts`); `uneven.json` holds the cases both must pass.
 *
 * [guessMs] is the length by the first bit rate. [at] is which share of the bytes is over after each of the equal steps
 * of [durationMs], without the start and the end.
 */
data class Uneven(val durationMs: Long, val guessMs: Long, val at: List<Double>) {
    /** Where ExoPlayer has to be sent for a place. */
    fun timeOf(placeMs: Long): Long = (shareAt(placeMs) * guessMs).toLong()

    fun shareAt(placeMs: Long): Double {
        val marks = listOf(0.0) + at + 1.0
        val step = (placeMs.toDouble() / durationMs).coerceIn(0.0, 1.0) * (marks.size - 1)
        val i = minOf(step.toInt(), marks.size - 2)
        return marks[i] + (marks[i + 1] - marks[i]) * (step - i)
    }
}
