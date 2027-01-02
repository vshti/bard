package io.github.vshti.bard.keep

import io.github.vshti.bard.place.Narration
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest

/**
 * The narration of the ebook in the hand-off. It is too large to be written with every place, so the hand-off only
 * names it, and it comes before the hand-off that needs it. Used by one thread at a time.
 */
interface Tables {
    fun get(key: String): Narration?

    /** Throws [Unusable], and then has changed nothing. False: only in memory, as the disk is full or fails. */
    fun put(text: String): Boolean

    /** Only the one of the hand-off, and the one that came last, as its hand-off may still be on the way; and on disk, [others]. */
    fun keep(key: String?, others: List<String> = emptyList())

    /** Throws IOException when one may still be on disk. */
    fun drop()
}

object NoTables : Tables {
    override fun get(key: String): Narration? = null
    override fun put(text: String): Boolean = throw Unusable("table")
    override fun keep(key: String?, others: List<String>) = Unit
    override fun drop() = Unit
}

/** [Tables] in a folder. [step] is told of each step before it is taken. */
class FolderTables(private val dir: File, private val step: (String) -> Unit = {}) : Tables {
    private val known = HashMap<String, Narration>()
    private var last: String? = null

    override fun get(key: String): Narration? = known[key] ?: try {
        Narration.of(fileOf(key).readText()).takeIf { it.key == key }?.also { known[key] = it }
    } catch (_: IOException) {
        null
    } catch (_: Unusable) {
        null
    }

    override fun put(text: String): Boolean {
        val table = Narration.of(text)
        known[table.key] = table
        last = table.key
        val file = fileOf(table.key)
        val next = File(dir, "table.new")
        return try {
            dir.mkdirs()
            step("table")
            FileOutputStream(next).use {
                it.write(text.toByteArray())
                it.fd.sync()
            }
            Files.move(next.toPath(), file.toPath(), ATOMIC_MOVE)
            true
        } catch (_: IOException) {
            next.delete() // it may be what fills the disk
            false
        }
    }

    override fun keep(key: String?, others: List<String>) {
        val stay = setOfNotNull(key, last)
        known.keys.retainAll(stay)
        val names = (stay + others).map { fileOf(it).name }
        dir.listFiles()?.filter { it.name !in names }?.forEach { it.delete() }
    }

    override fun drop() {
        known.clear()
        last = null
        dir.listFiles()?.forEach { Files.deleteIfExists(it.toPath()) }
    }

    /** A key can hold any signs. */
    private fun fileOf(key: String) = File(
        dir,
        MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).joinToString("") { "%02x".format(it) } + ".json",
    )
}
