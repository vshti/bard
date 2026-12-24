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
import androidx.media3.extractor.mp3.Mp3Extractor
import java.util.concurrent.ConcurrentHashMap

/**
 * An MP3 without a word about its length gets one from its size and its first frame. With a variable bit rate
 * that can be much too short, and then a good place seems to lie past the end. This knows of which files the
 * length is such a guess, and of which it proved wrong. Any thread may ask.
 */
class GuessedLengths {
    private enum class Guess { Open, Wrong, Right }

    private val guesses = ConcurrentHashMap<String, Guess>()

    /** The length of [fileId] is a guess. What is known of it stays. */
    fun guessed(fileId: String) {
        guesses.putIfAbsent(fileId, Guess.Open)
    }

    /** Whether a place at [offsetMs] speaks against the [lengthMs] that was guessed. */
    fun doubts(fileId: String, offsetMs: Long, lengthMs: Long) =
        guesses[fileId] == Guess.Open && offsetMs > lengthMs + PAST_END_MS

    fun isWrong(fileId: String) = guesses[fileId] == Guess.Wrong

    fun wrong(fileId: String) {
        guesses[fileId] = Guess.Wrong
    }

    /** The whole file was read, and the place is not in it. */
    fun right(fileId: String) {
        guesses[fileId] = Guess.Right
    }
}

/**
 * ExoPlayer's own, which tell [lengths] of each guess. A file whose guess is wrong is read from its start up
 * to the place asked for: nothing else tells where that is.
 */
@OptIn(UnstableApi::class)
class GuessingExtractors(private val lengths: GuessedLengths) : ExtractorsFactory {
    private val usual = DefaultExtractorsFactory().setConstantBitrateSeekingEnabled(true)

    override fun createExtractors(): Array<Extractor> = usual.createExtractors()

    override fun createExtractors(uri: Uri, responseHeaders: Map<String, List<String>>): Array<Extractor> {
        val fileId = uri.authority.orEmpty()
        return usual.createExtractors(uri, responseHeaders)
            .map { if (it is Mp3Extractor) Mp3(fileId, lengths, lengths.isWrong(fileId)) else it }.toTypedArray()
    }
}

@OptIn(UnstableApi::class)
private class Mp3(private val fileId: String, private val lengths: GuessedLengths, private val readsUpTo: Boolean) : Extractor {
    private val mp3 = Mp3Extractor(
        if (readsUpTo) Mp3Extractor.FLAG_ENABLE_INDEX_SEEKING else Mp3Extractor.FLAG_ENABLE_CONSTANT_BITRATE_SEEKING,
    )

    override fun sniff(input: ExtractorInput) = mp3.sniff(input)

    override fun init(output: ExtractorOutput) = mp3.init(object : ForwardingExtractorOutput(output) {
        override fun seekMap(seekMap: SeekMap) {
            if (!readsUpTo && seekMap.isEstimated) lengths.guessed(fileId)
            super.seekMap(seekMap)
        }
    })

    override fun read(input: ExtractorInput, seekPosition: PositionHolder) =
        mp3.read(if (readsUpTo) OfUnknownLength(input) else input, seekPosition)

    override fun seek(position: Long, timeUs: Long) = mp3.seek(position, timeUs)
    override fun release() = mp3.release()
    override fun getUnderlyingImplementation(): Extractor = mp3

    /** With a length the extractor would guess again, and not keep an index. */
    private class OfUnknownLength(input: ExtractorInput) : ForwardingExtractorInput(input) {
        override fun getLength() = C.LENGTH_UNSET.toLong()
    }
}
