package io.github.vshti.bard.widget

import io.github.vshti.bard.keep.HandedBook
import io.github.vshti.bard.keep.HandedSettings
import io.github.vshti.bard.keep.Stored
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import io.github.vshti.bard.play.shownAt
import io.github.vshti.bard.play.totalMs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

private const val MINUTE_MS = 60_000L
private const val POSITION_EVERY_MS = 1_000L

/** What the web app begins with, for a book that came without settings. */
private const val BACK_MS = 15_000L
private const val FORWARD_MS = 30_000L

/** All that can be seen on the widget, but for its colours: two that are equal look the same. */
data class WidgetState(
    val bookId: String,
    val chapter: String,
    val book: String,
    /** Of the chapter, 0 to 100. */
    val percent: Int,
    /** In the chapter, at normal speed; null when nobody knows its length. */
    val minutesLeft: Int?,
    /** Of the whole book, as the two before it. */
    val bookPercent: Int,
    val bookMinutesLeft: Int?,
    val playing: Boolean,
    val trouble: Trouble?,
    val backSeconds: Int,
    val forwardSeconds: Int,
)

/** Null when there is no book to show. */
fun widgetState(
    shown: Pair<HandedBook, Spot>?, signedOut: Boolean, wantsSound: Boolean, trouble: Trouble?, settings: HandedSettings?,
): WidgetState? {
    if (shown == null || signedOut) return null
    val (book, spot) = shown
    val chapter = book.shownAt(spot)
    val known = chapter.lengthMs > 0
    val total = book.totalMs
    val at = (chapter.startMs + chapter.positionMs).coerceIn(0, total)
    return WidgetState(
        bookId = book.id,
        chapter = chapter.title,
        book = book.title,
        percent = if (known) (chapter.positionMs * 100 / chapter.lengthMs).toInt() else 0,
        minutesLeft = if (known) minutesOf(chapter.lengthMs - chapter.positionMs) else null,
        bookPercent = if (total > 0) (at * 100 / total).toInt() else 0,
        bookMinutesLeft = if (total > 0) minutesOf(total - at) else null,
        playing = wantsSound,
        trouble = trouble,
        backSeconds = ((settings?.skipBackMs ?: BACK_MS) / 1_000).toInt(),
        forwardSeconds = ((settings?.skipForwardMs ?: FORWARD_MS) / 1_000).toInt(),
    )
}

/** Begun ones count. */
private fun minutesOf(ms: Long): Int = ((ms + MINUTE_MS - 1) / MINUTE_MS).toInt()

/** Lets through only what differs from the last. The place comes four times a second, and a drawing goes to another app. */
class Redraws(private val draw: (WidgetState?) -> Unit) {
    private var hasDrawn = false
    private var last: WidgetState? = null

    fun offer(state: WidgetState?) {
        if (hasDrawn && state == last) return
        hasDrawn = true
        last = state
        draw(state)
    }

    /** The next one is drawn whatever it is. */
    fun forget() {
        hasDrawn = false
    }
}

/**
 * Whether the widgets may be drawn anew. When the phone doesn't give what is stored they stay as they are, as there
 * may well be a book; but nothing of it stays there after signing out.
 */
fun mayRedraw(stored: Stored?, signedOut: Boolean): Boolean = stored != null || signedOut

/** When to look whether there is something new to draw: at once for a change, seldom for the place alone. */
class Looks(private val elapsedMs: () -> Long, private val screenIsOn: () -> Boolean, private val look: () -> Unit) {
    private var positionAtMs: Long? = null

    fun changed() = look()

    fun position() {
        val now = elapsedMs()
        if (positionAtMs.let { it != null && now - it < POSITION_EVERY_MS }) return
        positionAtMs = now
        // Nobody sees the bar move then. `BardService` tells when the screen is on again.
        if (screenIsOn()) changed()
    }
}

/** One drawing at a time: a newer one takes the place of the one before, which is of what was. */
class Drawings(private val scope: CoroutineScope) {
    private var latest: Job? = null

    fun start(draw: suspend () -> Unit) {
        stop()
        latest = scope.launch { draw() }
    }

    fun stop() {
        latest?.cancel()
    }

    /** Ends when the latest one is drawn, also if that began only during the wait. */
    suspend fun done() {
        while (true) {
            val last = latest ?: return
            last.join()
            if (last === latest) return
        }
    }
}
