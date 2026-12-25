package io.github.vshti.bard.play

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.security.MessageDigest

/** Larger than any cover the screens have. */
private const val MOST_BYTES = 12 * 1024 * 1024

/** Android hands it from app to app in one piece, which may not be large. */
private const val LONG_SIDE = 512

/**
 * The cover of the last book, for the notification. It is in the app's own folder, one at a time.
 * [put] and [open] use the disk, so not on the main thread; [of] doesn't.
 */
class Cover(private val folder: File, private val shrink: (ByteArray) -> ByteArray?) {
    @Volatile
    private var current: Pair<String, ByteArray>? = null

    fun of(bookId: String): ByteArray? = current?.takeIf { it.first == bookId }?.second

    /** Null, and what is no picture or far too large, takes the one that is there away. */
    @Synchronized
    fun put(bookId: String, image: ByteArray?) {
        clear()
        val small = image?.takeIf { it.size <= MOST_BYTES }?.let(shrink) ?: return
        current = bookId to small
        try {
            folder.mkdirs()
            val new = File(folder, "new")
            new.writeBytes(small)
            if (!new.renameTo(fileOf(bookId))) new.delete()
        } catch (_: IOException) {
            // Only without it after a restart.
        }
    }

    @Synchronized
    fun open(bookId: String) {
        if (current?.first == bookId) return
        current = try {
            fileOf(bookId).takeIf { it.exists() }?.let { bookId to it.readBytes() }
        } catch (_: IOException) {
            null
        }
    }

    private fun clear() {
        current = null
        folder.listFiles()?.forEach { it.delete() }
    }

    /** The id itself is a file id of Drive, so it isn't in a name. */
    private fun fileOf(bookId: String) =
        File(folder, MessageDigest.getInstance("SHA-256").digest(bookId.toByteArray()).joinToString("") { "%02x".format(it) })
}

/** A JPEG of at most [LONG_SIDE] pixels; null for what is no picture. */
private fun shrinkPicture(image: ByteArray): ByteArray? {
    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(image, 0, image.size, size)
    val long = maxOf(size.outWidth, size.outHeight)
    if (long <= 0) return null
    // Never opened whole: a small file can hold a very large picture.
    val opened = BitmapFactory.Options().apply {
        inSampleSize = generateSequence(1) { it * 2 }.first { long / it < 2 * LONG_SIDE }
    }
    val picture = BitmapFactory.decodeByteArray(image, 0, image.size, opened) ?: return null
    val scale = minOf(1f, LONG_SIDE.toFloat() / maxOf(picture.width, picture.height))
    val small = Bitmap.createScaledBitmap(
        picture, maxOf(1, (picture.width * scale).toInt()), maxOf(1, (picture.height * scale).toInt()), true,
    )
    return jpegOf(small)
}

fun jpegOf(picture: Bitmap): ByteArray =
    ByteArrayOutputStream().also { picture.compress(Bitmap.CompressFormat.JPEG, 85, it) }.toByteArray()

private var shared: Cover? = null

/** The one [Cover] of the process. */
@Synchronized
fun sharedCover(context: Context): Cover =
    shared ?: Cover(File(context.applicationContext.noBackupFilesDir, "cover"), ::shrinkPicture).also { shared = it }
