package io.github.vshti.bard.drive

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec

/**
 * What ExoPlayer reads `bard://<fileId>` with: a [DriveStream], where the rules are. ExoPlayer calls it on
 * its loader thread.
 */
@OptIn(UnstableApi::class)
class DriveDataSource private constructor(private val stream: DriveStream) : BaseDataSource(true) {
    class Factory(private val tokens: Tokens, private val base: String) : DataSource.Factory {
        override fun createDataSource() = DriveDataSource(DriveStream(tokens, base))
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
