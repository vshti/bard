package io.github.vshti.bard.watch

import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.play.MarkLog
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import io.github.vshti.bard.play.shownAt
import io.github.vshti.bard.play.totalMs
import kotlin.math.abs
import kotlinx.coroutines.delay
import org.json.JSONObject

/** One answer takes the presses that came while the one before was on its way, so many at most. */
private const val MOST_SKIPS = 20
private const val MOST_SLEEP_MINUTES = 12 * 60

private const val LOOK_EVERY_MS = 50L

/** So long an answer waits for what was asked to show. The place of a skip can be up to the page, which is not there at once. */
private const val SKIP_SHOWS_MS = 2_500L

/** Android may look for newer listening in Drive, and then load the book. The watch asks again soon after. */
private const val PLAY_SHOWS_MS = 3_000L

private const val CHAPTER_END = -1

/**
 * What a watch may ask of the player, and how it stands after that. The names are short, as every letter goes over a slow
 * way; `Remote.mc` in `apps/garmin` is the other side. On the player's thread.
 */
class Desk(
    private val playback: Playback,
    private val marks: MarkLog,
    private val clock: Clock,
    private val textOf: (Trouble) -> String,
    private val isSignedOut: () -> Boolean,
    /** Once what is stored is read: whether Play has something to start with. */
    private val canPlay: suspend () -> Boolean,
) {
    suspend fun answer(ask: JSONObject): JSONObject {
        val canPlay = canPlay()
        val session = playback.session
        var isShut = false
        var isMarked: Boolean? = null
        if (!isSignedOut()) when (ask.optString("do")) {
            "pause" -> {
                session.pause()
                shows(SKIP_SHOWS_MS) { !playback.wantsSound }
            }
            "play" -> if (canPlay) {
                session.play()
                // The page may still have the player, and then it takes a moment until the sound is wanted at all.
                var wasWanted = false
                shows(PLAY_SHOWS_MS) {
                    wasWanted = wasWanted || playback.wantsSound
                    playback.hasSound || wasWanted && !playback.wantsSound
                }
                // Android didn't let it, as Bard was not in front when it started for the watch.
                isShut = !playback.wantsSound && playback.problem == null
            } else isShut = true
            "skip" -> if (canPlay) {
                val n = ask.optInt("n").coerceIn(-MOST_SKIPS, MOST_SKIPS)
                val from = playback.lastBook?.second
                repeat(abs(n)) { if (n < 0) session.back() else session.forward() }
                if (n != 0) {
                    shows(SKIP_SHOWS_MS) { jumped(from, playback.lastBook?.second) }
                    if (!playback.wantsSound) {
                        // No pause comes after this that would send it.
                        playback.placeOnDisk()
                        playback.sendPlace()
                    }
                }
            }
            "sleep" -> if (canPlay && ask.has("min")) {
                val minutes = ask.optInt("min").coerceIn(CHAPTER_END, MOST_SLEEP_MINUTES)
                session.setSleep(
                    when (minutes) {
                        CHAPTER_END -> Sleep.EndOfChapter
                        0 -> null
                        else -> Sleep.Minutes(clock.nowMs() + minutes * 60_000L)
                    },
                )
                shows(SKIP_SHOWS_MS) { isSleep(minutes) }
            }
            "mark" -> isMarked = marks.add()
        }
        return now().apply {
            if (isShut) put("o", 1)
            isMarked?.let { put("m", if (it) 1 else 0) }
        }
    }

    private fun isSleep(minutes: Int): Boolean = when (val sleep = playback.sleep) {
        null -> minutes == 0
        is Sleep.Minutes -> minutes > 0 && abs(sleep.endsAtMs - clock.nowMs() - minutes * 60_000L) < 5_000
        else -> minutes == CHAPTER_END
    }

    private fun jumped(from: Spot?, to: Spot?): Boolean =
        from == null || to == null || from.partIndex != to.partIndex || abs(to.offsetMs - from.offsetMs) > JUMP_MS

    private suspend fun shows(limitMs: Long, done: () -> Boolean) {
        val until = clock.elapsedMs() + limitMs
        while (!done() && clock.elapsedMs() < until) delay(LOOK_EVERY_MS)
    }

    /** Times in seconds of the book. Only `v` when there is no book. */
    private fun now(): JSONObject {
        val said = JSONObject().put("v", 1)
        val (book, spot) = playback.lastBook?.takeUnless { isSignedOut() } ?: return said
        val chapter = book.shownAt(spot)
        val total = book.totalMs
        said.put("b", book.title.take(MOST_LETTERS)).put("c", chapter.title.take(MOST_LETTERS))
            .put("p", chapter.positionMs / 1_000).put("l", chapter.lengthMs / 1_000)
            .put("r", if (total > 0) (total - chapter.startMs - chapter.positionMs).coerceAtLeast(0) / 1_000 else 0)
            .put("x", (playback.rate * 100).toInt())
            .put("g", if (playback.wantsSound) 1 else 0).put("n", if (playback.hasSound) 1 else 0)
        playback.settings?.run { said.put("kb", skipBackMs / 1_000).put("kf", skipForwardMs / 1_000) }
        when (val sleep = playback.sleep) {
            null -> Unit
            is Sleep.Minutes -> said.put("z", ((sleep.endsAtMs - clock.nowMs()) / 1_000).coerceAtLeast(0))
            Sleep.EndOfChapter, is Sleep.EndOfLater -> said.put("z", CHAPTER_END)
        }
        playback.problem?.let { said.put("t", textOf(it)) }
        return said
    }

    private companion object {
        /** More than a round screen shows. */
        const val MOST_LETTERS = 80
        const val JUMP_MS = 1_500L
    }
}
