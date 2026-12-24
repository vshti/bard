package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Sleep

/** The sound gets quieter over this long before the timer ends. */
const val SLEEP_FADE_MS = 10_000L

/** Further than this past the length it was given, a file's length was a guess: the timer ends with the file. */
private const val PAST_LENGTH_MS = 1_000L

private const val MINUTE_MS = 60_000L

/** The sleep timer, by the rules of `controller.ts`. It only says what is due; [Playback] does it. */
class SleepTimer {
    var sleep: Sleep? = null
        private set
    private var chapterEndMs = 0L

    /** [chapterEndMs] is where the chapter that plays ends, as time in the book. */
    fun set(sleep: Sleep?, chapterEndMs: Long) {
        this.sleep = sleep
        this.chapterEndMs = chapterEndMs
    }

    /** After a seek: "the end of the chapter" is that of the one it went to. */
    fun aim(chapterEndMs: Long) {
        this.chapterEndMs = chapterEndMs
    }

    /** What is left, as the clock or the book runs; null without a timer. */
    fun leftMs(nowMs: Long, bookMs: Long): Long? = when (val s = sleep) {
        null -> null
        is Sleep.Minutes -> s.endsAtMs - nowMs
        Sleep.EndOfChapter -> chapterEndMs - bookMs
    }

    fun isOver(nowMs: Long, bookMs: Long): Boolean = leftMs(nowMs, bookMs)?.let { it <= 0 } == true

    /** What the volume is multiplied with. [overMs]: how far the place is past the length its file was given. */
    fun loudness(nowMs: Long, bookMs: Long, overMs: Long): Float {
        if (sleep == Sleep.EndOfChapter && overMs > PAST_LENGTH_MS) return 1f
        val left = leftMs(nowMs, bookMs) ?: return 1f
        return left.coerceIn(0, SLEEP_FADE_MS).toFloat() / SLEEP_FADE_MS
    }
}

/** As the notification says it: 15 until the first of them is over, and 1 to the end. */
fun minutesLeft(sleep: Sleep.Minutes, nowMs: Long): Int =
    ((sleep.endsAtMs - nowMs + MINUTE_MS - 1) / MINUTE_MS).toInt().coerceAtLeast(1)

/** How long that stays so. */
fun untilNextMinute(sleep: Sleep.Minutes, nowMs: Long): Long =
    sleep.endsAtMs - nowMs - (minutesLeft(sleep, nowMs) - 1) * MINUTE_MS

/** What the button in the notification sets: 15, 30, 60 minutes, the end of the chapter, nothing. */
fun nextSleep(now: Sleep?, nowMs: Long): Sleep? {
    fun minutes(n: Int) = Sleep.Minutes(nowMs + n * MINUTE_MS)
    return when (now) {
        null -> minutes(15)
        is Sleep.Minutes -> {
            val left = now.endsAtMs - nowMs
            when {
                left <= 0 -> minutes(15)
                left <= 15 * MINUTE_MS -> minutes(30)
                left <= 30 * MINUTE_MS -> minutes(60)
                else -> Sleep.EndOfChapter
            }
        }
        Sleep.EndOfChapter -> null
    }
}
