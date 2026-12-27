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
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile

/**
 * The bytes of one file of a book: from this phone when [whole] has all of it, else from Drive. Which of the two
 * is decided anew at each [open]; what is open is read to its end, also when the file is removed meanwhile.
 * As [DriveStream] in everything else.
 */
class BookStream(private val whole: (fileId: String) -> File?, private val drive: DriveStream) {
    private var file: RandomAccessFile? = null

    /** How much of [file] is still to be read. */
    private var left = 0L

    fun open(fileId: String, position: Long, length: Long): Long {
        close()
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

/** What ExoPlayer reads `bard://<fileId>` with: a [BookStream], where the rules are. It is called on the loader thread. */
@OptIn(UnstableApi::class)
class BookSource private constructor(private val stream: BookStream) : BaseDataSource(true) {
    class Factory(private val whole: (fileId: String) -> File?, private val drive: () -> DriveStream) : DataSource.Factory {
        override fun createDataSource() = BookSource(BookStream(whole, drive()))
    }

    private var uri: Uri? = null
    private var started = false

    override fun open(dataSpec: DataSpec): Long {
        uri = dataSpec.uri
        transferInitializing(dataSpec)
        val fileId = dataSpec.uri.authority.takeIf { dataSpec.uri.scheme == "bard" }.orEmpty()
        val length = try {
            stream.open(fileId, dataSpec.position, dataSpec.length)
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
