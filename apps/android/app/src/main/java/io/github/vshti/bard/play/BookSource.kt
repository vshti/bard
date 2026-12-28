package io.github.vshti.bard.play

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec
import io.github.vshti.bard.drive.DriveStream
import io.github.vshti.bard.drive.LENGTH_UNKNOWN
import io.github.vshti.bard.drive.OTHER_RANGE
import io.github.vshti.bard.drive.OutOfRange
import io.github.vshti.bard.keep.Slice
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile

/** The sound can't be had from the ebook as it is. ExoPlayer tries any other [IOException] again, and this one it must not. */
class NotReadable : FileNotFoundException("not in this file")

/**
 * The bytes of one file of a book: from this phone when [whole] has all of it, else from Drive. Which of the two
 * is decided anew at each [open]; what is open is read to its end, also when the file is removed meanwhile.
 * As [DriveStream] in everything else. A sound inside an ebook reads as if it were a file of its own.
 */
class BookStream(
    private val whole: (fileId: String) -> File?,
    private val drive: DriveStream,
    private val slices: Slices = Slices(),
    private val unpacked: Unpacked? = null,
) {
    private var file: RandomAccessFile? = null

    /** How much of [file] is still to be read. */
    private var left = 0L

    fun open(partId: String, position: Long, length: Long): Long {
        close()
        // Of a file of its own only the player's name is known.
        if ('!' !in partId) return openFile(partId, position, length)
        val slice = slices[partId] ?: throw NotReadable()
        if (position < 0) throw IOException("not a file")
        if (position > slice.size) throw OutOfRange()
        val most = slice.size - position
        val wanted = if (length == LENGTH_UNKNOWN) most else minOf(length, most)
        if (slice.packed == null) openIn(slice, slice.at + position, wanted)
        else {
            val here = opened(unpacked!!.fileOf(slice) { openIn(slice, slice.at, slice.packed); Packed() }) ?: throw IOException("cut off")
            close()
            here.seek(position)
            file = here
            left = wanted
        }
        return if (length == LENGTH_UNKNOWN) wanted else length
    }

    /** Bytes of the EPUB, if it is still the one that the book was read from. */
    private fun openIn(slice: Slice, position: Long, length: Long) {
        drive.expect(slice.fileId, slice.of)
        openFile(slice.fileId, position, length)
    }

    /** What is open now, to its end. */
    private inner class Packed : InputStream() {
        override fun read(): Int = throw IOException("one at a time")
        override fun read(b: ByteArray, off: Int, len: Int): Int = this@BookStream.read(b, off, len)
        override fun close() = this@BookStream.close()
    }

    private fun openFile(fileId: String, position: Long, length: Long): Long {
        val here = if (position < 0) null else whole(fileId)?.let(::opened)
        if (here == null) return drive.open(fileId, position, length)
        val size = here.length()
        // The player goes on with what it read of the file before, so this must be the same one. That it came
        // from Drive then, or will the next time, makes no difference.
        val same = drive.sizeOf(fileId)?.let { it == size } != false
        if (!same || position > size) here.close()
        if (!same) throw IOException(OTHER_RANGE)
        if (position > size) throw OutOfRange()
        drive.expect(fileId, size)
        here.seek(position)
        file = here
        left = if (length == LENGTH_UNKNOWN) size - position else minOf(length, size - position)
        return if (length == LENGTH_UNKNOWN) left else length
    }

    /** Null when it was removed just now. The text of that exception has its name. */
    private fun opened(file: File): RandomAccessFile? = try {
        RandomAccessFile(file, "r")
    } catch (_: IOException) {
        null
    }

    fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        val from = file ?: return drive.read(buffer, offset, length)
        if (length == 0) return 0
        if (left == 0L) return -1
        val got = from.read(buffer, offset, minOf(length.toLong(), left).toInt())
        if (got < 0) throw IOException("cut off")
        left -= got
        return got
    }

    fun close() {
        file?.close()
        file = null
        drive.close()
    }
}

/** The address of a file of a book, or of a sound inside an ebook: that one's name has a path in it, with any signs. */
fun addressOf(partId: String): Uri = Uri.parse("bard://${Uri.encode(partId)}")

/** What ExoPlayer reads [addressOf] with: a [BookStream], where the rules are. It is called on the loader thread. */
@OptIn(UnstableApi::class)
class BookSource private constructor(private val stream: BookStream) : BaseDataSource(true) {
    class Factory(
        private val whole: (fileId: String) -> File?,
        private val drive: () -> DriveStream,
        private val slices: Slices,
        private val unpacked: Unpacked,
    ) : DataSource.Factory {
        override fun createDataSource() = BookSource(BookStream(whole, drive(), slices, unpacked))
    }

    private var uri: Uri? = null
    private var started = false

    override fun open(dataSpec: DataSpec): Long {
        uri = dataSpec.uri
        transferInitializing(dataSpec)
        val partId = dataSpec.uri.authority.takeIf { dataSpec.uri.scheme == "bard" }.orEmpty()
        val length = try {
            stream.open(partId, dataSpec.position, dataSpec.length)
        } catch (e: OutOfRange) {
            throw DataSourceException(e, PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE)
        }
        started = true
        transferStarted(dataSpec)
        return length
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
        stream.read(buffer, offset, length).also { if (it > 0) bytesTransferred(it) }

    override fun getUri() = uri

    override fun close() {
        stream.close()
        uri = null
        if (started) {
            started = false
            transferEnded()
        }
    }
}
