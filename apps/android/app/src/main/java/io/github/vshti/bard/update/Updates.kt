package io.github.vshti.bard.update

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject

/** The page's `UpdateTrouble` has the same names. */
enum class UpdateTrouble(val code: String) { Offline("offline"), Full("full"), NotAllowed("not-allowed"), Failed("failed") }

class UpdateFailed(val why: UpdateTrouble) : Exception(why.code)

/** A version of Bard on its releases page. [code] is what Android compares. */
data class NewVersion(val name: String, val code: Long, val size: Long, val sha256: String)

/** Its name comes into an address. */
private val NAME = Regex("""\d{1,5}(\.\d{1,5}){2}""")
private val SHA256 = Regex("[0-9a-f]{64}")

/** Far more than Bard has; what claims to be larger is no version of it. */
private const val MOST_BYTES = 300L * 1024 * 1024
private const val MOST_TEXT = 64 * 1024
private const val PIECE = 64 * 1024

/** The new version is on the phone twice while it is installed. */
private const val KEEP_FREE = 50L * 1024 * 1024

/** Null when that is no newer one. */
fun newerThan(installed: Long, text: String): NewVersion? {
    val new = try {
        JSONObject(text).run { NewVersion(getString("version"), getLong("code"), getLong("size"), getString("sha256")) }
    } catch (_: JSONException) {
        throw UpdateFailed(UpdateTrouble.Failed)
    }
    if (!NAME.matches(new.name) || !SHA256.matches(new.sha256) || new.size !in 1..MOST_BYTES) throw UpdateFailed(UpdateTrouble.Failed)
    return new.takeIf { it.code > installed }
}

/**
 * Looks for new versions of Bard and loads them into [folder]. The sum tells whether a file came whole; that it is
 * Bard's own Android sees by its key, and installs no other in its place.
 */
class Updates(
    private val folder: File,
    private val installed: Long,
    private val base: String,
    private val open: (url: String) -> InputStream,
    private val freeBytes: () -> Long,
) {
    @Volatile
    private var found: NewVersion? = null

    suspend fun check(): NewVersion? = work {
        val text = open("$base/latest/download/android.json").use { from ->
            val all = from.readNBytesUpTo(MOST_TEXT + 1)
            if (all.size > MOST_TEXT) throw UpdateFailed(UpdateTrouble.Failed)
            all.decodeToString()
        }
        newerThan(installed, text).also { found = it }
    }

    /** The one that [check] found, whole. [came] hears how much is here, 0 to 1, a hundred times at most. */
    suspend fun load(came: (Double) -> Unit): File {
        val new = found ?: throw UpdateFailed(UpdateTrouble.Failed)
        val apk = File(folder, "Bard.apk")
        return work {
            clear()
            if (freeBytes() < 2 * new.size + KEEP_FREE) throw UpdateFailed(UpdateTrouble.Full)
            folder.mkdirs()
            val sum = MessageDigest.getInstance("SHA-256")
            var at = 0L
            var told = 0L
            open("$base/download/v${new.name}/Bard.apk").use { from ->
                onDisk { FileOutputStream(apk) }.use { to ->
                    val piece = ByteArray(PIECE)
                    while (true) {
                        currentCoroutineContext().ensureActive()
                        val got = from.read(piece)
                        if (got < 0) break
                        at += got
                        if (at > new.size) break
                        sum.update(piece, 0, got)
                        onDisk { to.write(piece, 0, got) }
                        val percent = at * 100 / new.size
                        if (percent > told) came(percent / 100.0)
                        told = percent
                    }
                }
            }
            if (at < new.size) throw UpdateFailed(UpdateTrouble.Offline) // cut off
            if (at != new.size || sum.digest().joinToString("") { "%02x".format(it) } != new.sha256) throw UpdateFailed(UpdateTrouble.Failed)
            apk
        }
    }

    /** What is left of an earlier one. */
    fun clear() {
        folder.listFiles()?.forEach { it.delete() }
    }

    private suspend fun <R> work(does: suspend () -> R): R = withContext(Dispatchers.IO) {
        try {
            does()
        } catch (e: CancellationException) {
            throw e
        } catch (e: UpdateFailed) {
            clear()
            throw e
        } catch (_: IOException) {
            clear()
            throw UpdateFailed(UpdateTrouble.Offline)
        }
    }

    private inline fun <R> onDisk(does: () -> R): R = try {
        does()
    } catch (_: IOException) {
        throw UpdateFailed(if (freeBytes() < KEEP_FREE) UpdateTrouble.Full else UpdateTrouble.Failed)
    }
}

/** `readNBytes` is only there from Android 13 on. */
private fun InputStream.readNBytesUpTo(most: Int): ByteArray {
    val all = ByteArray(most)
    var at = 0
    while (at < most) {
        val got = read(all, at, most - at)
        if (got < 0) break
        at += got
    }
    return all.copyOf(at)
}
