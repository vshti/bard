package io.github.vshti.bard.play

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.ExtractorsFactory
import androidx.media3.extractor.ForwardingExtractorInput
import androidx.media3.extractor.ForwardingExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.SniffFailure
import androidx.media3.extractor.mp3.Mp3Extractor
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.abs

/**
 * An MP3 or AAC file without a word about its length gets one from its size and its first frames. With a variable
 * bit rate that can be much too short, and then a good place seems to lie past the end. This knows of which files
 * the length is such a guess, and which guess proved wrong. Any thread may ask.
 */
class GuessedLengths {
    private enum class State { Open, Wrong, Right }

    /** [realMs] is known once the file was read to its end, and until it is opened again. */
    private data class Guess(val lengthMs: Long, val canReadUpTo: Boolean, val state: State = State.Open, val realMs: Long? = null)

    private val guesses = ConcurrentHashMap<String, Guess>()

    /** The length of [fileId] is a guess. What was found out about the same guess stays. */
    fun guessed(fileId: String, lengthMs: Long, canReadUpTo: Boolean) {
        guesses.compute(fileId) { _, old ->
            when {
                old?.state == State.Wrong -> old
                old?.state == State.Right && old.lengthMs == lengthMs -> old.copy(realMs = null)
                else -> Guess(lengthMs, canReadUpTo)
            }
        }
    }

    /** Whether a place at [offsetMs] speaks against the guess. */
    fun doubts(fileId: String, offsetMs: Long) =
        guesses[fileId]?.let { it.state == State.Open && offsetMs > it.lengthMs + PAST_END_MS } == true

    /** Whether reading the file from its start finds a place past the guess. */
    fun canReadUpTo(fileId: String) = guesses[fileId]?.canReadUpTo == true

    fun isWrong(fileId: String) = guesses[fileId]?.state == State.Wrong

    fun wrong(fileId: String) {
        guesses.computeIfPresent(fileId) { _, old -> old.copy(state = State.Wrong) }
    }

    fun isReadAnew(fileId: String) {
        guesses.computeIfPresent(fileId) { _, old -> old.copy(realMs = null) }
    }

    /** All of it was read, and it is [realMs] long. Only that can show that the guess was right after all. */
    fun wasRead(fileId: String, realMs: Long) {
        guesses.computeIfPresent(fileId) { _, old ->
            old.copy(state = if (abs(realMs - old.lengthMs) <= PAST_END_MS) State.Right else State.Wrong, realMs = realMs)
        }
    }

    /** The length to go by when ExoPlayer tells [toldMs]; null when that is unset or 0, as nobody knows it then. */
    fun lengthOf(fileId: String, toldMs: Long): Long? =
        if (toldMs < 0) null else (realOf(fileId) ?: toldMs).takeIf { it > 0 }

    fun realOf(fileId: String) = guesses[fileId]?.realMs

    /** Where to go when the file was read to its end and [offsetMs] isn't in it; null when it is, or isn't known. */
    fun insteadOf(fileId: String, offsetMs: Long): Long? =
        realOf(fileId)?.takeIf { offsetMs > it + PAST_END_MS }?.let { maxOf(0, it - BEFORE_END_MS) }
}

/**
 * ExoPlayer's own, which tell [lengths] of each guess. An MP3 whose guess is wrong is read from its start up
 * to the place asked for: nothing else tells where that is.
 */
@OptIn(UnstableApi::class)
class GuessingExtractors(private val lengths: GuessedLengths) : ExtractorsFactory {
    private val usual = DefaultExtractorsFactory().setConstantBitrateSeekingEnabled(true)

    override fun createExtractors(): Array<Extractor> = usual.createExtractors()

    override fun createExtractors(uri: Uri, responseHeaders: Map<String, List<String>>): Array<Extractor> {
        val fileId = uri.authority.orEmpty()
        return usual.createExtractors(uri, responseHeaders).map {
            if (it is Mp3Extractor && lengths.isWrong(fileId)) ReadsUpTo(fileId, lengths) else TellsGuess(it, fileId, lengths)
        }.toTypedArray()
    }
}

/** [Extractor]'s methods with a body are not delegated by themselves. */
@OptIn(UnstableApi::class)
private abstract class Wrapped(protected val inner: Extractor) : Extractor by inner {
    override fun getSniffFailureDetails(): List<SniffFailure> = inner.sniffFailureDetails
    override fun getUnderlyingImplementation(): Extractor = inner.underlyingImplementation

    override fun init(output: ExtractorOutput) = inner.init(object : ForwardingExtractorOutput(output) {
        override fun seekMap(seekMap: SeekMap) {
            // Before ExoPlayer hears of it, which then tells the engine.
            told(seekMap)
            super.seekMap(seekMap)
        }
    })

    abstract fun told(seekMap: SeekMap)
}

@OptIn(UnstableApi::class)
private class TellsGuess(inner: Extractor, private val fileId: String, private val lengths: GuessedLengths) : Wrapped(inner) {
    override fun told(seekMap: SeekMap) {
        if (seekMap.isEstimated && seekMap.durationUs != C.TIME_UNSET) {
            lengths.guessed(fileId, seekMap.durationUs / 1000, canReadUpTo = inner is Mp3Extractor)
        }
    }
}

@OptIn(UnstableApi::class)
private class ReadsUpTo(private val fileId: String, private val lengths: GuessedLengths) :
    Wrapped(Mp3Extractor(Mp3Extractor.FLAG_ENABLE_INDEX_SEEKING)) {
    override fun init(output: ExtractorOutput) {
        lengths.isReadAnew(fileId)
        super.init(output)
    }

    /** At the end of the file it tells the length again, and that one is exact. */
    override fun told(seekMap: SeekMap) {
        if (seekMap.durationUs != C.TIME_UNSET) lengths.wasRead(fileId, seekMap.durationUs / 1000)
    }

    override fun read(input: ExtractorInput, seekPosition: PositionHolder) = inner.read(OfUnknownLength(input), seekPosition)

    /** With a length the extractor would guess again, and not keep an index. */
    private class OfUnknownLength(input: ExtractorInput) : ForwardingExtractorInput(input) {
        override fun getLength() = C.LENGTH_UNSET.toLong()
    }
}
