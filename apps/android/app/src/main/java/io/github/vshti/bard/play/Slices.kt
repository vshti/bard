package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Slice
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.security.MessageDigest
import java.util.zip.DataFormatException
import java.util.zip.Inflater

/** Where the sounds of the open book lie, by their names. The player's loader asks from its own thread. */
class Slices {
    @Volatile
    private var all = emptyMap<String, Slice>()

    fun put(slices: Map<String, Slice>) {
        all = slices
    }

    operator fun get(partId: String): Slice? = all[partId]
}

/** A packed sound is no larger than this, packed and unpacked. The web app has the same limits. */
private const val MOST_PACKED = 64L * 1024 * 1024
private const val MOST_UNPACKED = 2 * MOST_PACKED

/** The one that plays, and the one after or before it. */
private const val MOST_KEPT = 2

/** Packed sounds, unpacked as a whole into a folder that Android may empty. No exception of it names a file. */
class Unpacked(private val dir: File) {
    /** [packed] gives the bytes as they lie in the EPUB. It is only asked when they are not here yet. */
    @Synchronized
    fun fileOf(slice: Slice, packed: () -> InputStream): File {
        val inside = slice.packed ?: throw IOException("not packed")
        if (inside > MOST_PACKED || slice.size > MOST_UNPACKED) throw NotReadable()
        val file = File(dir, nameOf(slice))
        if (file.isFile && file.length() == slice.size) {
            file.setLastModified(System.currentTimeMillis())
            return file
        }
        dir.mkdirs()
        val next = File(dir, "new")
        try {
            FileOutputStream(next).use { to -> packed().use { unpack(it, slice.size) { bytes, n -> to.write(bytes, 0, n) } } }
            Files.move(next.toPath(), file.toPath(), ATOMIC_MOVE)
        } finally {
            next.delete()
        }
        dir.listFiles().orEmpty().filter { it != file }.sortedByDescending { it.lastModified() }.drop(MOST_KEPT - 1).forEach { it.delete() }
        return file
    }

    private fun nameOf(slice: Slice): String = MessageDigest.getInstance("SHA-256")
        .digest(slice.run { "$fileId/$at/$packed/$size/$of" }.toByteArray())
        .joinToString("") { "%02x".format(it) }

    private fun unpack(from: InputStream, size: Long, give: (ByteArray, Int) -> Unit) {
        val inflater = Inflater(true)
        val packed = ByteArray(16 * 1024)
        val bytes = ByteArray(16 * 1024)
        var length = 0L
        try {
            while (!inflater.finished()) {
                val n = inflater.inflate(bytes)
                length += n
                if (length > size) throw NotReadable()
                give(bytes, n)
                if (n == 0 && !inflater.finished()) {
                    if (!inflater.needsInput()) throw NotReadable()
                    val got = from.read(packed)
                    if (got < 0) throw NotReadable()
                    inflater.setInput(packed, 0, got)
                }
            }
        } catch (_: DataFormatException) {
            throw NotReadable()
        } finally {
            inflater.end()
        }
        if (length != size) throw NotReadable()
    }
}
