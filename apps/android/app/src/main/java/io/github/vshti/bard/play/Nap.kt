package io.github.vshti.bard.play

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

/** A time in one of a book's files. */
data class FileSpot(val fileId: String, val offsetMs: Long) {
    fun toJson(): JSONObject = JSONObject().put("fileId", fileId).put("offsetMs", offsetMs)
}

/** Plan 6.2: where the listener may have fallen asleep. See `NativeNap` in `bridge.ts`. */
data class Nap(
    val bookId: String,
    /** Where the timer was set, or where native took over with it. */
    val set: FileSpot,
    /** Where somebody last did something with the phone. */
    val touched: FileSpot,
    /** Where the timer stopped the book. */
    val stopped: FileSpot,
) {
    fun toJson(): JSONObject = JSONObject().put("bookId", bookId)
        .put("set", set.toJson()).put("touched", touched.toJson()).put("stopped", stopped.toJson())
}

private fun JSONObject.spot(name: String) = getJSONObject(name).run { FileSpot(getString("fileId"), getLong("offsetMs")) }

fun napOf(json: JSONObject) = Nap(json.getString("bookId"), json.spot("set"), json.spot("touched"), json.spot("stopped"))

/** Keeps the last one for the page. The night is long, and Android may end the process in it. */
interface NapStore {
    fun read(): Nap?
    fun write(nap: Nap?)
}

class NapInMemory : NapStore {
    private var nap: Nap? = null
    override fun read() = nap
    override fun write(nap: Nap?) { this.nap = nap }
}

/** [store] is given null to take it away. */
class NapOnDisk(private val stored: () -> String?, private val store: (String?) -> Unit) : NapStore {
    override fun read(): Nap? = try {
        stored()?.let { napOf(JSONObject(it)) }
    } catch (_: JSONException) {
        null
    }

    override fun write(nap: Nap?) = store(nap?.toJson()?.toString())
}

fun napsOf(context: Context): NapStore {
    val stored = context.getSharedPreferences("nap", Context.MODE_PRIVATE)
    return NapOnDisk({ stored.getString("nap", null) }, { stored.edit().putString("nap", it).apply() })
}
