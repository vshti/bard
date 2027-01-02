package io.github.vshti.bard.voice

import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.play.MarkLog
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.PlaybackListener
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Why nothing was understood. The names are those of `VoiceTrouble` in `platform/types.ts`. */
enum class Deaf {
    /** Android lets Bard listen only when it was on the screen since its process began. */
    Closed,
    /** The glasses have no microphone for the phone: in Android, calls are off for them. */
    NoMicrophone,
    /** There was no sound at all, or nobody spoke. */
    Quiet,
    /** Somebody spoke, and the phone found no words in it. */
    NoWords,
    /** The phone can't turn speech into words by itself, or not yet. */
    NoSpeech,
}

/** [words]: what it may have been, the likeliest first. [loudest]: 0 to 100. */
class Heard(val words: List<String>, val deaf: Deaf?, val microphone: String?, val loudest: Int)

/** The microphone and the voice that answers, at the listener's ear. */
interface Ear {
    /** Makes a short sound, and hears one sentence after it. [titles] are likely in it. */
    suspend fun hear(titles: List<String>): Heard

    /** Waits until it is said. */
    suspend fun say(text: String)

    /** The microphone is off, and the sound as good as before. Also after a [hear] that was called off. */
    suspend fun close()
}

/** The texts of the answers. */
interface Answers {
    fun marked(): String
    fun notMarked(): String
    fun sleeps(minutes: Int): String
    fun sleepsAtChapter(): String
    fun noSleep(): String
    fun sleepHowLong(): String
    fun noBook(said: String): String
    fun unknown(said: String): String
    fun deaf(why: Deaf): String
}

/** Books that can be started without the page, the last one first. */
interface Books {
    suspend fun titles(): List<String>

    /** The one at [index] of [titles]. It plays from there on. False when it can't. */
    suspend fun start(index: Int): Boolean
}

/** What came of the last time. [did] is what Bard answered; null for what needs no words, as one hears it. */
class Last(val atMs: Long, val heard: Heard, val understood: Boolean, val did: String?)

/** From the press to the sound that goes on: a pause, one sentence, what it asks for. On the player's thread. */
class Talk(
    private val playback: Playback,
    private val marks: MarkLog,
    private val clock: Clock,
    private val scope: CoroutineScope,
    private val ear: Ear,
    private val texts: Answers,
    private val books: Books,
    /** Hears of every try that came to an end. */
    private val onLast: (Last) -> Unit = {},
) : PlaybackListener {
    private var job: Job? = null
    val isOn: Boolean get() = job?.isActive == true

    /** A second press calls it off. */
    fun pressed() {
        if (isOn) return end()
        job = scope.launch { once() }
    }

    fun end() {
        job?.cancel()
    }

    /** Somebody wants the book and not this: another button, or the other device. */
    override fun changed() {
        if (isOn && !isOver && playback.wantsSound) end()
    }

    private var isOver = false

    private suspend fun once() {
        isOver = false
        var plays = playback.wantsSound
        playback.session.pause()
        var started = false
        try {
            val titles = books.titles()
            val heard = ear.hear(titles)
            val ask = if (heard.deaf == null) askOf(heard.words, titles) else null
            var answer: String? = null
            when (ask) {
                null -> answer = texts.run { heard.deaf?.let(::deaf) ?: unknown(heard.words.firstOrNull().orEmpty()) }
                Ask.Mark -> answer = if (marks.add()) texts.marked() else texts.notMarked()
                Ask.Play -> plays = true
                Ask.Pause -> plays = false
                Ask.Nothing -> Unit
                is Ask.Skip -> {
                    val ms = ask.ms
                    when {
                        ms != null -> playback.session.skipBy(if (ask.forward) ms else -ms)
                        ask.forward -> playback.session.forward()
                        else -> playback.session.back()
                    }
                }
                is Ask.Sleep -> {
                    playback.session.setSleep(Sleep.Minutes(clock.nowMs() + ask.minutes * 60_000L))
                    answer = texts.sleeps(ask.minutes)
                }
                Ask.SleepAtChapterEnd -> {
                    playback.session.setSleep(Sleep.EndOfChapter)
                    answer = texts.sleepsAtChapter()
                }
                Ask.NoSleep -> {
                    playback.session.setSleep(null)
                    answer = texts.noSleep()
                }
                Ask.SleepHowLong -> answer = texts.sleepHowLong()
                is Ask.Start -> if (ask.index == null) answer = texts.noBook(ask.said) else {
                    // The sound of a book needs the good way to the ear.
                    ear.close()
                    isOver = true
                    started = books.start(ask.index)
                    if (!started) answer = texts.noBook(titles[ask.index])
                }
            }
            onLast(Last(clock.nowMs(), heard, ask != null, answer))
            answer?.let { ear.say(it) }
            if (!plays && !started) {
                // No pause comes after this that would send the place.
                playback.placeOnDisk()
                playback.sendPlace()
            }
        } finally {
            isOver = true
            // Also when it was called off: somebody who presses twice wants to go on listening.
            scope.launch {
                ear.close()
                if (plays && !started && !playback.wantsSound) playback.session.play()
            }
        }
    }
}
