package io.github.vshti.bard.lines

import android.content.Context
import io.github.vshti.bard.keep.Unusable
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/**
 * The [Lines] of the last book that had some, in the app's own folder. All but [of] use the disk, so not on the main
 * thread.
 */
class LineStore(private val folder: File) {
    @Volatile
    private var current: Lines? = null

    fun of(bookId: String): Lines? = current?.takeIf { it.book == bookId }

    /** Whether these very ones are here: they are large, and needn't come twice. */
    @Synchronized
    fun has(bookId: String, key: String): Boolean = open(bookId)?.key == key

    /** Throws [Unusable] and IOException, and then has none of this book. */
    @Synchronized
    fun put(text: String) {
        val lines = Lines.of(text)
        drop()
        folder.mkdirs()
        val new = File(folder, "new")
        try {
            new.writeText(text)
            if (!new.renameTo(fileOf(lines.book))) throw IOException("could not store it")
        } catch (e: IOException) {
            new.delete() // it may be what fills the disk
            throw e
        }
        current = lines
    }

    @Synchronized
    fun open(bookId: String): Lines? = of(bookId) ?: try {
        fileOf(bookId).takeIf { it.exists() }?.let { Lines.of(it.readText()) }?.also { current = it }
    } catch (_: IOException) {
        null
    } catch (_: Unusable) {
        null
    }

    @Synchronized
    fun drop() {
        current = null
        folder.listFiles()?.forEach { it.delete() }
    }

    /** The id itself is a file id of Drive, so it isn't in a name. */
    private fun fileOf(bookId: String) =
        File(folder, MessageDigest.getInstance("SHA-256").digest(bookId.toByteArray()).joinToString("") { "%02x".format(it) })
}

private var shared: LineStore? = null

/** The one [LineStore] of the process. */
@Synchronized
fun sharedLines(context: Context): LineStore =
    shared ?: LineStore(File(context.applicationContext.noBackupFilesDir, "lines")).also { shared = it }
