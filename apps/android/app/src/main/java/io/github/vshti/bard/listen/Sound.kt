package io.github.vshti.bard.listen

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaFormat
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.inspector.MediaExtractorCompat
import io.github.vshti.bard.drive.OutOfRange
import io.github.vshti.bard.drive.SignInNeeded
import io.github.vshti.bard.play.Slices
import io.github.vshti.bard.play.addressOf
import io.github.vshti.bard.play.filesOf
import java.io.Closeable
import java.io.FileNotFoundException
import java.io.IOException
import java.nio.ByteOrder

private const val WAIT_US = 10_000L
private val RATES = 8_000..192_000

/** The extractor takes an error in the middle of a file for its end. This one remembers what it was. */
@OptIn(UnstableApi::class)
private class Watched(private val files: DataSource.Factory) : DataSource.Factory {
    var trouble: IOException? = null
    override fun createDataSource(): DataSource = files.createDataSource().let { source ->
        object : DataSource by source {
            override fun open(dataSpec: DataSpec) = noting { source.open(dataSpec) }
            override fun read(buffer: ByteArray, offset: Int, length: Int) = noting { source.read(buffer, offset, length) }
        }
    }
    private inline fun <R> noting(work: () -> R): R = try {
        work()
    } catch (e: IOException) {
        if (e.cause !is OutOfRange) trouble = e
        throw e
    }
    fun why(): Trouble? = when (val e = trouble) {
        null -> null
        is SignInNeeded -> Trouble.Signin
        is FileNotFoundException -> Trouble.Gone
        else -> if (e is io.github.vshti.bard.drive.DriveRefused && e.status == 404) Trouble.Gone else Trouble.Offline
    }
}

/**
 * The sound of a file of a book from [fromMs] on, in pieces. It is taken apart as the player does it, so that both mean
 * the same moment. Its functions block; an interrupt ends them.
 */
@OptIn(UnstableApi::class)
class Sound(app: Context, fileId: String, private val fromMs: Long) : Closeable {
    private val files = Watched(filesOf(app, Slices()))
    private val parts = MediaExtractorCompat(DefaultExtractorsFactory().setConstantBitrateSeekingEnabled(true), files)
    private val codec: MediaCodec
    private var pieces: Pieces? = null
    private var channels = 1
    private var rate = 0
    private var isFloat = false
    private var allRead = false
    private var allHeard = false

    init {
        var made: MediaCodec? = null
        try {
            val address: Uri = addressOf(fileId)
            parts.setDataSource(address, 0)
            val track = (0 until parts.trackCount).firstOrNull { type(it).startsWith("audio/") } ?: throw NotHeard(files.why() ?: Trouble.Unknown)
            parts.selectTrack(track)
            if (fromMs > 0) parts.seekTo(fromMs * 1000, MediaExtractorCompat.SEEK_TO_PREVIOUS_SYNC)
            codec = MediaCodec.createDecoderByType(type(track)).also { made = it }
            codec.configure(parts.getTrackFormat(track), null, null, 0)
            codec.start()
        } catch (e: NotHeard) {
            parts.release()
            throw e
        } catch (_: Exception) {
            made?.release()
            parts.release()
            throw NotHeard(files.why() ?: Trouble.Unknown)
        }
    }

    private fun type(track: Int) = parts.getTrackFormat(track).getString(MediaFormat.KEY_MIME).orEmpty()

    /** Null: that was all. */
    fun next(): Piece? = try {
        var piece = pieces?.next(allHeard)
        while (piece == null && !allHeard) {
            if (Thread.interrupted()) throw InterruptedException()
            if (!allRead) feed()
            take()
            piece = pieces?.next(allHeard)
        }
        piece
    } catch (_: IllegalStateException) {
        throw NotHeard(files.why() ?: Trouble.Unknown)
    }

    private fun feed() {
        val i = codec.dequeueInputBuffer(0)
        if (i < 0) return
        val size = parts.readSampleData(codec.getInputBuffer(i)!!, 0)
        files.why()?.let { throw NotHeard(it) }
        if (size < 0) {
            allRead = true
            codec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        } else {
            codec.queueInputBuffer(i, 0, size, parts.sampleTime, 0)
            parts.advance()
        }
    }

    private val info = MediaCodec.BufferInfo()
    private fun take() {
        val i = codec.dequeueOutputBuffer(info, WAIT_US)
        if (i == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) return
        if (i < 0) return
        if (info.size > 0) {
            val format = codec.getOutputFormat(i)
            val now = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            if (pieces == null) {
                if (now !in RATES) throw NotHeard(Trouble.Unknown)
                rate = now
                pieces = Pieces(now, fromMs)
            } else if (now != rate) throw NotHeard(Trouble.Unknown)
            channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            isFloat = format.containsKey(MediaFormat.KEY_PCM_ENCODING) && format.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
            val one = mono(i)
            pieces!!.add(one, one.size, info.presentationTimeUs / 1000.0)
        }
        codec.releaseOutputBuffer(i, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) allHeard = true
    }

    private fun mono(i: Int): FloatArray {
        val bytes = codec.getOutputBuffer(i)!!.order(ByteOrder.nativeOrder())
        bytes.position(info.offset).limit(info.offset + info.size)
        val floats = if (isFloat) bytes.asFloatBuffer() else null
        val shorts = if (isFloat) null else bytes.asShortBuffer()
        return FloatArray((floats?.remaining() ?: shorts!!.remaining()) / channels) {
            var sum = 0f
            repeat(channels) { sum += floats?.get() ?: (shorts!!.get() / 32768f) }
            sum / channels
        }
    }

    override fun close() {
        codec.release()
        parts.release()
    }
}
