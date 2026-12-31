package io.github.vshti.bard.bridge

import io.github.vshti.bard.keep.Reader
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.util.Base64

/**
 * A file that the page has made, on its way to where the listener wants it; `bridge.ts` has the names. There is one at a
 * time, in a file of Bard's own until then. It uses the disk, so call it in the background.
 */
class SaveCalls(private val file: File) {
    private val turn = Mutex()

    suspend fun put(data: JSONObject) = turn.withLock {
        val from = Reader(data)
        val piece = Base64.getDecoder().decode(from.text("base64"))
        if (from.flag("first")) {
            file.parentFile?.mkdirs()
            file.writeBytes(piece)
        } else {
            if (!file.exists()) from.bad("first")
            file.appendBytes(piece)
        }
    }

    /** [to]: null when the listener chose no place. Whether it is there; what is here goes in any case. */
    suspend fun moveTo(to: (() -> OutputStream)?): Boolean = turn.withLock {
        try {
            if (to == null) return@withLock false
            file.inputStream().use { from -> to().use { from.copyTo(it) } }
            true
        } finally {
            file.delete()
        }
    }
}
