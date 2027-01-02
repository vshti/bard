package io.github.vshti.bard.bridge

import io.github.vshti.bard.keep.Clock
import io.github.vshti.bard.keep.Stored
import io.github.vshti.bard.keep.toJson
import io.github.vshti.bard.play.Action
import io.github.vshti.bard.play.PlayState
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.PlaybackListener
import io.github.vshti.bard.play.Silence
import io.github.vshti.bard.play.Spot
import io.github.vshti.bard.play.Trouble
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/** How long the page may take to act on Back. A page that hangs must not hold the listener in Bard. */
private const val BACK_MS = 1_000L

/** The book that a tap on the widget shows; null when there is none, or none to show any more. */
fun bookToOpen(stored: Stored?, signedOut: Boolean): String? = if (signedOut) null else stored?.handoff?.book?.id

/**
 * Tells [Playback] when Bard is on screen and when its page ends, and tells the page what happens in the
 * player. There is one for the process, and a [Screen] for each activity: only the one whose page asked to
 * listen last counts. Everything here is called on the player's thread, and the page hears of it in the same
 * order; the events are in `bridge.ts`.
 */
class Stage(private val playback: Playback, private val clock: Clock, private val scope: CoroutineScope) : PlaybackListener {
    @Volatile
    private var front: Screen? = null

    /** Counts on over the pages: an old one can't take the Back of a new one. */
    private var lastBack = 0L

    init {
        playback.add(this)
    }

    inner class Screen {
        private var shown = false
        internal var tell: ((JSONObject) -> Unit)? = null

        /** The page has the place, and its controller the player: it can do what a headset asks for. */
        internal var acts = false

        /** Where the player got to off screen, for a page whose controller has let go. The next event takes it along. */
        internal var late: JSONObject? = null

        /**
         * Off screen the place is native's, and telling it would only wake the page four times a second. Also when
         * the page never said that it let go: Android had stopped it, or it had not even taken hold.
         */
        internal val rests: Boolean get() = !shown && !(acts && playback.mayWebWrite())

        /** What a tap on the widget or a notification asks for, for a page that isn't there yet. */
        private var tapped: JSONObject? = null

        /** Each Back that the page has not acted on yet, with its limit. */
        private val backs = mutableMapOf<Long, Job>()

        /** What this page was told of it. */
        private var toldSilence: Silence? = null

        /** This page was given the place: what an earlier one had is not this one's. */
        @Volatile
        internal var wasGiven = false

        /** Android can say that a page starts before or after that page is heard of. */
        private var started = false
        private var startIsLate = false

        /** This is the one with Bard's page. It may be asked on any thread. */
        val isFront: Boolean get() = front === this

        fun start() {
            shown = true
            if (!isFront) return
            playback.shown()
            tellShown()
            tellSilence()
        }

        /** Android no longer shows it, since [elapsedMs] by `SystemClock.elapsedRealtime()`. */
        fun stop(elapsedMs: Long) {
            shown = false
            dropBacks()
            if (!isFront) return
            playback.left(elapsedMs)
            tellShown()
        }

        /** Bard's page is there, and [tell] gets every event from now on. A page that was there before is gone. */
        fun listen(tell: (JSONObject) -> Unit) {
            front?.end()
            if (started) started = false else startIsLate = true
            this.tell = tell
            late = null
            front = this
            if (shown) playback.shown() else tellShown()
            toldSilence = null
            tellSilence()
            playback.problem?.let { tell(JSONObject().put("type", "trouble").put("trouble", it.name)) }
            tapped?.let(::open)
        }

        /** The widget was tapped: the page is to show that book in the player, also when it is only on its way. */
        fun openPlayer(bookId: String) = open(JSONObject().put("type", "openPlayer").put("bookId", bookId))

        /** One of the last books on Bard's icon was tapped: the page is to go on with it. */
        fun openBook(bookId: String) = open(JSONObject().put("type", "openBook").put("bookId", bookId))

        /** Another app has shared files with Bard. A page that isn't there yet asks for them itself. */
        fun shared() {
            if (isFront) tell(JSONObject().put("type", "shared"))
        }

        /** A watch has set a bookmark. A page that is away asks for it when it is back. */
        fun marks() {
            if (isFront && shown) tell(JSONObject().put("type", "marks"))
        }

        /** The notification of a download was tapped. */
        fun openDownloads() = open(JSONObject().put("type", "openDownloads"))

        /** Bard's website handed over a Google key. */
        fun openSetup(code: String) = open(JSONObject().put("type", "openSetup").put("code", code))

        private fun open(event: JSONObject) {
            tapped = event.takeUnless { isFront }
            if (isFront) tell(event)
        }

        /** Off screen that would only wake the page: it asks how they all stand when it is back. */
        fun download(event: JSONObject) {
            if (isFront && shown) tell(event.put("type", "download"))
        }

        /** How much of the new version of Bard is here. */
        fun update(part: Double) {
            if (isFront && shown) tell(JSONObject().put("type", "update").put("part", part))
        }

        /** A page button of an e-reader. */
        fun pageKey(by: Int, hold: String?) {
            if (isFront && shown) tell(JSONObject().put("type", "pageKey").put("by", by).putOpt("hold", hold))
        }

        /** What the phone says that this device reads along with. Null: it is gone. */
        fun phone(said: JSONObject?) {
            if (isFront && shown) tell(JSONObject().put("type", "phone").put("said", said ?: JSONObject.NULL))
        }

        /** How the player stands, for a linked device that the page talks to: also off the screen. */
        fun voice(said: JSONObject) {
            if (isFront) tell(JSONObject().put("type", "voice").put("said", said))
        }

        /** Android loads a page. */
        fun pageStarted() {
            if (startIsLate) {
                startIsLate = false
                return
            }
            started = true
            end()
        }

        /** The page is gone: closed with its activity, or its process ended. */
        fun end() {
            if (!isFront) return
            front = null
            tell = null
            acts = false
            wasGiven = false
            dropBacks()
            playback.pageGone()
        }

        /** The controller lets go of the player: until it has the place again, native does what a headset asks for. */
        fun letGo() {
            acts = false
        }

        /** Not while it sleeps: it hears of it when it is back. */
        internal fun tellSilence() {
            val why = playback.silence
            if (rests || why == toldSilence) return
            toldSilence = why
            tell(JSONObject().put("type", "silence").put("why", why?.name?.lowercase() ?: JSONObject.NULL))
        }

        /** Android's Back is for the page to act on. If there is none, or it takes too long, Bard goes to the background. */
        fun back(toBackground: () -> Unit) {
            if (!isFront) return toBackground()
            val id = ++lastBack
            backs[id] = scope.launch {
                delay(BACK_MS)
                backs.remove(id)
                dropBacks() // one that was pressed since, at a page that hangs, meant the same
                toBackground()
            }
            tell(JSONObject().put("type", "back").put("id", id))
        }

        /** The page is about to act on that Back. False when it is too late: it did its work without the page. */
        fun actOnBack(id: Long): Boolean {
            val limit = backs.remove(id) ?: return false
            limit.cancel()
            return true
        }

        private fun dropBacks() {
            backs.values.forEach(Job::cancel)
            backs.clear()
        }

        private fun tellShown() = tell(JSONObject().put("type", "screen").put("shown", shown).put("atMs", clock.nowMs()))
    }

    private fun tell(event: JSONObject) {
        val page = front ?: return
        page.late?.let { page.tell?.invoke(it) }
        page.late = null
        page.tell?.invoke(event)
    }

    override fun position(spot: Spot, atMs: Long) {
        val event = JSONObject().put("type", "position").putSpot(spot).put("atMs", atMs)
        val page = front ?: return
        page.late = event.takeIf { page.rests }
        if (page.late == null) tell(event)
    }

    override fun state(state: PlayState, trouble: Trouble?) =
        tell(
            JSONObject().put("type", "state").put("state", state.name.lowercase()).put("wants", playback.wantsSound)
                .put("trouble", trouble?.name ?: JSONObject.NULL),
        )

    override fun silence() {
        front?.tellSilence()
    }

    override fun partEnded(partIndex: Int) = tell(JSONObject().put("type", "partEnded").put("partIndex", partIndex))

    override fun given() = tell(JSONObject().put("type", "given"))

    override fun accepted() {
        front?.run {
            acts = true
            wasGiven = true
        }
    }

    override fun action(action: Action): Boolean {
        if (front?.acts != true) return false
        if (action is Action.Start) {
            tell(JSONObject().put("type", "startBook").put("bookId", action.bookId))
            return true
        }
        val event = JSONObject().put("type", "action").put("atMs", clock.nowMs())
        when (action) {
            Action.Play -> event.put("action", "play")
            Action.Pause -> event.put("action", "pause")
            Action.Back -> event.put("action", "back")
            Action.Forward -> event.put("action", "forward")
            is Action.Seek -> event.put("action", "seek").putSpot(action.to)
            is Action.SetSleep -> event.put("action", "sleep").put("sleep", action.sleep.toJson())
            Action.ExtendSleep -> event.put("action", "extendSleep")
            is Action.Start -> Unit
        }
        tell(event)
        return true
    }

    private fun JSONObject.putSpot(spot: Spot) = put("partIndex", spot.partIndex).put("offsetMs", spot.offsetMs)
}
