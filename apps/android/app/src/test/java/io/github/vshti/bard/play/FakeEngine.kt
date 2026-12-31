package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.keep.HOUR
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Plays silence in virtual time, and behaves as ExoPlayer does where that matters. */
class FakeEngine(private val scope: CoroutineScope, private val clock: Clock) : Engine {
    override var listener: EngineListener? = null

    /** What is really in the files; an hour when not said. */
    val lengths = mutableMapOf<String, Long?>()
    val fixed = mutableSetOf<String>()
    /** The length that was guessed, too short, of files in which no place past it can be found. They do play on past it. */
    val unreachableFrom = mutableMapOf<String, Long>()
    var opensInMs = 100L
    /** From a seek, or Play, to the sound. */
    var buffersMs = 0L
    /** No byte comes in; what is loaded plays on for [bufferMs]. */
    var offline = false
    var bufferMs = 0L
    /** What the next opening of a file ends with. */
    var fails: Trouble? = null
    /** A call that is on already refuses the sound. */
    var refused = false
    private var suspended = false

    override var uneven = emptyMap<String, Uneven>()
    override var volume = 1f
    override var rate = 1.0
    var effects = Triple(false, false, false)
    override var pauseOnUnplug = false
    /** What was asked for and what happened, in order. */
    val log = mutableListOf<String>()
    /** Every stretch of sound, as the file, and the offsets from and to. */
    val heard = mutableListOf<Triple<String, Long, Long>>()

    private var files = emptyList<String>()
    private var known = mutableSetOf<Int>()
    private var at = Spot(0, 0)
    private var play = false
    private var sinceMs: Long? = null
    private var work: Job? = null

    override val loaded get() = files.isNotEmpty()
    override var received = 0L
    private fun real(i: Int) = lengths.getOrDefault(files[i], HOUR)
    override fun lengthOf(partIndex: Int): Long? {
        if (partIndex !in known) return null
        val guess = unreachableFrom[files[partIndex]] ?: return real(partIndex)
        return guess.takeUnless { partIndex == at.partIndex && spot!!.offsetMs > it }
    }
    /** That a place can't be found shows only once it is sought. */
    var tellsTooLate = false
    override fun canSeek(to: Spot) = tellsTooLate || to.partIndex !in known || !isUnreachable(to)
    private fun isUnreachable(to: Spot) = unreachableFrom[files[to.partIndex]]?.let { to.offsetMs > it } == true
    override val spot: Spot?
        get() = if (!loaded) null else Spot(at.partIndex, at.offsetMs + (sinceMs?.let { ((clock.elapsedMs() - it) * rate).toLong() } ?: 0))

    override fun load(fileIds: List<String>, at: Spot, play: Boolean) {
        log += "load ${fileIds[at.partIndex]} ${at.offsetMs}"
        unload()
        files = fileIds
        this.at = at
        this.play = play
        go()
    }

    override fun play() {
        check(loaded)
        play = true
        suspended = false
        go()
    }

    override fun pause() {
        if (loaded) log += "pause"
        if (sinceMs != null) stopSound() // opening the file goes on
        play = false
        suspended = false
    }

    override fun seek(to: Spot) {
        log += "seek ${files[to.partIndex]} ${to.offsetMs}"
        if (to.partIndex in known && isUnreachable(to)) {
            listener?.opened(to.partIndex, null, false)
            return
        }
        val length = lengthOf(to.partIndex)
        // Not out of the current file's data: the sound is gone for a moment.
        stopSound()
        at = if (length != null) to.copy(offsetMs = minOf(to.offsetMs, length)) else to
        go()
    }

    override fun unload() {
        stopSound()
        work?.cancel()
        files = emptyList()
        known.clear()
        play = false
        suspended = false
    }

    private fun stopSound() {
        work?.cancel()
        val now = spot ?: return
        if (sinceMs == null) return
        heard += Triple(files[at.partIndex], at.offsetMs, now.offsetMs)
        at = now
        sinceMs = null
        listener?.sound(false)
    }

    private fun go() {
        work?.cancel()
        work = scope.launch {
            if (at.partIndex !in known) {
                while (offline) delay(100)
                delay(opensInMs)
                received += 1_000
                fails?.let {
                    fails = null
                    unload()
                    listener?.failed(it)
                    return@launch
                }
                known += at.partIndex
                val canSeek = files[at.partIndex] !in fixed && !isUnreachable(at)
                if (!canSeek) at = at.copy(offsetMs = 0)
                listener?.opened(at.partIndex, real(at.partIndex), canSeek)
            }
            if (buffersMs > 0) delay(buffersMs)
            if (!play || suspended) return@launch
            if (refused) {
                play = false
                listener?.halted()
                return@launch
            }
            sound()
        }
    }

    private suspend fun sound() {
        while (true) {
            sinceMs = clock.elapsedMs()
            listener?.sound(true)
            val end = real(at.partIndex) ?: Long.MAX_VALUE
            val untilEnd = (maxOf(0, end - at.offsetMs) / rate).toLong()
            val untilDry = if (offline) bufferMs else Long.MAX_VALUE
            val from = clock.elapsedMs()
            while (clock.elapsedMs() - from < minOf(untilEnd, untilDry)) {
                delay(minOf(100, minOf(untilEnd, untilDry) - (clock.elapsedMs() - from)))
                if (offline && untilDry == Long.MAX_VALUE) return dry(bufferMs - 100)
                if (!offline) received += 100
            }
            if (untilDry < untilEnd) return dry(0)
            heard += Triple(files[at.partIndex], at.offsetMs, end)
            sinceMs = null
            if (at.partIndex == files.lastIndex) {
                at = at.copy(offsetMs = end)
                listener?.sound(false)
                listener?.ended()
                return
            }
            at = Spot(at.partIndex + 1, 0)
            known += at.partIndex
            sinceMs = clock.elapsedMs()
            listener?.passedInto(at.partIndex)
        }
    }

    private suspend fun dry(moreMs: Long) {
        var left = moreMs
        while (left > 0 && offline) {
            delay(100)
            left -= 100
        }
        if (offline) {
            val now = spot!!
            heard += Triple(files[at.partIndex], at.offsetMs, now.offsetMs)
            at = now
            sinceMs = null
            listener?.sound(false)
            while (offline) delay(100)
            received += 1_000
        } else {
            at = spot!!
        }
        go()
    }

    // ---- what happens from outside

    fun suspend(on: Boolean) {
        if (!play) return
        if (on && sinceMs != null) stopSound()
        suspended = on
        listener?.suspended(on)
        if (on) return
        // As ExoPlayer: it plays again in the same moment, and says so whatever the listener has asked for since.
        sinceMs = clock.elapsedMs()
        listener?.sound(true)
        go()
    }

    /** Headphones pulled out, or another app that plays now. */
    fun halt() {
        if (!play) return
        stopSound()
        play = false
        listener?.halted()
    }

    fun fail(trouble: Trouble) {
        unload()
        listener?.failed(trouble)
    }

    override fun setEffects(skipSilence: Boolean, volumeBoost: Boolean, calmLoud: Boolean) {
        effects = Triple(skipSilence, volumeBoost, calmLoud)
    }
}
