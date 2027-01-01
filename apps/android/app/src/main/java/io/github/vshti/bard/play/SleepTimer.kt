package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Bedtime
import io.github.vshti.bard.keep.Sleep
import java.time.Instant
import java.time.ZoneId

/** The sound gets quieter over this long before the timer ends. */
const val SLEEP_FADE_MS = 10_000L

/** Further than this past the length it was given, a file's length was a guess: the timer ends with the file. */
private const val PAST_LENGTH_MS = 1_000L

private const val MINUTE_MS = 60_000L

/** So late a timer of minutes may end, for the sentence that is spoken then. */
private const val MOST_TO_LAST_WORDS_MS = 20_000L

/** A sentence that has only just begun when the timer ends isn't worth waiting for. */
private const val JUST_BEGUN_MS = 700L

/** The sleep timer, by the rules of `controller.ts`. It only says what is due; [Playback] does it. */
class SleepTimer {
    var sleep: Sleep? = null
        private set
    private var endMs = 0L

    /** [endMs] is where its chapter ends, as time in the book. */
    fun set(sleep: Sleep?, endMs: Long) {
        this.sleep = sleep
        this.endMs = endMs
    }

    /** After a seek: "the end of the chapter" is that of the one it went to. */
    fun aim(endMs: Long) {
        this.endMs = endMs
    }

    /** What is left, as the clock or the book runs; null without a timer. */
    fun leftMs(nowMs: Long, bookMs: Long): Long? = when (val s = sleep) {
        null -> null
        is Sleep.Minutes -> s.endsAtMs - nowMs
        Sleep.EndOfChapter, is Sleep.EndOfLater -> endMs - bookMs
    }

    fun isOver(nowMs: Long, bookMs: Long): Boolean = leftMs(nowMs, bookMs)?.let { it <= 0 } == true

    /** What the volume is multiplied with. [overMs]: how far the place is past the length its file was given. */
    fun loudness(nowMs: Long, bookMs: Long, overMs: Long): Float {
        if (sleep !is Sleep.Minutes && overMs > PAST_LENGTH_MS) return 1f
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
        Sleep.EndOfChapter, is Sleep.EndOfLater -> null
    }
}

/** As `untilSentenceEnd` in `rules.ts`: how much more of the sound a timer lets through that would end at [offsetMs], in the middle of a sentence. */
fun untilSentenceEnd(offsetMs: Long, startMs: Long, nextMs: Long?): Long =
    if (nextMs == null || offsetMs - startMs < JUST_BEGUN_MS || nextMs - offsetMs > MOST_TO_LAST_WORDS_MS) 0 else nextMs - offsetMs

/** As in `rules.ts`: in its last minute a timer of minutes looks for the end of the scene, and may end so much later for it. */
const val SCENE_LOOK_MS = 60_000L
const val MOST_TO_SCENE_MS = 10 * MINUTE_MS

/** Away for so long, a listener starts at the beginning of the scene. */
const val TO_SCENE_FROM_MS = 3 * 24 * 60 * MINUTE_MS
private const val SCENE_BEGUN_MS = 30_000L
private const val SCENE_OVER_MS = 3_000L

/** Where the scene ends that a timer should wait for. [scenes]: where they begin. [leftMs]: the sound until the timer ends. */
fun sceneEnd(scenes: List<Long>, bookMs: Long, leftMs: Long): Long? =
    scenes.firstOrNull { it > bookMs && it <= bookMs + leftMs + MOST_TO_SCENE_MS }

/** Where the scene begins that was heard last; null when it is no help, or too far back. */
fun sceneStart(scenes: List<Long>, bookMs: Long): Long? {
    val start = scenes.lastOrNull { it <= bookMs } ?: return null
    if (bookMs - start < SCENE_BEGUN_MS || bookMs - start > MOST_TO_SCENE_MS) return null
    return start.takeUnless { scenes.any { it > bookMs && it - bookMs < SCENE_OVER_MS } }
}

/** The timer that starts by itself now. As `dueBedtime` in the web app. */
fun Bedtime.due(nowMs: Long, zone: ZoneId): Sleep.Minutes? {
    val minute = Instant.ofEpochMilli(nowMs).atZone(zone).run { hour * 60 + minute }
    val isNight = if (from <= to) minute in from until to else minute >= from || minute < to
    return if (isNight && nowMs >= notBeforeMs) Sleep.Minutes(nowMs + minutes * MINUTE_MS) else null
}

/** When the night that it is now ends. */
fun Bedtime.endOfNight(nowMs: Long, zone: ZoneId): Long {
    val now = Instant.ofEpochMilli(nowMs).atZone(zone)
    val end = now.toLocalDate().atTime(to / 60, to % 60).atZone(zone)
    return (if (end > now) end else end.plusDays(1)).toInstant().toEpochMilli()
}
