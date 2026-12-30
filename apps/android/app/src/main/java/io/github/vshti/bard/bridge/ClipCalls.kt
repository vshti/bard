package io.github.vshti.bard.bridge

import io.github.vshti.bard.keep.NotOnScreen
import io.github.vshti.bard.keep.Reader
import io.github.vshti.bard.keep.Slice
import io.github.vshti.bard.keep.sliceOf
import org.json.JSONObject

/** A piece of a sound inside an ebook. */
data class Clip(val soundId: String, val slice: Slice, val beginMs: Long, val endMs: Long, val rate: Float, val volume: Float)

interface ClipSound {
    /** Returns once it is over, or was stopped, also by the next one. Throws when it can't be played. */
    suspend fun play(clip: Clip)
    fun stop()
}

/** Plan 6.3: a sentence that is said again. It has a player of its own, so the book's place knows nothing of it. */
class ClipCalls(private val isFront: () -> Boolean, private val isSignedOut: () -> Boolean, private val sound: ClipSound) {
    suspend fun play(data: JSONObject) {
        val clip = Reader(data).run {
            val slice = inner("inside").let(::sliceOf)
            Clip(id("fileId"), slice, rounded("beginMs"), rounded("endMs"), number("rate").toFloat(), number("volume").toFloat())
        }
        Reader(data).run {
            if (clip.beginMs < 0) bad("beginMs")
            if (clip.endMs <= clip.beginMs) bad("endMs")
            if (clip.rate !in 0.25f..5f) bad("rate")
            if (clip.volume !in 0f..1f) bad("volume")
        }
        if (!isFront()) throw NotOnScreen()
        if (isSignedOut()) throw Refused()
        sound.play(clip)
    }

    fun stop() = sound.stop()
}
