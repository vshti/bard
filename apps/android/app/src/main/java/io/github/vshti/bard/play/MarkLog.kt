package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.place.bookMsAt
import java.io.File
import java.io.IOException
import kotlin.math.max
import org.json.JSONException
import org.json.JSONObject

/** Far more than anybody sets without opening Bard. */
private const val MOST_BYTES = 200_000L

/**
 * Bookmarks that were set without the screens, such as from a watch. They wait in [file], a line for each, until the page
 * puts them among the others, which it alone has. On the player's thread.
 */
class MarkLog(private val file: File, private val playback: Playback, private val clock: Clock) {
    private var lastId = 0L

    /** Hears of a new one. */
    var onNew: () -> Unit = {}

    /** Where the player is now. False when there is no book, or no room on the disk. */
    fun add(): Boolean {
        val (book, spot) = playback.lastBook ?: return false
        val part = book.files.parts.getOrNull(spot.partIndex) ?: return false
        lastId = max(max(lastId, all().second) + 1, clock.nowMs())
        val line = JSONObject().put("id", lastId).put("book", book.id).put("file", part.fileId).put("ms", spot.offsetMs)
            .put("bookMs", bookMsAt(spot.partIndex, spot.offsetMs, book.files.parts)).put("at", clock.nowMs())
        try {
            if (file.length() > MOST_BYTES) return false
            file.parentFile?.mkdirs()
            // The line break comes first too: a line that was cut off spoils only itself.
            file.appendText("\n$line\n")
        } catch (_: IOException) {
            return false
        }
        onNew()
        return true
    }

    private fun rows(): List<JSONObject> = try {
        if (!file.exists()) emptyList() else file.readLines().mapNotNull { line ->
            try {
                JSONObject(line).takeIf { it.getLong("id") > 0 }
            } catch (_: JSONException) {
                null
            }
        }
    } catch (_: IOException) {
        emptyList()
    }

    /** All that wait, the oldest first; the last id of them is for [drop]. */
    fun all(): Pair<List<JSONObject>, Long> = rows().let { rows -> rows to (rows.maxOfOrNull { it.getLong("id") } ?: 0) }

    /** The page has them. */
    fun drop(upTo: Long) {
        val rest = rows().filter { it.getLong("id") > upTo }
        lastId = max(lastId, upTo)
        if (rest.isEmpty()) return clear()
        val next = File(file.path + ".new")
        next.writeText(rest.joinToString("") { "$it\n" })
        if (!next.renameTo(file)) throw IOException("not on disk")
    }

    /** Also when the listener signs out. */
    fun clear() {
        if (!file.delete() && file.exists()) throw IOException("not on disk")
    }
}
