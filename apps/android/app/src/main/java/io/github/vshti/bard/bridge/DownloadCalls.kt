package io.github.vshti.bard.bridge

import io.github.vshti.bard.books.Downloads
import io.github.vshti.bard.books.KEEP_FREE
import io.github.vshti.bard.books.Loading
import io.github.vshti.bard.books.Shelf
import io.github.vshti.bard.books.Wanted
import io.github.vshti.bard.books.isId
import io.github.vshti.bard.books.partOf
import io.github.vshti.bard.books.toJson
import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.orNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the page may ask of the downloads, and what it is told of them; `bridge.ts` has the names. It uses the disk,
 * so call it in the background. A failure is an exception, for [codeOf].
 */
class DownloadCalls(
    private val downloads: Downloads,
    private val shelf: Shelf,
    private val freeBytes: () -> Long,
    private val isSignedOut: () -> Boolean,
) {
    fun download(data: JSONObject) {
        val book = Reader(data).run {
            Wanted(bookId(), text("title"), list("parts") { partOf(this) }.ifEmpty { bad("parts") }, orNull("byItself") { flag(it) } ?: false)
        }
        if (!isSignedOut()) downloads.add(book)
    }

    fun cancel(data: JSONObject) = downloads.cancel(Reader(data).bookId())
    suspend fun remove(data: JSONObject) = downloads.remove(Reader(data).bookId())

    fun setWifiOnly(data: JSONObject) {
        downloads.wifiOnly = Reader(data).flag("wifiOnly")
    }

    /** All there is. Inside [Downloads.inOrder], or an event could pass by that is newer than this. */
    fun all(): JSONObject = JSONObject()
        .put("whole", JSONArray(downloads.whole().map { id ->
            JSONObject().put("bookId", id).put("parts", JSONArray(shelf.partsOf(id).orEmpty().map { it.toJson() })).put("bytes", shelf.bytesOf(id))
        }))
        .put("loading", JSONArray(downloads.states().map { (id, state) -> told(id, state) }))
        .put("freeBytes", (freeBytes() - KEEP_FREE).coerceAtLeast(0))

    fun told(bookId: String, state: Loading): JSONObject {
        val event = JSONObject().put("bookId", bookId)
        return when (state) {
            is Loading.Going -> event.put("state", "downloading").put("done", state.done).put("total", state.total)
                .put("waits", state.waits?.name?.lowercase().orNull())
            is Loading.Failed -> event.put("state", "error").put("why", state.why.name.lowercase())
            Loading.Whole -> event.put("state", "done").put("total", shelf.bytesOf(bookId))
            Loading.Gone -> event.put("state", "none")
        }
    }

    private fun Reader.bookId() = id("bookId").also { if (!isId(it)) bad("bookId") }
}
