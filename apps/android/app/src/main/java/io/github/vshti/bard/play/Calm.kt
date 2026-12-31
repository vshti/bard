package io.github.vshti.bard.play

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.AudioProcessor.AudioFormat
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt

private const val LEVEL_DB = -16.0
private const val RATIO = 6.0
private const val KNEE_DB = 6.0
private const val HEARD_S = 0.2
private const val DOWN_S = 0.06
private const val UP_S = 0.8
private const val STEP = 64
private const val FULL = 32_768.0

/** Loud scenes made calmer. The same as `calm.ts`, where all of this is explained. */
class Calm(sampleRate: Int, private val channels: Int) {
    private val heard = keep(sampleRate, HEARD_S)
    private val down = keep(sampleRate, DOWN_S)
    private val up = keep(sampleRate, UP_S)
    private var power = 0.0
    private var cutDb = 0.0
    private var gain = 1.0
    private var slope = 0.0
    private var sum = 0.0
    private var count = 0

    private fun keep(sampleRate: Int, seconds: Double) = exp(-STEP / (sampleRate * seconds))

    /** All of the 16-bit samples in [input], to [out]. */
    fun process(input: ByteBuffer, out: ByteBuffer, on: Boolean) {
        if (!on && gain == 1.0 && slope == 0.0) {
            out.put(input)
            return
        }
        while (input.remaining() >= 2 * channels) {
            repeat(channels) {
                val x = input.short.toDouble()
                sum += (x / FULL) * (x / FULL) / channels
                out.putShort((x * gain).roundToInt().toShort())
            }
            gain += slope
            if (++count == STEP) look(on)
        }
    }

    private fun look(on: Boolean) {
        val now = sum / STEP
        sum = 0.0
        count = 0
        power = now + (power - now) * heard
        val want = if (on) lessDb(10 * log10(power + 1e-12)) else 0.0
        cutDb = want + (cutDb - want) * (if (want > cutDb || !on) down else up)
        if (want == 0.0 && cutDb < 0.01) cutDb = 0.0
        slope = (10.0.pow(-cutDb / 20) - gain) / STEP
        if (cutDb == 0.0 && abs(slope) < 1e-9) {
            gain = 1.0
            slope = 0.0
        }
    }

    private fun lessDb(db: Double): Double {
        val over = db - LEVEL_DB
        val bent = when {
            over <= -KNEE_DB / 2 -> 0.0
            over >= KNEE_DB / 2 -> over
            else -> (over + KNEE_DB / 2).pow(2) / (2 * KNEE_DB)
        }
        return bent * (1 - 1 / RATIO)
    }
}

/** [Calm] in ExoPlayer. It is always there, as it could not come in while a book plays; switched off it passes the sound on as it is. */
@OptIn(UnstableApi::class)
class CalmProcessor : BaseAudioProcessor() {
    /** Said on the main thread, read on that of the sound. */
    @Volatile var on = false
    private var calm: Calm? = null

    override fun onConfigure(inputAudioFormat: AudioFormat): AudioFormat {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT) throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
        return inputAudioFormat
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        if (!inputBuffer.hasRemaining()) return
        val calm = calm ?: Calm(inputAudioFormat.sampleRate, inputAudioFormat.channelCount).also { calm = it }
        val out = replaceOutputBuffer(inputBuffer.remaining())
        calm.process(inputBuffer, out, on)
        out.flip()
    }

    /** After a seek, or in a file of another kind: nothing of what was heard counts for it. */
    override fun onFlush(streamMetadata: AudioProcessor.StreamMetadata) {
        calm = null
    }
}

@OptIn(UnstableApi::class)
internal class CalmRenderers(context: Context, private val calm: CalmProcessor) : DefaultRenderersFactory(context) {
    override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParams: Boolean): AudioSink =
        DefaultAudioSink.Builder(context)
            .setEnableAudioOutputPlaybackParameters(enableAudioOutputPlaybackParams)
            .setAudioProcessors(arrayOf(calm))
            .build()
}
