package io.github.vshti.bard.bridge

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import io.github.vshti.bard.keep.Reader
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.io.File
import java.util.Base64
import kotlin.math.min
import kotlin.math.sqrt

/** A larger one could take all the memory there is. */
private const val MOST_PIXELS = 12_000_000.0

/** The pages of an open PDF, one at a time. */
interface Pages : Closeable {
    val count: Int

    /** As a JPEG. */
    fun draw(page: Int, width: Int): ByteArray
}

/**
 * Plan 6.4: a PDF from an audiobook's folder, drawn for the page, whose WebView can't show one. `bridge.ts` has the
 * names. There is one at a time, in a file of its own while it is open. It uses the disk, so call it in the background.
 */
class PdfCalls(private val file: File, private val read: (File) -> Pages) {
    private val turn = Mutex()
    private var doc: Long? = null
    private var pages: Pages? = null

    /** Also what a process left that ended with one open. */
    suspend fun clear() = turn.withLock { drop() }

    suspend fun put(data: JSONObject) = turn.withLock {
        val from = Reader(data)
        val piece = Base64.getDecoder().decode(from.text("base64"))
        if (from.flag("first")) {
            drop()
            file.parentFile?.mkdirs()
            doc = from.count("doc")
        } else {
            from.check()
        }
        file.appendBytes(piece)
    }

    suspend fun open(data: JSONObject): JSONObject = turn.withLock {
        Reader(data).check()
        val all = pages ?: read(file).also { pages = it }
        JSONObject().put("pages", all.count)
    }

    suspend fun page(data: JSONObject): JSONObject = turn.withLock {
        val from = Reader(data).apply { check() }
        val all = pages ?: from.bad("doc")
        val page = from.count("page").also { if (it >= all.count) from.bad("page") }.toInt()
        val width = from.count("width").also { if (it !in 1..4_000) from.bad("width") }.toInt()
        try {
            JSONObject().put("base64", Base64.getEncoder().encodeToString(all.draw(page, width)))
        } catch (e: OutOfMemoryError) {
            // The sound is in this process too: only the page is missing.
            throw IllegalStateException("too large for the memory", e)
        }
    }

    suspend fun close(data: JSONObject) = turn.withLock {
        if (Reader(data).count("doc") == doc) drop()
    }

    private fun Reader.check() {
        if (count("doc") != doc) bad("doc")
    }

    private fun drop() {
        doc = null
        pages?.close()
        pages = null
        file.delete()
    }
}

/** With what Android has. Throws what isn't a PDF, or has a password. */
class AndroidPages(file: File) : Pages {
    private val from = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    private val renderer = try {
        PdfRenderer(from)
    } catch (e: Exception) {
        from.close()
        throw e
    }
    override val count get() = renderer.pageCount

    override fun draw(page: Int, width: Int): ByteArray = renderer.openPage(page).use { one ->
        val (wide, high) = sizeOf(one.width, one.height, width)
        val picture = Bitmap.createBitmap(wide, high, Bitmap.Config.ARGB_8888)
        try {
            picture.eraseColor(Color.WHITE) // the paper
            one.render(picture, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
        } finally {
            picture.recycle()
        }
    }

    /** It closes the file too. */
    override fun close() = renderer.close()
}

/** Of the picture of a page, as wide as asked if it doesn't get too large. */
internal fun sizeOf(pageWidth: Int, pageHeight: Int, width: Int): Pair<Int, Int> {
    val shape = pageHeight.coerceAtLeast(1).toDouble() / pageWidth.coerceAtLeast(1)
    val wide = min(width.toDouble(), sqrt(MOST_PIXELS / shape)).coerceAtLeast(1.0)
    return wide.toInt() to (wide * shape).toInt().coerceAtLeast(1)
}
