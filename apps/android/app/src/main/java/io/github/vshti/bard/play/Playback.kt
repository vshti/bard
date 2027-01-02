package io.github.vshti.bard.play

import io.github.vshti.bard.keep.Awake
import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.keep.FileSpot
import io.github.vshti.bard.keep.GivenBack
import io.github.vshti.bard.keep.HandedBook
import io.github.vshti.bard.keep.HandedSettings
import io.github.vshti.bard.keep.Handoff
import io.github.vshti.bard.keep.HeardPlace
import io.github.vshti.bard.keep.Keep
import io.github.vshti.bard.keep.LOOK_MS
import io.github.vshti.bard.keep.Live
import io.github.vshti.bard.keep.Look
import io.github.vshti.bard.keep.LookTurn
import io.github.vshti.bard.keep.NotOnScreen
import io.github.vshti.bard.keep.Owner
import io.github.vshti.bard.keep.PhoneSettings
import io.github.vshti.bard.keep.Saving
import io.github.vshti.bard.keep.Sent
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.Slice
import io.github.vshti.bard.keep.forgettingOf
import io.github.vshti.bard.keep.TAKEOVER_MS
import io.github.vshti.bard.keep.looksFirst
import io.github.vshti.bard.place.BookParts
import io.github.vshti.bard.place.Part
import io.github.vshti.bard.place.Place
import io.github.vshti.bard.place.bookMsAt
import io.github.vshti.bard.place.findIn
import io.github.vshti.bard.place.timeOf
import java.io.IOException
import java.time.ZoneId
import kotlin.coroutines.ContinuationInterceptor
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/** A place that lies further than this past the end of the audio isn't in it. */
const val PAST_END_MS = 1_000L

/** Such a place becomes one this long before the end: a wrong length must not end a file or a book. */
const val BEFORE_END_MS = 10_000L

/** Play at a place this close to the end of the book has nothing left to play. */
private const val AT_END_MS = 250L

const val SAVE_EVERY_MS = 15_000L
private const val POSITION_EVERY_MS = 250L

/** So far it goes back when something else cut off the sound for a moment. */
private const val AFTER_CUT_MS = 3_000L

/**
 * Without sound, and without a byte from Drive, for this long: then there is no connection. In a browser
 * the audio element gives up as soon as a request fails, so there it is much sooner; here a tunnel that is
 * a little longer than what was loaded must not end the listening.
 */
const val SILENT_MS = 30_000L

/** Paused for this long it lets the service go. Android keeps one in front no longer after a pause either. */
const val REST_MS = 10 * 60_000L

/** How long the end of the service waits for its one attempt to send. RetryJob goes on from there. */
private const val LAST_SEND_MS = 8_000L

/** So long it waits for a place on its way to Drive, before it goes on with another book. */
private const val SWITCH_MS = 6_000L

/** A timer of a hand-off that ran out longer ago than taking over takes has been dealt with. */
private const val STALE_SLEEP_MS = TAKEOVER_MS + 5_000L

/** An unsaved place this close to the stored one is the same: the screens saved it. */
private const val SAME_SAVE_MS = 2_000L

/** The names of `PlayerState` in the web app. */
enum class PlayState { Idle, Loading, Playing, Paused, Ended, Error }

/** What the notification, a headset or a car asks for, handed to the screens while they own the place. */
sealed interface Action {
    data object Play : Action
    data object Pause : Action
    data object Back : Action
    data object Forward : Action
    data class Seek(val to: Spot) : Action
    data class SetSleep(val sleep: Sleep?) : Action

    /** Ten minutes more on the timer. */
    data object ExtendSleep : Action

    /** Another book, by its id. */
    data class Start(val bookId: String) : Action
}

/** Called on the player's thread. */
interface PlaybackListener {
    /** Four times a second while there is sound, and after a seek. [atMs] is the date and time it was there. */
    fun position(spot: Spot, atMs: Long) {}
    fun state(state: PlayState, trouble: Trouble?) {}

    /** [Playback.silence] is another one. */
    fun silence() {}
    fun partEnded(partIndex: Int) {}

    /** The player is taken down for the screens as it is now: what is told from here on is newer than that. */
    fun given() {}

    /** The screens own the place from now on. */
    fun accepted() {}

    /** For the screens, as they own the place. False when they are not there to act on it. */
    fun action(action: Action): Boolean = false

    /** Something that the notification shows may have changed. */
    fun changed() {}

    /** Paused for so long that the service can go. */
    fun rested() {}
}

private const val DAY_MS = 24 * 3_600_000L

/** As `toSentence` in `rules.ts`: such a rewind goes on to the start of the sentence, if that is no further than this. */
private const val TO_SENTENCE_FROM_MS = 10_000L
private const val MOST_TO_SENTENCE_MS = 60_000L

/** As in `controller.ts`: Play this close to the start of a book begins it, after its opening. */
private const val AT_START_MS = 1_000L
/** Longer than this from one look at the place to the next is a jump. */
private const val MOST_BETWEEN_MS = 5_000L
/** Of the last file, played after the credits are left out. */
private const val LAST_MOMENT_MS = 300L

/** How far Play goes back after a pause this long, as in the web app. */
fun rewindMs(pausedMs: Long): Long = when {
    pausedMs >= 7 * DAY_MS -> 60_000
    pausedMs >= 3 * DAY_MS -> 30_000
    pausedMs >= DAY_MS -> 20_000
    pausedMs >= 3_600_000 -> 10_000
    pausedMs >= 60_000 -> 2_000
    else -> 0
}

/** As the web app's `useSpeed`: a record can hold any number. */
private fun usableRate(rate: Double): Double = (rate.coerceIn(0.5, 3.0) * 10).roundToInt() / 10.0

/**
 * Plays, and sees to it that the place is kept: what to do on each event, and when to save and send.
 * There is one for the whole process, and it outlives the service. Everything here is called on the
 * player's thread, which is that of [scope]; nothing waits.
 *
 * [load], [play], [pause] and the other plain commands are those of the screens. They do nothing, and say
 * false, while Bard is off screen and native owns the place. What the notification, a headset or a car
 * wants goes through [Session], and always works.
 */
class Playback(
    private val engine: Engine,
    private val keep: Keep,
    private val clock: Clock,
    private val scope: CoroutineScope,
    /** `AudioManager.mode`. */
    private val audioMode: () -> Int,
    /** Sound is wanted, so the service has to be there. */
    private val startService: () -> Unit,
    /** Keeps the phone awake on the way from Play to the sound; from there on the engine does. */
    private val stayAwake: (Boolean) -> Unit,
    /** Where the player finds the sounds of an ebook. */
    private val slices: Slices = Slices(),
    private val naps: NapStore = NapInMemory(),
) : EngineListener {
    private val listeners = LinkedHashSet<PlaybackListener>()

    private var fileIds = emptyList<String>()
    /** Where it is, or was when it paused. */
    private var at = Spot(0, 0)
    /** The audio has [at]; before that [at] is only where it should go. */
    private var opened = false
    /** The place before a jump that Bard made for Play. It is the one that counts until there is sound. */
    private var before: Spot? = null
    /** There was sound or a seek since the load, so the place may be saved. */
    private var heard = false
    private var heardAtMs = 0L
    /** [HeardPlace.under] of it. */
    private var heardUnder: Long? = null
    private var atEnd = false
    /** The place in the book at the last look at it: from there to the next is listening, unless somebody jumped. */
    private var playedToMs = 0L

    /** It plays, or would if it could: also while it loads or is suspended. */
    private var wants = false
    private var sounding = false
    /** There was sound since the last Play. */
    private var started = false
    /** Play from rest: at the very end of the book there is nothing to play. */
    private var fromRest = false
    private var trouble: Trouble? = null
    private val interruptions = Interruptions()
    /** When something else last cut off the sound. */
    private var cutAtMs = 0L
    private var pausedAtMs: Long? = null

    private var speed = 1.0
    private var userVolume = 1f
    private var volume = 1f
    private val sleepTimer = SleepTimer()
    /** The hand-off whose timer was taken. */
    private var sleepFrom: Handoff? = null
    /** With a timer: where it was set, and where somebody last did something. For [Nap]. */
    private var timerSetAt: FileSpot? = null
    private var touchedAt: FileSpot? = null
    /** The timer of minutes that ends with a sentence already. */
    private var lastWords: Sleep? = null
    /** Where in the book the timer of minutes ends, once it waits for a scene. */
    private var sceneEndMs: Long? = null
    /** Somebody wants no timer tonight. */
    private var noNightUntilMs = 0L
    /** The hand-off came in this process, and not from the disk. */
    private var handedHere = false

    /** On the way to the sound. */
    private var starting: Job? = null
    private var ticker: Job? = null
    private var rest: Job? = null
    private var takingOver: Job? = null

    /** Counts the times Bard left the screen or its page ended. */
    private var visit = 0

    private var wasNative = true
    /** Heard while the screens owned the place, who may not have come to saving it. */
    private var unsaved: HeardPlace? = null
    private var saving: Job? = null
    /** Skips or a seek that first have to load the book, or look in Drive. */
    private var moving: Job? = null
    /** Where they go, each from the one before. */
    private val moves = ArrayDeque<() -> Spot>()
    private var savedAtMs = 0L
    private var newsAtMs = 0L
    private var newsBytes = 0L
    private var toldChapterEndMs = 0L
    private var told: Pair<PlayState, Trouble?>? = null
    private var toldSilence: Silence? = null

    /** The screens loaded this place then, and there was no sound or pause since. */
    private var loadedAtMs: Long? = null

    /** Counts what may have changed who owns the place, and Play waits for that while it is [undecided]. */
    private val turnOfOwner = MutableStateFlow(0)
    private val undecided = MutableStateFlow(false)

    /** The look in Drive that Play waits for, or a skip. */
    private var looking: LookTurn? = null

    /** When the last look began that Drive answered, and that left nothing to the screens. */
    private var lookedAtMs: Long? = null

    init {
        engine.listener = this
    }

    fun add(listener: PlaybackListener) { listeners += listener }
    fun remove(listener: PlaybackListener) { listeners -= listener }

    // ---- what there is to see

    val state: PlayState
        get() = when {
            wants -> if (started) PlayState.Playing else PlayState.Loading
            trouble == Trouble.CantPlay || trouble == Trouble.PhoneFile -> PlayState.Error
            fileIds.isEmpty() -> PlayState.Idle
            atEnd -> PlayState.Ended
            engine.loaded && !opened -> PlayState.Loading
            else -> PlayState.Paused
        }
    val problem: Trouble? get() = trouble

    /** Play was asked for, and no pause since. */
    val wantsSound: Boolean get() = wants
    val hasSound: Boolean get() = sounding
    val isSuspended: Boolean get() = interruptions.suspended

    /** Null while there is sound, and in a pause. */
    val silence: Silence?
        get() = when {
            !wants -> null
            isSuspended -> Silence.Held
            else -> Silence.Waiting.takeUnless { hasSound }
        }
    val rate: Double get() = speed

    /** Null also when its minutes ran out during a pause. */
    val sleep: Sleep?
        get() = sleepTimer.sleep?.takeUnless { !wants && it is Sleep.Minutes && it.endsAtMs <= clock.nowMs() }

    /** A shake would do something: there is sound, and a timer that ends it. */
    val feelsShakes: Boolean get() = hasSound && sleep != null && keep.state?.onPhone?.shake != false

    /** What is being said may be on the lock screen. */
    val showsLines: Boolean get() = keep.state?.onPhone?.lines == true

    /** The books that can go on without the page, the last one first. Not one that is finished, or that has no sound from its place on. */
    val books: List<HandedBook>
        get() = keep.state?.takeUnless { it.forgets }?.let { now -> listOf(now) + now.shelf }.orEmpty()
            .filter { it.handoff != null && !it.isPastSound && (it.kept?.finished ?: it.record?.finished) != true }.map { it.handoff!!.book }

    val settings: HandedSettings? get() = keep.state?.handoff?.settings

    /** The book to show and the place in it: what is loaded, else what Play would start with. */
    val shown: Pair<HandedBook, Spot>?
        get() {
            val stored = keep.state
            val next = toTake()
            return when {
                next != null -> next.handoff.book to spotOf(next)
                else -> stored?.handoff?.book?.takeIf(::isLoaded)?.to(placeNow())
            }
        }

    /**
     * As [shown], and also while the screens have the place and nothing is loaded yet. Not a book that was reset,
     * until it plays again: it counts as never begun.
     */
    val lastBook: Pair<HandedBook, Spot>?
        get() = if (!wants && keep.state?.isReset == true) null else shown ?: keep.state?.takeUnless { it.forgets }?.let { stored ->
            stored.handoff?.let { it.book to spotOf(Next(it, stored.goTo ?: stored.place, chosen = false)) }
        }

    /** The player as it is, for the screens. It may be called on any thread. */
    suspend fun live(): Live? = withContext(scope.coroutineContext[ContinuationInterceptor]!!) {
        if (fileIds.isEmpty()) return@withContext null
        val spot = placeNow()
        Live(fileIds, spot.partIndex, spot.offsetMs, wants, speed, atEnd, sleep, pausedAtMs, lookedAtMs, awake, nightOff = clock.nowMs() < noNightUntilMs)
    }

    /** The notification reads the cover again. */
    fun coverChanged() = changed()

    /** The words of the book have come, or are gone. */
    fun linesChanged() = changed()

    // ---- commands of the screens

    /** Loads, and stays paused. That is no listening, so nothing is saved for the new place. */
    fun load(fileIds: List<String>, partIndex: Int, offsetMs: Long, inside: Map<String, Slice> = emptyMap(), uneven: Map<String, Uneven> = emptyMap()): Boolean = fromScreens {
        require(partIndex in fileIds.indices)
        callOffMoves()
        endLook()
        if (wants) {
            follow()
            save()
        }
        wantNoSound()
        keep.settleGoTo()
        slices.put(inside)
        engine.uneven = uneven
        open(fileIds, Spot(partIndex, maxOf(0, offsetMs)))
        pausedAtMs = null
        loadedAtMs = clock.nowMs()
        engine.load(fileIds, at, play = false)
        applySettings()
        changed()
    }

    /** Plays what is loaded. The rewind and the place to go to are the screens' own work. */
    fun play(): Boolean = fromScreens {
        if (fileIds.isEmpty()) return@fromScreens
        if (undecided.value) starting?.cancel() else if (goOn()) return@fromScreens
        begin()
        makeSound(rewinds = false)
    }

    fun pause(): Boolean = fromScreens { halt() }
    fun seek(partIndex: Int, offsetMs: Long): Boolean = fromScreens {
        if (partIndex in fileIds.indices) moveTo(Spot(partIndex, maxOf(0, offsetMs)))
    }
    fun skip(deltaMs: Long): Boolean = fromScreens { if (fileIds.isNotEmpty()) moveTo(skipSpot(deltaMs)) }

    fun setRate(rate: Double): Boolean = fromScreens {
        speed = usableRate(rate)
        engine.rate = speed
        changed()
    }

    fun setVolume(volume: Float): Boolean = fromScreens {
        userVolume = volume.coerceIn(0f, 1f)
        setLoudness()
    }

    fun setEffects(skipSilence: Boolean, volumeBoost: Boolean, calmLoud: Boolean): Boolean =
        fromScreens { engine.setEffects(skipSilence, volumeBoost, calmLoud) }

    fun setSleep(sleep: Sleep?): Boolean = fromScreens { startSleep(sleep) }

    private inline fun fromScreens(work: () -> Unit): Boolean {
        if (!keep.screensMayCommand) return false
        work()
        return true
    }

    // ---- commands of the session

    /** What the notification, a headset, a watch or a car wants. The screens do it while they own the place. */
    inner class Session {
        fun play() = byOwner(Action.Play, ::resume)

        /** Never waits for the screens, which may be asleep: silence is safe, and they hear of it. */
        fun pause() {
            touched()
            halt()
            if (keep.mayWebWrite()) listeners.any { it.action(Action.Pause) }
        }
        fun back() = byOwner(Action.Back) { settings?.let { skipFromSession(-it.skipBackMs) } }
        fun forward() = byOwner(Action.Forward) { settings?.let { skipFromSession(it.skipForwardMs) } }

        /** By so much, as the listener said it. Negative is back. */
        fun skipBy(deltaMs: Long) {
            val isScreens = keep.mayWebWrite() && fileIds.isNotEmpty()
            if (isScreens && listeners.any { it.action(Action.Seek(skipSpot(deltaMs))) }) return
            touched()
            skipFromSession(deltaMs)
        }

        /** To a time in the chapter that is [shown]. */
        fun seekInChapter(positionMs: Long) {
            val (book, spot) = shown ?: return
            val to = book.spotIn(spot, positionMs)
            byOwner(Action.Seek(to)) {
                callOffMoves()
                move(looks = false) { to }
            }
        }

        /** To a place that another device names, if this is the book that is [shown]. */
        fun goTo(bookId: String, fileId: String, offsetMs: Long) {
            val book = shown?.first?.takeIf { it.id == bookId } ?: return
            val to = Spot(book.files.parts.indexOfFirst { it.fileId == fileId }.takeIf { it >= 0 } ?: return, offsetMs)
            byOwner(Action.Seek(to)) {
                callOffMoves()
                move(looks = false) { to }
            }
        }

        /**
         * Goes on with one of [books], from where the listener was in it. The sound of now stops, and its place is kept.
         * False when that can't be: then it stays as it is, paused.
         */
        suspend fun start(bookId: String): Boolean {
            if (keep.state?.handoff?.book?.id == bookId) return true.also { play() }
            if (keep.mayWebWrite()) return listeners.any { it.action(Action.Start(bookId)) }
            halt()
            noticeOwner()
            placeOnDisk()
            if (!keep.switchTo(bookId, sleepTimer.sleep, SWITCH_MS).await()) return false
            empty() // what was loaded is of the other book
            if (keep.state?.run { isPastSound || handoff?.book?.isReady == false } == true) return false
            resume()
            return true
        }

        fun nextSleep() = nextSleep(sleep, clock.nowMs()).let { byOwner(Action.SetSleep(it)) { chooseSleep(it) } }

        /** The listener chose that one on another device. The book comes first, or its own timer would take the place of this. */
        fun setSleep(sleep: Sleep?) = byOwner(Action.SetSleep(sleep)) {
            if (toTake() == null) chooseSleep(sleep) else scope.launch { if (take()) chooseSleep(sleep) }
        }

        /** The phone was shaken. False when that means nothing now. */
        fun extendSleep(): Boolean {
            if (!feelsShakes) return false
            byOwner(Action.ExtendSleep) {
                val setAt = timerSetAt
                startSleep(extended(sleep, clock.nowMs(), leftInChapterMs()))
                timerSetAt = setAt ?: timerSetAt
            }
            return true
        }

        private inline fun byOwner(action: Action, own: () -> Unit) {
            if (keep.mayWebWrite() && listeners.any { it.action(action) }) return
            touched()
            own()
        }
    }

    val session = Session()

    // ---- who owns the place: the plugin tells these, and never [Keep] itself

    fun shown(): Deferred<Unit> {
        takingOver?.cancel()
        return keep.shown()
    }

    /** Bard left the screen, at [elapsedMs] by `SystemClock.elapsedRealtime()`. */
    fun left(elapsedMs: Long) {
        visit++
        val left = keep.left(elapsedMs)
        takingOver?.cancel()
        takingOver = scope.launch {
            left.await()
            noticeOwner()
            turnOfOwner.value++
            delay(maxOf(0, elapsedMs + TAKEOVER_MS - clock.elapsedMs()))
            ownsNow()
        }
    }

    // What [Keep] is told goes there at once: a new page may ask for the place right after this.

    fun leaveDone(): Job {
        val done = keep.leaveDone()
        return scope.launch {
            done.await()
            ownsNow()
        }
    }

    fun pageGone(): Job {
        visit++
        val gone = keep.pageGone()
        return scope.launch {
            gone.await()
            ownsNow()
        }
    }

    private suspend fun ownsNow() {
        turnOfOwner.value++
        keep.read().await()
        noticeOwner()
        if (isNative) keep.sendNow()
    }

    /** Whether the screens own the place. It waits for nothing, and may be called on any thread. */
    fun mayWebWrite(): Boolean = keep.mayWebWrite()

    /**
     * The listener has signed out: the sound stops, and all that is stored about the account and its books goes,
     * but for places that the screens lack. The sound stops at once, and nothing goes before [first] is done.
     * Throws IOException when some of it may still be on disk.
     */
    fun signOut(first: suspend () -> Unit = {}): Deferred<Unit> {
        halt()
        naps.write(null)
        val last = heardPlace()?.takeUnless { it.isAt(keep.state?.place) }
        empty()
        return scope.async {
            try {
                saving?.join() // a pause just now is among what the screens get
                first()
                keep.forget(last).await()
            } finally {
                empty() // a press of a button meanwhile
                listeners.toList().forEach { it.rested() }
            }
        }
    }

    /** As it was before anything was loaded. */
    private fun empty() {
        callOffMoves()
        wantNoSound()
        rest?.cancel()
        letGo()
        open(emptyList(), Spot(0, 0))
        pausedAtMs = null
        speed = 1.0
        sleepTimer.set(null, 0)
        sleepFrom = null
        forgetTouches()
        changed()
    }

    /** See [io.github.vshti.bard.keep.PlaceStore.putNarration]. */
    fun putNarration(table: String): Deferred<Boolean> = keep.putNarration(table)

    fun putHandoff(handoff: Handoff): Deferred<Boolean> = scope.async {
        try {
            keep.putHandoff(handoff).await().also { if (it) handedHere = true }
        } finally {
            applySettings()
            changed()
        }
    }

    /** Whoever owns the place, and with no book open too. Throws IOException when it is not on disk; it counts all the same. */
    fun setPhone(phone: PhoneSettings): Deferred<Unit> = scope.async {
        if (phone.bedtime != keep.state?.phone?.bedtime) noNightUntilMs = 0
        val onDisk = keep.setPhone(phone).await()
        applySettings()
        changed()
        if (!onDisk) throw IOException("not on disk")
    }

    /** The listener has given access on Google's screen: nobody has to ask for that any more. */
    fun signedIn() {
        if (trouble != Trouble.SignInNeeded) return
        trouble = null
        changed()
    }

    /** See [io.github.vshti.bard.keep.PlaceStore.update]. */
    fun putProgress(bookId: String, progress: JSONObject): Deferred<Boolean> = scope.async {
        try {
            val loaded = keep.state?.handoff?.book?.let(::isLoaded) == true
            keep.putProgress(bookId, progress, loaded).await()
        } finally {
            changed()
        }
    }

    /**
     * A Play on its way to the sound gets there first, so this can take the [LOOK_MS] of its look longer; a new
     * Play during that has a look of its own. Without the look it would play from here, and the screens take what
     * plays for the newest: another device's later place would be lost. And were native to move while it is asked
     * for the player and the places, the two would not belong together. A pause or a skip ends the look, and this
     * wait. The look of a skip is called off, and the skip with it, as from then on native can't look.
     */
    fun takeBack(): Deferred<GivenBack> {
        callOffMoves()
        if (starting == null) return keep.takeBack(::liveAndSaved)
        val asked = visit
        return scope.async {
            afterPlay(asked)
            keep.takeBack(::liveAndSaved).await()
        }
    }

    /** It waits as [takeBack] does, as it may have to give what that gives. */
    fun returned(id: Long): Deferred<GivenBack?> {
        callOffMoves()
        val asked = visit
        return scope.async {
            if (starting != null) afterPlay(asked)
            keep.returned(id, ::liveAndSaved).await().also { newer ->
                noticeOwner()
                if (newer == null) listeners.toList().forEach { it.accepted() }
                turnOfOwner.value++
            }
        }
    }

    /** Until no Play is on its way to the sound any more, but for one that itself waits for the screens. */
    private suspend fun afterPlay(asked: Int) {
        while (true) {
            val play = starting?.takeIf { it.isActive && !undecided.value } ?: break
            coroutineScope {
                val waits = launch { undecided.first { it } }
                select { listOf(play, waits).forEach { it.onJoin {} } }
                waits.cancel()
            }
        }
        // Bard left the screen, or its page ended: nobody would take what this gives.
        if (visit != asked) throw NotOnScreen()
    }

    /**
     * Native owns the place when this is asked, maybe since a moment ago. What was heard while Bard was
     * leaving the screen, and nobody saved, has to be among the places that are given with it.
     */
    private suspend fun liveAndSaved(): Live? =
        withContext(scope.coroutineContext[ContinuationInterceptor]!!) {
            saving?.join()
            noticeOwner()
            saving?.join()
            listeners.toList().forEach { it.given() }
            live()
        }

    private val isNative get() = keep.owner == Owner.Native

    private fun noticeOwner() {
        val stored = keep.state
        if (isNative == wasNative || (isNative && stored == null)) return
        wasNative = isNative
        if (wasNative) stored?.handoff?.let { takeOver(it, chosen = stored.goTo != null, stored.place) }
        setLoudness()
    }

    private fun takeOver(handoff: Handoff, chosen: Boolean, last: Place?) {
        var left = unsaved.also { unsaved = null }
        if (isLoaded(handoff.book)) {
            // The screens may have played faster for as long as a finger was held: that is not the book's speed.
            speed = usableRate(handoff.speed)
            left = left?.copy(speed = speed)
            applySettings()
            takeSleep(handoff)
        }
        when {
            chosen -> if (wants && starting == null) followChosen()
            // On the way to the sound there is nothing new to save.
            wants && starting == null -> save()
            left != null && !left.isAt(last) -> store(left)
        }
    }

    /** The start of a book that was reset names no file. */
    private fun HeardPlace.isAt(place: Place?) = place != null &&
        (place.partFileId == fileIds[partIndex] || (place.partFileId == "" && place.bookPositionMs <= 0 && partIndex == 0)) &&
        abs((place.partOffsetMs ?: 0) - offsetMs) <= SAME_SAVE_MS

    // ---- the place

    private fun isLoaded(book: HandedBook) = fileIds == book.files.parts.map { it.fileId }
    private val files: BookParts
        get() = keep.state?.handoff?.book?.takeIf(::isLoaded)?.files ?: BookParts(fileIds.map { Part(it, 0) }, read = false)
    private val bookMs get() = bookMsAt(at.partIndex, at.offsetMs, files.parts)
    private val chapterEndMs: Long
        get() = keep.state?.handoff?.book?.takeIf(::isLoaded)?.chapterAt(bookMs)?.endMs ?: Long.MAX_VALUE

    /** Goes along with the audio. Not when paused: it settles a little then, and that is no listening. */
    private fun follow() {
        if (wants && opened) engine.spot?.let { at = it }
        if (sounding) heardNow()
    }

    private fun heardNow() {
        heardAtMs = clock.nowMs()
        heardUnder = keep.state?.handoff.forgettingOf(fileIds)
    }

    /** The place that counts. */
    private fun placeNow(): Spot {
        follow()
        return before ?: at
    }

    private fun save(finished: Boolean = false, sought: Boolean = false) {
        heardPlace(finished)?.let { store(it, sought) }
    }

    /** Null as long as nothing was heard since the load. */
    private fun heardPlace(finished: Boolean = false): HeardPlace? {
        if (!heard) return null
        val spot = placeNow()
        return HeardPlace(fileIds, spot.partIndex, spot.offsetMs, speed, heardAtMs, finished, heardUnder)
    }

    private fun store(place: HeardPlace, sought: Boolean = false) {
        savedAtMs = clock.elapsedMs()
        unsaved = null
        val answer = if (sought) keep.seek(place) else keep.save(place)
        saving = scope.launch {
            when (answer.await()) {
                Saving.NotOurs -> notSaved(place)
                Saving.GoToFirst -> if (isNative && wants && starting == null) followChosen()
                // The disk is tried again with the next one. Of another book there is nothing to keep it in.
                Saving.OnDisk, Saving.InMemory, Saving.OtherBook, Saving.Forgotten, Saving.NoRoom -> Unit
            }
        }
    }

    private fun notSaved(place: HeardPlace) {
        if (fileIds != place.fileIds || !heard) return
        val stored = keep.state
        if (!isNative || !wasNative) unsaved = place
        // Native took over before this answer came. While it plays, the next save has a later place.
        else if (!wants && stored?.goTo == null && !place.isAt(stored?.place)) store(place)
    }

    /** As `spotAfter` in `controller.ts`: with a guessed length it stays in the file, as nobody knows where the next begins. */
    private fun spotAfter(deltaMs: Long): Spot {
        follow()
        val target = at.offsetMs + deltaMs
        val length = files.parts[at.partIndex].durationMs
        val known = files.read && at.offsetMs <= length
        if (!known || target in 0 until length) return Spot(at.partIndex, maxOf(0, target))
        return spotAt(bookMs + deltaMs, files.parts)
    }

    private fun rewound(ms: Long): Spot {
        val spot = spotAfter(-ms)
        val start = files.narration?.sentenceStart(files.parts[spot.partIndex].fileId, spot.offsetMs)
        val isNear = start != null && ms >= TO_SENTENCE_FROM_MS && spot.offsetMs - start in 0..MOST_TO_SENTENCE_MS
        return if (isNear) spot.copy(offsetMs = start) else spot
    }

    /** In a narrated ebook a skip lands on the start of a sentence, when one is near. */
    private fun skipSpot(deltaMs: Long): Spot {
        val to = spotAfter(deltaMs)
        val narration = files.narration ?: return to
        val after = if (deltaMs < 0) null else if (to.partIndex == at.partIndex) at.offsetMs else -1
        return to.copy(offsetMs = narration.skipTo(files.parts[to.partIndex].fileId, to.offsetMs, after))
    }

    /** The listener goes to [to]. */
    private fun moveTo(to: Spot) {
        endLook()
        follow()
        val length = engine.lengthOf(to.partIndex).takeIf { engine.loaded }
        at = if (length != null && to.offsetMs > length + PAST_END_MS) {
            // Forward past the end from its last seconds: that must not go back.
            val last = maxOf(0, length - BEFORE_END_MS)
            val here = if (at.partIndex == to.partIndex) minOf(at.offsetMs, to.offsetMs) else 0
            Spot(to.partIndex, maxOf(last, here))
        } else {
            to
        }
        opened = length != null
        playedToMs = bookMs
        before = null
        heard = true
        heardNow()
        atEnd = false
        fromRest = false
        newsAtMs = clock.elapsedMs()
        if (engine.loaded) engine.seek(at)
        touched()
        sleepTimer.aim(endOf(sleepTimer.sleep))
        setLoudness()
        save(sought = true)
        // On the way to the sound: this is where to start now, without a look or a step back.
        if (starting != null) {
            starting?.cancel()
            makeSound(rewinds = false)
        }
        tellPosition()
        changed()
    }

    private fun skipFromSession(deltaMs: Long) = move(looks = true) { skipSpot(deltaMs) }

    /**
     * For the session: there may be nothing loaded yet. With [looks] it goes from the newer place that Drive may
     * have, as Play does: from here it would count for more than another device's later one.
     */
    private fun move(looks: Boolean, to: () -> Spot) {
        if (moving?.isActive == true) {
            moves += to
            return
        }
        // As it is at the press: a Play right after it waits for this look.
        val mayLook = looks && !wants
        if (toTake() == null && !(mayLook && skipLooks())) {
            if (fileIds.isNotEmpty()) moveTo(to())
            return
        }
        moves += to
        moving = scope.launch {
            val goes = take() && (!mayLook || !skipLooks() || lookForSkip())
            while (goes && moves.isNotEmpty()) moveTo(moves.removeFirst()())
            moves.clear()
        }
    }

    /**
     * As Play, but not when this phone's place is of just now, though the pause is not: then a skip had no answer
     * from Drive, and its place counts for more than what a look could find.
     */
    private fun skipLooks(): Boolean {
        if (keep.mayWebWrite()) return false
        val nowMs = clock.nowMs()
        return wantsLook(nowMs) && looksFirst(keep.state, nowMs, keep.state?.lastHeardMs, lookedAtMs)
    }

    /** False when the screens are taking the place: native can't look then, and they do. */
    private suspend fun lookForSkip(): Boolean {
        stayAwake(true)
        try {
            lookFirst()
        } finally {
            if (!wants) stayAwake(false)
        }
        return !keep.screensMayCommand
    }

    /** Somebody else has the player or the place now, or the listener chose another one. */
    private fun callOffMoves() {
        if (moving?.isActive != true) return
        moving?.cancel()
        moves.clear()
        endLook()
    }

    /**
     * For a press with Bard closed, after which Android may end the process: the skip or the pause of just now is on
     * disk. While the screens own the place they see to that. One gap is known: in the [TAKEOVER_MS] after Bard has left
     * the screen without the page being done, a skip is only in memory, until native takes over.
     */
    suspend fun placeOnDisk() {
        moving?.join()
        // A save that came to nothing, as native took over just then, is followed by another one.
        while (true) {
            val last = saving ?: break
            last.join()
            if (saving === last) break
        }
    }

    /**
     * Sends it, if that is native's to do. It goes on whether anybody waits or not, and before Drive is asked
     * [io.github.vshti.bard.keep.RetryJob] is set.
     */
    fun sendPlace(): Deferred<Sent>? = if (isNative) keep.sendNow() else null

    // ---- the book of the hand-off

    private class Next(val handoff: Handoff, val place: Place?, val chosen: Boolean)

    /** What has to be loaded before native plays; null when that is what is loaded already, or nothing is known. */
    private fun toTake(): Next? {
        val stored = keep.state ?: return null
        val handoff = stored.handoff ?: return null
        if (stored.forgets || keep.mayWebWrite() || !handoff.book.isReady) return null
        if (fileIds.isNotEmpty() && !isLoaded(handoff.book)) {
            // The screens may be opening another book, or it plays on.
            if (keep.screensMayCommand || (started && stored.goTo == null)) return null
        } else if (fileIds.isNotEmpty() && stored.goTo == null) {
            return null
        }
        return Next(handoff, stored.goTo ?: stored.place, chosen = stored.goTo != null)
    }

    private fun spotOf(next: Next): Spot = next.place?.let { spotOf(it, next.handoff.book.files) } ?: Spot(0, 0)

    private fun spotOf(place: Place, files: BookParts): Spot {
        val found = findIn(place, files)
        val offsetMs = if (found.gone) beforeEnd(found.offsetMs, files.parts[found.partIndex].durationMs) else found.offsetMs
        return Spot(found.partIndex, offsetMs)
    }

    /** False when there is nothing to play. */
    private suspend fun take(): Boolean {
        if (keep.state?.run { goTo != null || fileIds.isEmpty() } == true && keep.state?.isPastSound == true) return false
        val next = toTake() ?: return fileIds.isNotEmpty()
        val stored = keep.state!!
        engine.unload()
        slices.put(next.handoff.book.slices)
        engine.uneven = next.handoff.book.uneven
        open(next.handoff.book.files.parts.map { it.fileId }, spotOf(next))
        speed = usableRate(stored.speed!!)
        takeSleep(next.handoff)
        applySettings()
        pausedAtMs = if (next.chosen || stored.followed) null else stored.lastHeardMs
        if (next.chosen) {
            // On disk before the sound. It is saved as heard only once there was some.
            keep.followGoTo().await()
        }
        tellPosition()
        changed()
        return true
    }

    private fun open(fileIds: List<String>, at: Spot) {
        if (fileIds != this.fileIds) {
            lookedAtMs = null
            forgetTouches()
        }
        this.fileIds = fileIds
        loadedAtMs = null
        this.at = at
        opened = false
        before = null
        heard = false
        atEnd = false
        started = false
        trouble = null
        unsaved = null
    }

    /** The listener chose a place, which was not followed yet, while there is sound. */
    private fun followChosen() {
        starting?.cancel()
        starting = scope.launch { if (take()) makeSound(rewinds = false) }
    }

    private fun applySettings() {
        keep.state?.onPhone?.let { engine.pauseOnUnplug = it.pauseOnUnplug }
        val now = settings ?: return
        if (isNative) {
            engine.rate = speed
            engine.setEffects(now.skipSilence, now.volumeBoost, now.calmLoud)
        }
    }

    // ---- play

    /** True when Play was pressed before. A call may be over without a word of it, so it tries again. */
    private fun goOn(): Boolean {
        if (wants && isSuspended) engine.play()
        return wants
    }

    private fun begin() {
        wants = true
        started = false
        trouble = null
        rest?.cancel()
        newsAtMs = clock.elapsedMs()
        startService()
        tick()
        changed()
    }

    /** Play when native does it all. */
    private fun resume() {
        if (goOn()) return
        stayAwake(true)
        dropOldTimer()
        begin()
        starting = scope.launch {
            val hasRead = keep.read().await()
            // Skips from just before this. With them it has started already where they lead, and this ends here.
            moving?.join()
            noticeOwner()
            if (isForScreens()) return@launch
            if (!take()) {
                wantNoSound()
                // The place is there, but the phone doesn't give it. Without a word it would look like a broken button.
                if (!hasRead) trouble = Trouble.PhoneFile
                changed()
                if (hasRead) listeners.toList().forEach { it.rested() }
                return@launch
            }
            lookFirst()
            makeSound(rewinds = true)
        }
    }

    /**
     * True when the screens play now. While Bard is coming or going, native can't look in Drive before a late
     * Play, and playing the old place without a look would count for more than another device's later one. So
     * it waits for [LOOK_MS] at most until it is clear who owns the place. As with a look that gets no answer,
     * it plays from here after that.
     */
    private suspend fun isForScreens(): Boolean {
        if (!keep.screensMayCommand || (fileIds.isNotEmpty() && !wantsLook(clock.nowMs()))) return false
        undecided.value = true
        try {
            withTimeoutOrNull(LOOK_MS) {
                turnOfOwner.first { !keep.screensMayCommand || keep.owner == Owner.Screens }
            }
        } finally {
            undecided.value = false
        }
        currentCoroutineContext().ensureActive()
        noticeOwner()
        if (!keep.mayWebWrite()) return false
        // They get a player at rest: what they do next is their own Play.
        starting = null
        wantNoSound()
        changed()
        if (listeners.toList().any { it.action(Action.Play) }) return true
        stayAwake(true)
        begin()
        starting = currentCoroutineContext().job
        return false
    }

    private fun wantsLook(nowMs: Long): Boolean {
        val stored = keep.state
        return looksFirst(stored, nowMs, pausedAtMs ?: loadedAtMs ?: stored?.lastHeardMs, lookedAtMs)
    }

    /**
     * After a long pause: is there newer listening in Drive? Then it plays, or skips, from there. It takes
     * [LOOK_MS] at most, and whatever goes wrong, it goes on from here.
     */
    private suspend fun lookFirst() {
        val stored = keep.state
        val book = stored?.handoff?.book
        // Looking is up to the screens then, and [isForScreens] has waited for them.
        if (keep.screensMayCommand || book == null || !isLoaded(book)) return
        val beganMs = clock.nowMs()
        if (!wantsLook(beganMs)) return
        // A place that is being saved counts too: this goes after it.
        val look = LookTurn().also { looking = it }
        val answer = keep.look(look)
        try {
            withTimeoutOrNull(LOOK_MS) { answer.join() }
        } finally {
            answer.cancel()
        }
        currentCoroutineContext().ensureActive()
        looking = null
        when (val found = look.end()) {
            is Look.Move -> goThere(found, book)
            Look.Stay -> Unit
            Look.Leave, Look.NoAnswer -> return
        }
        lookedAtMs = beganMs
    }

    /** Native has moved. That is no listening yet, so nothing is saved, and the pause is that of the other device. */
    private fun goThere(move: Look.Move, book: HandedBook) {
        engine.unload()
        open(fileIds, spotOf(move.to, book.files))
        speed = usableRate(move.record.speed)
        applySettings()
        pausedAtMs = timeOf(move.to.listenedAt).takeIf { it > 0 }
        tellPosition()
        changed()
    }

    /** Somebody pauses, goes elsewhere or takes the place: that counts, also when the look has moved just now. */
    private fun endLook() {
        val look = looking ?: return
        looking = null
        if (look.end() is Look.Move) keep.undo(look)
    }

    /** One that ran out before there is sound has nothing to end. */
    private fun dropOldTimer() {
        if (sleepTimer.sleep is Sleep.Minutes && sleepTimer.isOver(clock.nowMs(), bookMs)) sleepTimer.set(null, 0)
    }

    private fun makeSound(rewinds: Boolean) {
        starting = null
        dropOldTimer()
        val to = when {
            atEnd -> onceMore(at.partIndex)
            rewinds -> pausedAtMs?.let { clock.nowMs() - it }?.let { away -> startOfScene(away) ?: rewindMs(away).takeIf { it > 0 }?.let(::rewound) }
            else -> null
        }.let { afterOpening(it ?: at) ?: it }
        // The audio can stand where nothing finds it again: then it goes on right there.
        if (to != null && (!engine.loaded || engine.canSeek(to))) jumpForPlay(to)
        if (!wants) return // the jump failed, and that was a pause
        atEnd = false
        fromRest = true
        newsAtMs = clock.elapsedMs()
        sleepTimer.aim(endOf(sleepTimer.sleep))
        setLoudness()
        if (engine.loaded) {
            engine.play()
        } else {
            opened = false
            engine.load(fileIds, at, play = true)
        }
    }

    /** After days away: where the scene begins that was heard last. */
    private fun startOfScene(pausedMs: Long): Spot? {
        if (pausedMs < TO_SCENE_FROM_MS) return null
        return sceneStart(playedBook?.scenes ?: return null, bookMs)?.let { spotAt(it, files.parts) }
    }

    private val playedBook get() = keep.state?.handoff?.book?.takeIf(::isLoaded)

    /** As `passOpening` in `controller.ts`: null when Play from [to] is right. */
    private fun afterOpening(to: Spot): Spot? {
        val fromMs = playedBook?.fromMs ?: return null
        val toMs = bookMsAt(to.partIndex, to.offsetMs, files.parts)
        if (toMs >= fromMs || (toMs >= AT_START_MS && bookMs < fromMs)) return null
        return spotAt(fromMs, files.parts)
    }

    /**
     * True when the sound has just come to the credits. It goes on to the end of the book, which ends as if it was
     * heard. The screens do this themselves while they own the place.
     */
    private fun passesCredits(): Boolean {
        val last = playedToMs
        playedToMs = bookMs
        val toMs = playedBook?.toMs ?: return false
        if (!isNative || !sounding || last >= toMs || bookMs < toMs || bookMs - last > MOST_BETWEEN_MS) return false
        // Or the book would not count as finished.
        if (sleepTimer.sleep.let { it != null && it !is Sleep.Minutes }) slept()
        setLoudness()
        jumpForPlay(Spot(fileIds.lastIndex, maxOf(0, files.parts.last().durationMs - LAST_MOMENT_MS)))
        return true
    }

    /** Play at the end: from the start of the file, as an audio element does. An ebook goes on after it, so there only the last words are said again. */
    private fun onceMore(partIndex: Int) = Spot(partIndex, files.run { narration?.lastWordsIn(parts[partIndex].fileId) } ?: 0)

    private fun jumpForPlay(to: Spot) {
        before = before ?: at
        at = to
        opened = engine.loaded && engine.lengthOf(to.partIndex) != null
        if (engine.loaded) engine.seek(to)
    }

    /** No sound is wanted any more. */
    private fun wantNoSound() {
        if (moving?.isActive != true) endLook() // else it is that of a skip, which a pause leaves alone
        stayAwake(false)
        starting?.cancel()
        starting = null
        ticker?.cancel()
        wants = false
        interruptions.suspended(false)
        rest?.cancel()
        rest = scope.launch {
            delay(REST_MS)
            leaveOff()
            listeners.toList().forEach { it.rested() }
        }
    }

    /** A pause for good, whoever or whatever asked for it. */
    private fun halt(why: Trouble? = null) {
        if (!wants) return
        follow()
        wantNoSound()
        trouble = why
        before?.let {
            // There was no sound yet, so it stays where it was.
            at = it
            before = null
            val length = engine.lengthOf(it.partIndex).takeIf { engine.loaded }
            opened = length != null
            // Past the end of the audio it can't wait there: Play opens the file anew, and finds that out again.
            if (length != null && it.offsetMs > length) letGo() else if (engine.loaded) engine.seek(it)
        }
        if (heard) tellPosition() // before anybody hears of the pause, and saves
        engine.pause()
        if (why != null) letGo()
        // Before there was any sound this is no pause: there is nothing to go back over, and the next Play looks in
        // Drive as this one did.
        if (pausedAtMs == null && started) pausedAtMs = clock.nowMs()
        setLoudness()
        save()
        if (isNative) keep.sendNow()
        changed()
    }

    private fun letGo() {
        engine.unload()
        opened = false
        sounding = false
    }

    /** Before the service goes: the place is saved, one attempt to send it, and nothing is held any more. */
    suspend fun leaveOff() {
        halt()
        save()
        if (isNative) withTimeoutOrNull(LAST_SEND_MS) { keep.sendNow().await() }
        if (wants) return // Play meanwhile
        letGo()
        changed()
    }

    // ---- while it plays

    private fun tick() {
        ticker?.cancel()
        savedAtMs = clock.elapsedMs()
        ticker = scope.launch {
            while (true) {
                delay(untilNext())
                onTick()
            }
        }
    }

    /** Sooner when the sleep timer ends sooner: nothing of the next chapter should be heard. */
    private fun untilNext(): Long {
        val left = sleepTimer.leftMs(clock.nowMs(), bookMs) ?: return POSITION_EVERY_MS
        val wait = if (sleepTimer.sleep !is Sleep.Minutes) (left / speed).toLong() + 1 else left
        return wait.coerceIn(20, POSITION_EVERY_MS)
    }

    private fun onTick() {
        noticeOwner()
        follow()
        if (sounding) tellPosition()
        if (interruptions.becomesPause(audioMode(), keep.state?.onPhone?.resumeAfterCall ?: true)) return halt()
        if (passesCredits() || sleepEnds()) return
        startAtNight()
        if (sounding && clock.elapsedMs() - savedAtMs >= SAVE_EVERY_MS) {
            save()
            if (isNative) keep.onPlayingTick()
        }
        if (isCutOff()) return halt(Trouble.NoConnection)
        if (chapterEndMs != toldChapterEndMs) changed()
    }

    private fun isCutOff(): Boolean {
        val now = clock.elapsedMs()
        if (sounding || isSuspended || !engine.loaded || engine.received != newsBytes) {
            newsBytes = engine.received
            newsAtMs = now
        }
        return now - newsAtMs >= SILENT_MS
    }

    // ---- the sleep timer

    /** As long as it takes to hear it; null when a length is only a guess. */
    private fun leftInChapterMs(): Long? {
        follow()
        val left = endOf(sleepTimer.sleep).takeIf { files.read && it != Long.MAX_VALUE }?.minus(bookMs) ?: return null
        return (maxOf(0, left) / speed).toLong()
    }

    /** Where in the book a timer of chapters ends when it plays from here. */
    private fun endOf(sleep: Sleep?): Long {
        val end = chapterEndMs
        val later = (sleep as? Sleep.EndOfLater)?.let { keep.state?.handoff?.book?.takeIf(::isLoaded)?.chapters?.getOrNull(it.chapter) }
        return if (later != null && later.endMs > end) later.endMs else end
    }

    private fun chooseSleep(sleep: Sleep?) {
        if (sleep == null) keep.state?.onPhone?.bedtime?.let { night ->
            if (night.due(clock.nowMs(), ZoneId.systemDefault()) != null) noNightUntilMs = night.endOfNight(clock.nowMs(), ZoneId.systemDefault())
        }
        startSleep(sleep)
    }

    private fun startAtNight() {
        if (!isNative || !wants || !sounding || sleepTimer.sleep != null || clock.nowMs() < noNightUntilMs) return
        keep.state?.onPhone?.bedtime?.due(clock.nowMs(), ZoneId.systemDefault())?.let(::startSleep)
    }

    /** As in `controller.ts`: in its last minute a timer of minutes becomes one that ends with the scene, if that is over soon. */
    private fun endWithScene() {
        val timer = sleepTimer.sleep as? Sleep.Minutes ?: return
        if (!sounding) return
        val leftMs = timer.endsAtMs - clock.nowMs()
        val isNew = sceneEndMs == null
        if (isNew && leftMs <= SCENE_LOOK_MS && timer !== lastWords && keep.state?.handoff?.settings?.waitForScene == true) {
            sceneEndMs = sceneEnd(playedBook?.scenes.orEmpty(), bookMs, (maxOf(0, leftMs) * speed).toLong())
        }
        val ahead = (sceneEndMs ?: return) - bookMs
        if (ahead < -MOST_BETWEEN_MS || ahead > MOST_TO_SCENE_MS + SCENE_LOOK_MS * speed) {
            sceneEndMs = null // the listener went past it, or far back
            return
        }
        sleepTimer.set(Sleep.Minutes(clock.nowMs() + (maxOf(0, ahead) / speed).toLong()), 0)
        if (isNew) changed()
    }

    /** In a narrated ebook a timer of minutes ends a little later, with the sentence that is spoken then. */
    private fun endWithSentence() {
        if (sceneEndMs != null) return
        val timer = sleepTimer.sleep as? Sleep.Minutes ?: return
        val leftMs = timer.endsAtMs - clock.nowMs()
        if (!sounding || timer === lastWords || leftMs > SLEEP_FADE_MS) return
        val narration = files.narration ?: return
        val file = fileIds.getOrNull(at.partIndex) ?: return
        val offsetMs = at.offsetMs + (leftMs * speed).toLong()
        val more = untilSentenceEnd(offsetMs, narration.sentenceStart(file, offsetMs), narration.nextSentence(file, offsetMs))
        lastWords = Sleep.Minutes(timer.endsAtMs + (more / speed).toLong()).also { sleepTimer.set(it, 0) }
    }

    private fun startSleep(sleep: Sleep?) {
        sceneEndMs = null
        sleepTimer.set(sleep, endOf(sleep))
        forgetTouches()
        touched()
        setLoudness()
        changed()
    }

    /**
     * Once per hand-off. After a restart of the process nobody knows whether "the end of the chapter" was
     * reached before, so that one isn't taken then.
     */
    private fun takeSleep(handoff: Handoff) {
        if (sleepFrom === handoff) return
        sleepFrom = handoff
        sceneEndMs = null
        // The screens may have been in the middle of the fade: their volume is not the listener's then.
        val sleep = when (val s = handoff.sleep) {
            is Sleep.Minutes -> s.takeIf { it.endsAtMs > clock.nowMs() - if (handedHere) STALE_SLEEP_MS else 0 }
            else -> s.takeIf { handedHere }
        }
        if (sleep != sleepTimer.sleep) forgetTouches()
        sleepTimer.set(sleep, endOf(sleep))
        handoff.awake?.takeIf { sleep != null }?.let {
            timerSetAt = it.set
            touchedAt = it.touched
        }
        touched()
        val fade = loudness()
        if (fade < 1f) userVolume = if (fade > 0.05f) minOf(1f, userVolume / fade) else 1f
    }

    private fun loudness() =
        sleepTimer.loudness(clock.nowMs(), bookMs, at.offsetMs - files.parts.getOrElse(at.partIndex) { Part("", 0) }.durationMs)

    private fun setLoudness() {
        val next = userVolume * if (wants && isNative) loudness() else 1f
        if (next == volume) return
        volume = next
        engine.volume = next
    }

    /** True when it has ended, and with it the sound. The screens' own timer does this while they own the place. */
    private fun sleepEnds(): Boolean {
        // On the way to the sound there is nothing to end yet: [makeSound] drops one that runs out meanwhile.
        if (!isNative || (starting != null && !sounding)) return false
        endWithScene()
        endWithSentence()
        setLoudness()
        if (!sleepTimer.isOver(clock.nowMs(), bookMs)) return false
        slept()
        halt()
        return true
    }

    /** Plan 6.2: somebody is there and awake. */
    fun touched() {
        if (sleepTimer.sleep == null) return
        val here = fileSpot() ?: return
        timerSetAt = timerSetAt ?: here
        touchedAt = here
    }

    private val awake: Awake?
        get() {
            return Awake(timerSetAt ?: return null, touchedAt ?: return null)
        }

    private fun forgetTouches() {
        timerSetAt = null
        touchedAt = null
    }

    private fun fileSpot(): FileSpot? = placeNow().let { spot -> fileIds.getOrNull(spot.partIndex)?.let { FileSpot(it, spot.offsetMs) } }

    /** The timer has run out. Before the pause: only what stops a sound is worth telling. */
    private fun slept() {
        val book = keep.state?.handoff?.book?.takeIf(::isLoaded)
        val setAt = timerSetAt
        val lastTouch = touchedAt
        val stopped = fileSpot()
        if (wants && book != null && setAt != null && lastTouch != null && stopped != null) {
            naps.write(Nap(book.id, setAt, lastTouch, stopped))
        }
        sleepTimer.set(null, 0)
        forgetTouches()
    }

    /** What the last timer left, once. */
    fun takeNap(): Nap? = naps.read()?.also { naps.write(null) }

    // ---- what the engine says

    override fun opened(partIndex: Int, lengthMs: Long?, canSeek: Boolean) {
        if (opened || partIndex != at.partIndex) return
        if (!canSeek && at.offsetMs > 0) {
            // It would start at 0, and that would be saved as the place.
            if (wants) halt(Trouble.CantPlay) else failed(Trouble.CantPlay)
            return
        }
        opened = true
        if (lengthMs != null) {
            val last = partIndex == fileIds.lastIndex
            if (at.offsetMs > lengthMs + PAST_END_MS) {
                jumpForPlay(Spot(partIndex, maxOf(0, lengthMs - BEFORE_END_MS)))
            } else if (last && fromRest && at.offsetMs >= lengthMs - AT_END_MS) {
                jumpForPlay(onceMore(partIndex))
            }
        }
        changed()
    }

    override fun sound(on: Boolean) {
        follow()
        sounding = on && wants
        if (sounding) {
            stayAwake(false)
            before = null
            heard = true
            heardNow()
            started = true
            fromRest = false
            pausedAtMs = null
            loadedAtMs = null
            playedToMs = bookMs
        }
        changed()
    }

    override fun suspended(on: Boolean) {
        if (!wants || !interruptions.suspended(on)) return
        if (on) {
            save() // on disk only: it goes on in a moment
            cutAtMs = clock.nowMs()
        } else if (started) {
            // Not from in here: ExoPlayer still has to say that it plays, and that would be taken for sound from the new place.
            val goneMs = clock.nowMs() - cutAtMs
            scope.launch { stepBack(goneMs) }
        }
        newsAtMs = clock.elapsedMs()
        changed()
    }

    /** The words that a call or spoken directions cut off are said again. */
    private fun stepBack(goneMs: Long) {
        if (!wants || interruptions.suspended || !engine.loaded) return
        if (before != null) return // it did already, and there was no sound since
        val to = spotAfter(-maxOf(AFTER_CUT_MS, rewindMs(goneMs)))
        if (engine.canSeek(to)) jumpForPlay(to)
    }

    override fun halted() = halt()

    override fun passedInto(partIndex: Int) {
        listeners.toList().forEach { it.partEnded(partIndex - 1) }
        at = Spot(partIndex, 0)
        opened = true
        follow()
        if (!passesCredits() && !sleepEnds()) save()
        changed()
    }

    override fun ended() {
        if (!wants) {
            // A seek to the end during a pause.
            atEnd = true
            return changed()
        }
        follow()
        listeners.toList().forEach { it.partEnded(at.partIndex) }
        if (sleepTimer.sleep.let { it != null && it !is Sleep.Minutes } && isNative) slept()
        wantNoSound()
        engine.pause()
        atEnd = true
        heard = true
        before = null
        pausedAtMs = clock.nowMs()
        setLoudness()
        // Much of an ebook can come after its narration.
        save(finished = files.whole)
        if (isNative) keep.sendNow()
        changed()
    }

    override fun failed(trouble: Trouble) {
        if (wants) return halt(trouble)
        this.trouble = trouble
        letGo()
        changed()
    }

    /** With the time it was listened to. A place that was only gone to has the time it is known from, or none. */
    private fun tellPosition() {
        val atMs = if (heard) heardAtMs else pausedAtMs ?: 0
        listeners.toList().forEach { it.position(at, atMs) }
    }

    private fun changed() {
        toldChapterEndMs = chapterEndMs
        val now = state to trouble
        if (now != told) {
            told = now
            listeners.toList().forEach { it.state(now.first, now.second) }
        }
        if (silence != toldSilence) {
            toldSilence = silence
            listeners.toList().forEach { it.silence() }
        }
        listeners.toList().forEach { it.changed() }
    }
}
