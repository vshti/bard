package io.github.vshti.bard.books

import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.Unusable
import io.github.vshti.bard.keep.orNull
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** One file of a book as Drive last listed it. Another [md5], [modified] or [size] is another file. */
data class PartFile(val fileId: String, val size: Long, val md5: String?, val modified: String?)

private const val LIST = "parts.json"
private const val HALF = ".part"
private val ID = Regex("[A-Za-z0-9_-]+")

internal fun isId(text: String) = ID.matches(text)

private fun checked(id: String): String = id.also { require(isId(it)) { "not an id" } }

internal fun PartFile.toJson(): JSONObject = JSONObject()
    .put("fileId", fileId).put("size", size).put("md5", md5.orNull()).put("modified", modified.orNull())

/** Throws [Unusable]. */
internal fun partOf(from: Reader): PartFile = from.run {
    val part = PartFile(id("fileId"), count("size"), orNull("md5") { text(it) }, orNull("modified") { text(it) })
    if (!isId(part.fileId)) bad("fileId")
    part
}

/**
 * The downloaded books: a folder for each, with the list of its files and those that are here. A file has the
 * suffix ".part" until all of it is, so half a file never passes for a whole one.
 *
 * The player's loader asks it too, on its own thread. No exception of it names a file.
 */
class Shelf(private val root: File) {
    /** Which whole files there are, by file id. A file can belong to two books. */
    private var whole: Map<String, List<File>>? = null

    /** What the book is made of from now on. Files that are here of a part that changed, or went, are dropped. */
    @Synchronized
    fun put(bookId: String, parts: List<PartFile>) {
        val folder = folderOf(bookId)
        parts.forEach { checked(it.fileId) }
        val before = partsOf(bookId)
        if (before == parts) return
        whole = null
        // First what is old: if this ends halfway, the list that is there has less of its files, and none wrong.
        val same = before.orEmpty().filter(parts::contains).flatMap { listOf(it.fileId, it.fileId + HALF) } + LIST
        folder.listFiles()?.filter { it.name !in same }?.forEach(::delete)
        val text = JSONObject().put("v", 1).put("parts", JSONArray(parts.map { it.toJson() })).toString()
        writeWhole(File(folder, LIST), text)
    }

    /** Null when there is no list, or none that can be read. */
    @Synchronized
    fun partsOf(bookId: String): List<PartFile>? = try {
        Reader(JSONObject(File(folderOf(bookId), LIST).readText())).run {
            if (number("v") != 1.0) bad("v")
            list("parts") { partOf(this) }
        }
    } catch (_: IOException) {
        null
    } catch (_: JSONException) {
        null
    } catch (_: Unusable) {
        null
    }

    @Synchronized
    fun books(): List<String> =
        root.listFiles()?.filter { it.isDirectory && isId(it.name) }?.map { it.name }.orEmpty()

    /** The file on this phone, when all of it is here. */
    @Synchronized
    fun wholeFile(fileId: String): File? {
        val known = whole ?: books().flatMap(::wholeIn).groupBy({ it.name }).also { whole = it }
        return known[fileId]?.first()
    }

    @Synchronized
    fun isWhole(bookId: String): Boolean {
        val parts = partsOf(bookId)
        return !parts.isNullOrEmpty() && parts.map { it.fileId }.all(wholeIn(bookId).map { it.name }::contains)
    }

    /** Whether all of this file is here, in this book. */
    @Synchronized
    fun has(bookId: String, part: PartFile): Boolean = wholeIn(bookId).any { it.name == part.fileId }

    private fun wholeIn(bookId: String): List<File> = partsOf(bookId).orEmpty().mapNotNull { part ->
        File(folderOf(bookId), part.fileId).takeIf { it.isFile && it.length() == part.size }
    }

    /** What is here of it, whole or not. */
    @Synchronized
    fun bytesOf(bookId: String): Long = partsOf(bookId).orEmpty().sumOf { part ->
        val folder = folderOf(bookId)
        File(folder, part.fileId).length() + File(folder, part.fileId + HALF).length()
    }

    /** Where a file goes while it loads. */
    fun loading(bookId: String, fileId: String): File = File(folderOf(bookId), checked(fileId) + HALF)

    /** All of it is here, and on the disk. Throws when it isn't what the list of the book says. */
    @Synchronized
    fun finish(bookId: String, part: PartFile) {
        val half = loading(bookId, part.fileId)
        if (partsOf(bookId)?.contains(part) != true) throw IOException("not in this book")
        if (half.length() != part.size) throw IOException("another size")
        Files.move(half.toPath(), File(folderOf(bookId), part.fileId).toPath(), ATOMIC_MOVE)
        whole = null
    }

    /** What plays from it goes on: an open file stays until it is closed. */
    @Synchronized
    fun remove(bookId: String) {
        val folder = folderOf(bookId)
        whole = null
        // The list first: without it nothing here counts.
        delete(File(folder, LIST))
        folder.listFiles()?.forEach(::delete)
        delete(folder)
    }

    private fun folderOf(bookId: String) = File(root, checked(bookId))

    private fun delete(file: File) {
        try {
            Files.deleteIfExists(file.toPath())
        } catch (_: IOException) {
            throw IOException("not removed")
        }
    }
}

/** At any moment, the file is either as before or all of [text]. */
internal fun writeWhole(file: File, text: String) {
    val next = File(file.path + ".new")
    try {
        file.parentFile!!.mkdirs()
        FileOutputStream(next).use {
            it.write(text.toByteArray())
            it.fd.sync()
        }
        Files.move(next.toPath(), file.toPath(), ATOMIC_MOVE)
    } catch (_: IOException) {
        next.delete() // it may be what fills the disk
        throw IOException("not written")
    }
}
