package io.github.vshti.bard.listen

import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Why nothing is written down. The page's `ScribeTrouble` has the same names. */
enum class Trouble { Offline, Wifi, Signin, Gone, Full, Unknown, Model, Failed }

class NotHeard(val why: Trouble) : Exception(why.name)

/** A file that is loaded, always the same one. */
class Parcel(val url: String, val bytes: Long, val sha256: String, /** What it takes once it is here. */ val room: Long)

/** Parakeet TDT 0.6B v3 by NVIDIA (CC BY 4.0), made ready for sherpa-onnx by its makers; the one of the Windows app. */
val PARAKEET = Parcel(
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
    488_140_948, "45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d", 672_000_000,
)
const val ENCODER = "encoder.int8.onnx"
const val DECODER = "decoder.int8.onnx"
const val JOINER = "joiner.int8.onnx"
const val TOKENS = "tokens.txt"
private val FILES = setOf(ENCODER, "encoder.int8.weights", DECODER, JOINER, TOKENS)

private const val KEEP_FREE = 200L * 1024 * 1024
private const val CHUNK = 64 * 1024
private const val TAR = 512

/** What listens, in [home]. */
class Model(
    private val home: File,
    private val parcel: Parcel,
    private val freeBytes: () -> Long,
    /** From this byte on, and whether it does begin there. */
    private val open: (url: String, from: Long) -> Pair<InputStream, Boolean>,
) {
    val folder = File(home, "parakeet-tdt-0.6b-v3-int8")
    private val part = File(home, "${parcel.sha256.take(16)}.part")
    private val turn = Mutex()
    val isHere get() = FILES.all { File(folder, it).isFile }

    /** What was loaded before stays. [came] hears how much is here, 0 to 1, two hundred times at most. */
    suspend fun load(came: (Double) -> Unit) = turn.withLock {
        if (isHere) return@withLock
        val new = File(home, "unpacking")
        new.deleteRecursively()
        if (freeBytes() < parcel.bytes - part.length() + parcel.room + KEEP_FREE) throw NotHeard(Trouble.Full)
        home.mkdirs()
        fetch(part, came)
        try {
            unpack(part, new)
            folder.deleteRecursively()
            if (!new.renameTo(folder)) throw IOException("not moved")
            part.delete()
        } catch (_: IOException) {
            // Of no more use, unless there was no room for what is in it.
            val full = freeBytes() < KEEP_FREE
            if (!full) part.delete()
            throw NotHeard(if (full) Trouble.Full else Trouble.Failed)
        } finally {
            new.deleteRecursively()
        }
    }

    private suspend fun fetch(part: File, came: (Double) -> Unit) {
        if (part.length() > parcel.bytes) part.delete()
        if (part.length() == parcel.bytes) return
        val (from, goesOn) = try {
            open(parcel.url, part.length())
        } catch (_: IOException) {
            throw NotHeard(Trouble.Offline)
        }
        from.use {
            var here = if (goesOn) part.length() else 0
            var told = -1L
            val chunk = ByteArray(CHUNK)
            FileOutputStream(part, goesOn).use { to ->
                while (here < parcel.bytes) {
                    currentCoroutineContext().ensureActive()
                    val got = try { from.read(chunk) } catch (_: IOException) { -1 }
                    if (got < 0) throw NotHeard(Trouble.Offline)
                    try {
                        to.write(chunk, 0, got)
                    } catch (_: IOException) {
                        throw NotHeard(Trouble.Full)
                    }
                    here += got
                    val step = here * 200 / parcel.bytes
                    if (step > told) came(step / 200.0)
                    told = step
                }
            }
        }
    }

    /** Only the files that are needed, and into this folder, whatever the archive says. */
    private suspend fun unpack(part: File, to: File) {
        val sum = MessageDigest.getInstance("SHA-256")
        val chunk = ByteArray(CHUNK)
        part.inputStream().use { from -> while (true) from.read(chunk).let { if (it < 0) null else it }?.let { sum.update(chunk, 0, it) } ?: break }
        if (sum.digest().joinToString("") { "%02x".format(it) } != parcel.sha256) throw IOException("another file than expected")
        to.mkdirs()
        val missing = FILES.toMutableSet()
        Bz2(BufferedInputStream(part.inputStream())).use { from ->
            val head = ByteArray(TAR)
            while (missing.isNotEmpty()) {
                if (!from.fill(head, TAR) || head[0] == 0.toByte()) throw IOException("files are missing")
                val name = head.decodeToString(0, 100).substringBefore('\u0000').substringAfterLast('/')
                var left = head.decodeToString(124, 136).trim(' ', '\u0000').toLongOrNull(8) ?: throw IOException("no tar")
                val padding = ((TAR - left % TAR) % TAR).toInt()
                val file = if (missing.remove(name)) FileOutputStream(File(to, name)) else null
                file.use {
                    while (left > 0) {
                        currentCoroutineContext().ensureActive()
                        val got = from.read(chunk, 0, minOf(left, CHUNK.toLong()).toInt())
                        if (got < 0) throw IOException("cut off")
                        it?.write(chunk, 0, got)
                        left -= got
                    }
                    it?.fd?.sync()
                }
                if (padding > 0) from.fill(head, padding)
            }
        }
    }

    /** Nobody wants it any more: what was loaded of it goes. */
    suspend fun giveUp() = turn.withLock { part.delete() }

    suspend fun remove() = turn.withLock { if (folder.exists() && !folder.deleteRecursively()) throw NotHeard(Trouble.Failed) }
}

private fun InputStream.fill(to: ByteArray, count: Int): Boolean {
    var at = 0
    while (at < count) {
        val got = read(to, at, count - at)
        if (got < 0) return false
        at += got
    }
    return true
}
