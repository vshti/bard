package io.github.vshti.bard.play

/**
 * What makes the sound: ExoPlayer in the app. It only does what it is told and says what happens; what to
 * do about that is up to [Playback]. All of it on the player's thread.
 */
interface Engine {
    var listener: EngineListener?

    /** Whether it has files. Not after [unload], which is also what a [EngineListener.failed] leaves. */
    val loaded: Boolean

    /** Where the audio stands; null when nothing is loaded. */
    val spot: Spot?

    /** The length of a file; null as long as it isn't known, and when the audio is already past what was guessed. */
    fun lengthOf(partIndex: Int): Long?

    /** How many bytes came in so far, to tell a slow connection from none. */
    val received: Long

    /** Of the files loaded from now on: those whose times ExoPlayer would only guess. */
    var uneven: Map<String, Uneven>

    /** Opens the files anew, so nothing is left of what was known of them. */
    fun load(fileIds: List<String>, at: Spot, play: Boolean)
    fun play()
    fun pause()

    /** False when the place can't be found in the file that is open, though the audio may be there. */
    fun canSeek(to: Spot): Boolean
    fun seek(to: Spot)
    fun unload()

    var rate: Double
    var volume: Float
    fun setEffects(skipSilence: Boolean, volumeBoost: Boolean, calmLoud: Boolean)
    var pauseOnUnplug: Boolean
}

interface EngineListener {
    /**
     * The file that is loaded now has been opened. [lengthMs] is null when nothing tells it. [canSeek] is false
     * when the place can't be found in it. That may show only at a seek, and is said before [Engine.seek] returns.
     */
    fun opened(partIndex: Int, lengthMs: Long?, canSeek: Boolean)

    /** There is sound from now on, or none. */
    fun sound(on: Boolean)

    /** Another app's sound or a call suspends it; it goes on by itself. */
    fun suspended(on: Boolean)

    /** It was paused from outside for good: another app plays now, or the headphones are gone. */
    fun halted()

    /** A file ended, and the next one, [partIndex], plays. */
    fun passedInto(partIndex: Int)

    /** The last file ended. */
    fun ended()

    fun failed(trouble: Trouble)
}
