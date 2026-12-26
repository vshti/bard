package io.github.vshti.bard.widget

import io.github.vshti.bard.keep.HandedBook
import io.github.vshti.bard.keep.HandedSettings
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import io.github.vshti.bard.play.shownAt

private const val MINUTE_MS = 60_000L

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
    return WidgetState(
        bookId = book.id,
        chapter = chapter.title,
        book = book.title,
        percent = if (known) (chapter.positionMs * 100 / chapter.lengthMs).toInt() else 0,
        minutesLeft = if (known) ((chapter.lengthMs - chapter.positionMs + MINUTE_MS - 1) / MINUTE_MS).toInt() else null,
        playing = wantsSound,
        trouble = trouble,
        backSeconds = ((settings?.skipBackMs ?: BACK_MS) / 1_000).toInt(),
        forwardSeconds = ((settings?.skipForwardMs ?: FORWARD_MS) / 1_000).toInt(),
    )
}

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
