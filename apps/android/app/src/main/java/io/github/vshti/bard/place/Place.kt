package io.github.vshti.bard.place

import kotlin.math.abs

// Where a listener is in a book: an audio file and a time within it. The rules are those of the web
// app's `core/sync/place.ts`: both judge the same records, so they must agree.

/** Positions this close (inclusive) are the same place. */
const val SAME_PLACE_MS = 30_000L

interface Place {
    val bookPositionMs: Long

    /** Absent when only the time in the book is known. "" with time 0 is the start: the book was only marked. */
    val partFileId: String?
    val partOffsetMs: Long?
}

data class Part(val fileId: String, val durationMs: Long)

/** The files of a book on this device. [read] is false when any length is a guess. */
data class BookParts(val parts: List<Part>, val read: Boolean)

/**
 * [offsetMs] may be past the stored length, which can be a guess: the audio decides.
 * [gone]: the file isn't in the book, or not known, and this is the time in the book instead.
 */
data class Found(val partIndex: Int, val offsetMs: Long, val gone: Boolean)

private fun startOf(parts: List<Part>, index: Int): Long = (0 until index).sumOf { parts[it].durationMs }

private val Place.isStart get() = partFileId == "" && bookPositionMs <= 0

/** Whether it says which file and where in it. */
private val Place.isWhole get() = isStart || (!partFileId.isNullOrEmpty() && partOffsetMs != null)

/** The file's index in the book, or -1. If it is there twice, the one nearest to the time in the book. */
private fun indexOf(p: Place, parts: List<Part>): Int {
    if (p.isStart && parts.isNotEmpty()) return 0
    var best = -1
    var distance = Long.MAX_VALUE
    parts.forEachIndexed { i, part ->
        if (p.partFileId.isNullOrEmpty() || part.fileId != p.partFileId) return@forEachIndexed
        val d = abs(startOf(parts, i) + (p.partOffsetMs ?: 0) - p.bookPositionMs)
        if (d < distance) {
            best = i
            distance = d
        }
    }
    return best
}

fun findPlace(p: Place, parts: List<Part>): Found {
    val i = indexOf(p, parts)
    if (i >= 0) return Found(i, maxOf(0, p.partOffsetMs ?: 0), gone = false)
    // A border belongs to the later file, the end to the last one.
    var left = maxOf(0, p.bookPositionMs)
    for ((at, part) in parts.withIndex()) {
        if (left < part.durationMs) return Found(at, left, gone = true)
        if (at == parts.lastIndex) return Found(at, part.durationMs, gone = true)
        left -= part.durationMs
    }
    return Found(0, 0, gone = true)
}

/**
 * The time in the book of a part and an offset. Past the stored length it stays just inside the file,
 * so nothing on screen runs ahead of the sound.
 */
fun bookMsAt(partIndex: Int, offsetMs: Long, parts: List<Part>): Long {
    val part = parts.getOrNull(partIndex) ?: return 0
    val end = if (partIndex == parts.lastIndex) part.durationMs else maxOf(0, part.durationMs - 1)
    return startOf(parts, partIndex) + maxOf(0, minOf(offsetMs, end))
}

/** How far apart two places are; null when that can't be told, so they count as different. */
private fun placeDistance(a: Place, b: Place, book: BookParts?): Long? {
    if (!a.isWhole || !b.isWhole) return null
    val parts = book?.parts.orEmpty()
    fun fileOf(p: Place) = if (p.isStart) parts.firstOrNull()?.fileId.orEmpty() else p.partFileId
    fun offset(p: Place) = p.partOffsetMs ?: 0
    val ia = indexOf(a, parts)
    val ib = indexOf(b, parts)
    // A file that is in the book twice makes two places.
    if (fileOf(a) == fileOf(b) && ia == ib) return abs(offset(a) - offset(b))

    // Two files: only their border can make them one place, and only with real lengths.
    if (book?.read != true) return null
    if (ia < 0 || ib < 0) return null
    // A place well past the end of its file: so that length is wrong too.
    fun fits(p: Place, i: Int) = offset(p) <= parts[i].durationMs + SAME_PLACE_MS
    if (!fits(a, ia) || !fits(b, ib)) return null
    // Up to the end of the file: what is past it is not time in the next one.
    fun at(p: Place, i: Int) = startOf(parts, i) + minOf(offset(p), parts[i].durationMs)
    return abs(at(a, ia) - at(b, ib))
}

/** Whether both are the same place, 30 s or less apart. In doubt they are not: a place is never dropped. */
fun samePlace(a: Place, b: Place, book: BookParts? = null): Boolean {
    val d = placeDistance(a, b, book)
    return d != null && d <= SAME_PLACE_MS
}
