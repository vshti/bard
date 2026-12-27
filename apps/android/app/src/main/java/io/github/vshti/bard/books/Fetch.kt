package io.github.vshti.bard.books

import io.github.vshti.bard.drive.DriveStream
import io.github.vshti.bard.drive.LENGTH_UNKNOWN
import io.github.vshti.bard.drive.OTHER_RANGE
import io.github.vshti.bard.drive.OutOfRange
import io.github.vshti.bard.drive.SignInNeeded
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.runInterruptible

/** Why a book can't be downloaded until the listener does something. */
enum class Failure { SignIn, Full, Gone, Changed, Other }

class FetchFailed(val why: Failure) : IOException(why.name)

/** What downloads leave free: Bard has to be able to write a place, and the phone needs some too. */
internal const val KEEP_FREE = 200L * 1024 * 1024

private const val PIECE = 64 * 1024

/** How much comes in between two looks at the room that is left. */
private const val LOOK_EVERY = 1024L * 1024

/**
 * Loads one file of a book that is on the [shelf], from the byte after the last one that is here. [came] hears
 * how much of the file is here, on another thread. Throws [FetchFailed], or another IOException when there is no
 * connection to speak of: what came stays then, for the next time.
 */
suspend fun fetch(
    shelf: Shelf, bookId: String, part: PartFile, open: () -> DriveStream, freeBytes: () -> Long, came: (Long) -> Unit,
) {
    val half = shelf.loading(bookId, part.fileId)
    try {
        // Android ends a wait by an interrupt, and so do both the stream and this.
        runInterruptible(Dispatchers.IO) {
            if (half.length() > part.size) half.delete()
            if (freeBytes() < KEEP_FREE) throw FetchFailed(Failure.Full)
            if (half.length() < part.size || !half.exists()) load(half, part, open(), freeBytes, came)
            if (part.md5 != null && !md5Of(half).equals(part.md5, ignoreCase = true)) throw FetchFailed(Failure.Changed)
            onDisk(freeBytes) { shelf.finish(bookId, part) }
        }
    } catch (e: IOException) {
        // The interrupt comes out of the stream as one of these.
        currentCoroutineContext().ensureActive()
        if (e is FetchFailed && e.why == Failure.Changed) half.delete()
        throw e
    }
}

private fun load(half: File, part: PartFile, stream: DriveStream, freeBytes: () -> Long, came: (Long) -> Unit) {
    var at = half.length()
    val out = onDisk(freeBytes) { FileOutputStream(half, true) }
    try {
        out.use {
            if (part.size > 0) {
                val left = fromDrive { stream.open(part.fileId, at, LENGTH_UNKNOWN) }
                if (left != LENGTH_UNKNOWN && at + left != part.size) throw FetchFailed(Failure.Changed)
            }
            val piece = ByteArray(PIECE)
            var looked = at
            while (part.size > 0) {
                val got = fromDrive { stream.read(piece, 0, piece.size) }
                if (got < 0) break
                if (at + got > part.size) throw FetchFailed(Failure.Changed)
                onDisk(freeBytes) { out.write(piece, 0, got) }
                at += got
                came(at)
                if (at - looked >= LOOK_EVERY) {
                    looked = at
                    if (freeBytes() < KEEP_FREE) throw FetchFailed(Failure.Full)
                }
                if (Thread.interrupted()) throw InterruptedException()
            }
            if (at != part.size) throw FetchFailed(Failure.Changed)
            onDisk(freeBytes) { out.fd.sync() }
        }
    } finally {
        stream.close()
    }
}

/** Tells what asking again can't help. Any other IOException means: later. */
private inline fun <R> fromDrive(work: () -> R): R = try {
    work()
} catch (_: SignInNeeded) {
    throw FetchFailed(Failure.SignIn)
} catch (_: FileNotFoundException) {
    throw FetchFailed(Failure.Gone)
} catch (_: OutOfRange) {
    throw FetchFailed(Failure.Changed)
} catch (e: IOException) {
    throw if (e.message == OTHER_RANGE) FetchFailed(Failure.Changed) else e
}

/** The phone's own storage fails: that is no lack of a connection. */
private inline fun <R> onDisk(freeBytes: () -> Long, work: () -> R): R = try {
    work()
} catch (_: IOException) {
    throw FetchFailed(if (freeBytes() < KEEP_FREE) Failure.Full else Failure.Other)
}

private fun md5Of(file: File): String {
    val sum = MessageDigest.getInstance("MD5")
    val piece = ByteArray(PIECE)
    try {
        file.inputStream().use {
            while (true) {
                val got = it.read(piece)
                if (got < 0) break
                sum.update(piece, 0, got)
                if (Thread.interrupted()) throw InterruptedException()
            }
        }
    } catch (_: IOException) {
        throw FetchFailed(Failure.Other)
    }
    return sum.digest().joinToString("") { "%02x".format(it) }
}
