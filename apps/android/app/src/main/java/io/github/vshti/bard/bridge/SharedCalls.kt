package io.github.vshti.bard.bridge

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.content.IntentCompat
import io.github.vshti.bard.keep.Reader
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.InputStream
import java.util.Base64

/** The page asks for less than this at once. */
private const val MOST_BYTES = 4L * 1024 * 1024

/** A file of another app, which Bard may read for a while. */
interface SharedFile {
    val name: String

    /** Null: only reading it tells. */
    val size: Long?
    fun open(): InputStream
}

/**
 * What other apps have shared with Bard, for the page to add to Drive; `bridge.ts` has the names. It outlives the page,
 * which starts anew when the listener signs in, but not the process: Android's leave to read ends with it. All but
 * [take] uses the disk, so call it in the background.
 */
class SharedCalls {
    private class Share(val files: List<SharedFile>) {
        val sizes = arrayOfNulls<Long>(files.size)
    }

    private val turn = Mutex()
    private val shares = sortedMapOf<Long, Share>()
    private var lastId = 0L

    /** The file that is being read, and how far: the pieces mostly follow each other. */
    private var open: InputStream? = null
    private var openFile: SharedFile? = null
    private var at = 0L

    suspend fun take(files: List<SharedFile>) = turn.withLock { shares[++lastId] = Share(files) }

    suspend fun last(): JSONObject = turn.withLock {
        val id = shares.keys.lastOrNull() ?: 0L
        val files = JSONArray()
        shares[id]?.run {
            this.files.forEachIndexed { i, file ->
                // One that can't be read has no size, and the page leaves it out.
                val size = sizes[i] ?: (file.size ?: runCatching { file.open().use(::count) }.getOrDefault(0L)).also { sizes[i] = it }
                files.put(JSONObject().put("name", file.name).put("size", size))
            }
        }
        JSONObject().put("id", id).put("files", files)
    }

    suspend fun read(data: JSONObject): JSONObject = turn.withLock {
        val from = Reader(data)
        val file = shares[from.count("id")]?.files?.getOrNull(from.count("file").toInt()) ?: from.bad("file")
        val length = from.count("length").also { if (it > MOST_BYTES) from.bad("length") }.toInt()
        try {
            val bytes = streamAt(file, from.count("at")).readUpTo(length)
            at += bytes.size
            JSONObject().put("base64", Base64.getEncoder().encodeToString(bytes))
        } catch (e: Exception) {
            close()
            throw e
        }
    }

    suspend fun drop(data: JSONObject) = turn.withLock {
        val share = shares.remove(Reader(data).count("id"))
        if (share != null && openFile in share.files) close()
    }

    private fun streamAt(file: SharedFile, wanted: Long): InputStream {
        open?.takeIf { openFile === file && at == wanted }?.let { return it }
        close()
        return file.open().also {
            open = it
            openFile = file
            at = 0
            it.skipFully(wanted)
            at = wanted
        }
    }

    private fun close() {
        runCatching { open?.close() }
        open = null
        openFile = null
    }
}

private fun count(from: InputStream): Long {
    val buffer = ByteArray(64 * 1024)
    var size = 0L
    while (true) size += from.read(buffer).also { if (it < 0) return size }
}

private fun InputStream.skipFully(bytes: Long) {
    var left = bytes
    while (left > 0) {
        val skipped = skip(left)
        // None may mean the end, or that it can't skip now.
        if (skipped <= 0 && read() < 0) throw IOException("shorter than it was")
        left -= if (skipped > 0) skipped else 1
    }
}

/** Less only at the end. */
private fun InputStream.readUpTo(length: Int): ByteArray {
    val bytes = ByteArray(length)
    var got = 0
    while (got < length) {
        val n = read(bytes, got, length - got)
        if (n < 0) break
        got += n
    }
    return bytes.copyOf(got)
}

/** The files that [intent] brings from another app; empty when it brings none. */
fun sharedIn(intent: Intent, context: Context): List<SharedFile> {
    val uris = when (intent.action) {
        Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
        Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
        else -> emptyList()
    }
    return uris.filter { mayBeShared(it.scheme, it.authority, context.packageName) }
        .map { UriFile(context.applicationContext.contentResolver, it) }
}

/** Not a path, and nothing of Bard's own: with those another app could have Bard send out what only Bard may read. */
fun mayBeShared(scheme: String?, authority: String?, own: String): Boolean {
    val owner = authority?.substringAfterLast('@') ?: return false
    return scheme == ContentResolver.SCHEME_CONTENT && owner != own && !owner.startsWith("$own.")
}

/** With the ending that belongs to its type, where it has none: Bard knows a book by that. */
fun namedLike(name: String, ending: String?): String =
    if (ending == null || Regex("\\.[A-Za-z0-9]{2,5}$").containsMatchIn(name)) name else "$name.$ending"

private class UriFile(private val from: ContentResolver, private val uri: Uri) : SharedFile {
    private val about: Pair<String?, Long?> by lazy {
        runCatching {
            from.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { row ->
                if (!row.moveToFirst()) return@use null
                fun column(name: String) = row.getColumnIndex(name).takeIf { it >= 0 && !row.isNull(it) }
                column(OpenableColumns.DISPLAY_NAME)?.let(row::getString) to column(OpenableColumns.SIZE)?.let(row::getLong)
            }
        }.getOrNull() ?: (null to null)
    }

    override val name: String
        get() = namedLike(
            // It may not lead anywhere else.
            (about.first ?: uri.lastPathSegment ?: "Book").substringAfterLast('/'),
            MimeTypeMap.getSingleton().getExtensionFromMimeType(runCatching { from.getType(uri) }.getOrNull()),
        )
    override val size: Long? get() = about.second?.takeIf { it > 0 }

    override fun open(): InputStream = from.openInputStream(uri) ?: throw IOException("nothing there")
}
