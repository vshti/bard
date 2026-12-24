package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Chapter
import io.github.vshti.bard.keep.HandedBook
import io.github.vshti.bard.place.Part
import io.github.vshti.bard.place.bookMsAt

/** A file of the loaded book, by its index, and a time in it. */
data class Spot(val partIndex: Int, val offsetMs: Long)

/** The spot of a time in the book. A border belongs to the later file, the end to the last one. */
fun spotAt(bookMs: Long, parts: List<Part>): Spot {
    var left = maxOf(0, bookMs)
    for ((i, part) in parts.withIndex()) {
        if (left < part.durationMs) return Spot(i, left)
        if (i == parts.lastIndex) return Spot(i, part.durationMs)
        left -= part.durationMs
    }
    return Spot(0, 0)
}

/** An offset, but never at the very end, where the book would count as finished without being heard. */
fun beforeEnd(offsetMs: Long, lengthMs: Long): Long = minOf(offsetMs, lengthMs - minOf(BEFORE_END_MS, lengthMs / 2))

val HandedBook.totalMs get() = files.parts.sumOf { it.durationMs }

/** The chapter at a time in the book; the whole book when it has none. */
fun HandedBook.chapterAt(bookMs: Long): Chapter {
    val at = bookMs.coerceIn(0, totalMs)
    val i = chapters.indexOfLast { it.startMs <= at }
    if (chapters.isEmpty()) return Chapter(title, 0, totalMs)
    if (i < 0) return Chapter(title, 0, chapters.first().startMs)
    val end = chapters.getOrNull(i + 1)?.startMs ?: totalMs
    return Chapter(chapters[i].title.ifEmpty { title }, chapters[i].startMs, maxOf(end, chapters[i].startMs))
}

/** What the notification, the lock screen and a car show: one chapter as if it were a file of its own. */
data class ShownChapter(val title: String, val book: String, val startMs: Long, val lengthMs: Long, val positionMs: Long)

fun HandedBook.shownAt(spot: Spot): ShownChapter {
    val at = bookMsAt(spot.partIndex, spot.offsetMs, files.parts)
    val chapter = chapterAt(at)
    val length = chapter.endMs - chapter.startMs
    return ShownChapter(chapter.title, title, chapter.startMs, length, (at - chapter.startMs).coerceIn(0, length))
}

/** Where a seek to [positionMs] in the chapter that is shown at [spot] goes. */
fun HandedBook.spotIn(spot: Spot, positionMs: Long): Spot {
    val shown = shownAt(spot)
    return spotAt(shown.startMs + positionMs.coerceIn(0, shown.lengthMs), files.parts)
}
