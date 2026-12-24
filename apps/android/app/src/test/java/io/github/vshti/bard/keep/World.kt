package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.NoAnswer
import io.github.vshti.bard.place.Place
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.place.timeOf
import java.io.IOException
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue

/**
 * Every place of the story has a number of its own, counting up in the order things really happened,
 * whatever the clocks say. It is the minute in its file, so no two are the same place.
 */
val Place.number: Long get() = partOffsetMs!! / MIN
fun placeRecord(number: Long, listenedAt: String, device: String = "phone") =
    record("f1", number * MIN, listenedAt, device)

/** The requests of a look, not of a send. */
private object OfLook : AbstractCoroutineContextElement(Key), CoroutineContext.Element {
    object Key : CoroutineContext.Key<OfLook>
}

/** How the listener ends a look: not at all, by a pause or a skip after so long, or just when it has moved. */
sealed interface Ends {
    data object Never : Ends
    data class After(val ms: Long) : Ends
    data object OnceMoved : Ends
}

/** The process ends at the [left]th step from now: a step of the disk, or a request before or after it arrives. */
class Fate {
    var left = -1
    var steps = 0
    fun step() {
        steps++
        if (left > 0 && --left == 0) throw Killed()
    }
}

/**
 * What the web app's engine does with the place, as far as it matters here; its storage outlives the process.
 * Where the engine would ask the user about another device's place, they take what was heard last.
 */
class Screens(private val drive: MemoryDrive, private val datesCanMislead: () -> Boolean) {
    var record: ProgressRecord? = null
    var base: String? = null
    var unsent = false
    var latestMs = 0L
    var chosen: Long? = null
    var n = 0L
    var forgottenAt: Long? = null
        private set
    private var takenKept: KeptPlace? = null
    private var takenVersion: String? = null

    /** Versions in Drive whose place this phone has seen. */
    val seen = mutableSetOf<String?>(null)

    /** Those that the screens wrote. */
    val wrote = mutableSetOf<String>()
    val sent = mutableSetOf<Long>()

    /** Those that native moved to by itself, also places of this phone that it no longer knew of. */
    val movedTo = mutableSetOf<String>()

    /** What native wrote and may no longer know of, as the disk was full when its process ended. */
    val forgotten = mutableSetOf<String>()

    /**
     * Whether the times contradict what really happened. It takes three things: the disk was full, the process
     * ended, and either the date was set back or the clock of another device is ahead, as this phone's times are
     * later than those it has read (R17). Then nothing on the phone knows better, and Bard goes by the times.
     */
    fun datesMislead(inDrive: ProgressRecord?, mine: ProgressRecord?): Boolean {
        val misled = inDrive != null && mine != null && inDrive.deviceId == "phone" && drive.entry!!.version in forgotten &&
            (inDrive.number > mine.number) != (timeOf(inDrive.listenedAt!!) > timeOf(mine.listenedAt!!))
        if (misled) assertTrue("the times are wrong, but no clock was", datesCanMislead())
        return misled
    }
    private var acceptedNumber = 0L

    /** What native heard since it last gave the place away. */
    val heardNatively = mutableSetOf<Long>()

    private fun later(nowMs: Long) = maxOf(nowMs, latestMs + 1).also { latestMs = it }.let(::isoOf)

    fun hear(number: Long, nowMs: Long) {
        record = placeRecord(number, later(nowMs))
        unsent = true
        chosen = null
    }

    fun choose(number: Long, nowMs: Long) {
        hear(number, nowMs)
        chosen = number
        n++
    }

    /** As `SyncEngine.forget`: each one is told from the last, also when the date is set back. */
    fun forget(nowMs: Long) {
        val at = maxOf(nowMs, record?.let { timeOf(it.listenedAt!!) } ?: 0)
        drive.entries.clear()
        record = null
        base = null
        unsent = false
        chosen = null
        forgottenAt = if (forgottenAt == at) at + 1 else at
    }

    /** Opens the book and sends what waits; what was written there meanwhile is weighed first. */
    fun flush() {
        val inDrive = drive.record
        if (drive.entry?.version != base && inDrive != null) {
            seen += drive.entry!!.version
            latestMs = maxOf(latestMs, timeOf(inDrive.listenedAt!!))
            base = drive.entry!!.version
            if (staysThere(inDrive, record)) {
                record = inDrive
                unsent = false
                chosen = null
            } else {
                unsent = true
            }
        }
        if (unsent) {
            // Native can't know this either: a number says when it really was.
            val older = (inDrive?.number ?: 0) > record!!.number && !datesMislead(inDrive, record)
            assertFalse("the engine wrote an older place over a newer one", older)
            base = drive.put(record!!).also(seen::add).also(wrote::add)
            sent += record!!.number
        }
        unsent = false
    }

    /** Of this same device the one that was listened to later stays, by its time (R21). */
    private fun staysThere(inDrive: ProgressRecord, mine: ProgressRecord?): Boolean = when {
        mine == null -> true
        inDrive.deviceId == mine.deviceId && inDrive.deviceId == "phone" ->
            timeOf(inDrive.listenedAt!!) > timeOf(mine.listenedAt!!)
        else -> inDrive.number >= mine.number
    }

    fun handoff(): Handoff = handoff(record, base) {
        put("unsent", unsent)
        put("latestAt", if (latestMs > 0) isoOf(latestMs) else JSONObject.NULL)
        chosen?.let { put("goTo", goTo(n, "f1", it * MIN)) }
        if (record == null) put("forgottenAt", forgottenAt ?: JSONObject.NULL)
    }

    /**
     * As `SyncEngine.takeBack`: what was heard natively and is new here wins (R19). True when a move to
     * another device's place lost to a later place here that native was never told of.
     */
    fun store(place: NativeReturn): Boolean {
        var stays = false
        val (_, known, kept) = place
        if (known != null && kept != null) assertEquals("what it goes on from", known.version, kept.base)
        for (time in listOfNotNull(known?.record?.listenedAt, kept?.listenedAt)) latestMs = maxOf(latestMs, timeOf(time))
        if (known != null && known.version != takenVersion) {
            seen += known.version
            if (known.record.deviceId == "phone" && known.version !in movedTo) {
                assertEquals("heard natively", known.record.number in heardNatively, known.heard)
            }
            if (known.heard) assertTrue("given again after it was accepted", known.record.number > acceptedNumber)
            if (known.heard || record == null || timeOf(known.record.listenedAt!!) >= timeOf(record!!.listenedAt!!)) {
                record = known.record
                base = known.version
                unsent = false
                chosen = null
            } else {
                stays = kept == null && (known.record.deviceId != "phone" || known.version in movedTo)
            }
            takenVersion = known.version
        }
        if (kept != null && kept != takenKept) {
            assertTrue("given again after it was accepted", kept.number > acceptedNumber)
            // As `takeKept`: it was heard after the place here, and native may not have known that one's time.
            val after = record?.takeIf { it.deviceId == "phone" }?.let { timeOf(it.listenedAt!!) + 1 } ?: 0
            record = placeRecord(kept.number, isoOf(maxOf(timeOf(kept.listenedAt), after)))
            latestMs = maxOf(latestMs, after)
            base = kept.base
            unsent = true
            chosen = null
            takenKept = kept
        }
        return stays
    }

    fun accepted(place: NativeReturn) {
        val heard = place.kept?.number ?: place.known?.takeIf { it.heard }?.record?.number
        acceptedNumber = maxOf(acceptedNumber, heard ?: 0)
        heardNatively.clear()
    }
}

/** The phone, its screens, Drive and another device, and which place must not get lost. */
class World(private val disk: Phones, val drive: MemoryDrive, val clock: TestClock, private val fate: Fate) {
    /** How far the clock of the other device is ahead. */
    var aheadMs = 0L
    val screens = Screens(drive) { aheadMs > 0 || clock.wasSetBack }

    /** Android keeps it when the process ends. */
    private val retry = FakeRetry()
    var phone = Phone(disk, clock, drive, retry)
        private set

    /** The versions that native wrote, and those from before the place last went over, either way. */
    private val wrote = mutableSetOf<String>()
    private val settled = mutableSetOf<String>()

    /** Requests that were not a look's. */
    private var sends = 0

    /** The latest time in what native has read. */
    private var readMs = 0L

    /** The last number that was given out. */
    private var number = 0L

    /** Where the listener of this phone was last, and that as far as it is on disk. */
    var last = 0L
    private var durable = 0L

    /** Where native stood when it was last all on disk. */
    private var onDisk: Long? = null

    /** What an operation that may be cut short is about to make of it. */
    private var next: Long? = null

    /** Where Undo must lead, once native moved by itself. */
    private var undo: Long? = null
    private var durableUndo: Long? = null
    private var latestMs = 0L
    private var heardNatively = 0L
    private var durableHeard = 0L
    private var durableLatestMs = 0L
    private val ids = mutableSetOf<Long>()

    /**
     * Where each stretch of listening on this phone ended that Drive may lack, since the place last went over:
     * [Stored] or Drive must have every one of them. Listening that goes on from a place takes its place here.
     */
    private var unsent = emptySet<Long>()
    private var durableUnsent = emptySet<Long>()

    /** As [next], for these two. */
    private var nextUnsent: Set<Long>? = null
    private var nextUndo: Long? = null

    /** What the screens stored last. */
    private var taken = emptySet<Long>()

    private var sendsNow = 0

    /** How many looks left it to the engine. */
    private var leaves = 0
    private var writeOnItsWay = false

    /**
     * What another device wrote while this phone was sending, and no look has found. Drive takes no condition for
     * a write, so that can go over it in the moment after it has read.
     */
    private val raced = mutableSetOf<String>()

    /** What went over one of those, and over which. Native finds a version it doesn't know if a look had just moved it there. */
    private val wroteOverRaced = mutableMapOf<String, String>()

    /** The choice that native has on disk and nothing came after: Play must start there, whenever the process ends. */
    private var choice: Long? = null

    /** The screens have the place. */
    var here = false
        private set

    /** Those to a write: it is in Drive, and native is not told. */
    var loseAnswers = false

    init {
        disk.onWritten = ::noteDurable
        drive.onItsWay = {
            val ofLook = currentCoroutineContext()[OfLook.Key] != null
            assertFalse("a look only reads", ofLook && it.isWrite)
            if (!ofLook) sends++
            if (!ofLook) assertTrue("nothing would send it if the process ended now", retry.isSet)
            if (it.isWrite) assertTrue("written while the screens may write", phone.ownership.maySend())
            if (it.isWrite) writeOnItsWay = true
        }
        drive.before = { fate.step() }
        drive.after = {
            val inDrive = drive.record
            if ("alt=media" in it.url && inDrive != null) { // null: forgotten, and native still asks for the file it knew
                if (currentCoroutineContext()[OfLook.Key] == null) {
                    readMs = timeOf(inDrive.listenedAt!!)
                } else {
                    // The process may end once it is there.
                    next = inDrive.number.takeIf { n -> n != phone.store.state.place?.number }
                }
            }
            if (it.isWrite) {
                wrote += drive.entry!!.version
                writeOnItsWay = false
                val write = drive.writes.last()
                if (write.over != null && write.over in raced) {
                    wroteOverRaced[drive.entry!!.version] = write.over
                } else {
                    assertTrue("written over a place nobody here has seen", write.over in screens.seen)
                    val before = write.overText?.let(::numberIn) ?: 0
                    assertTrue("an older place was written over a newer one", before <= drive.record!!.number)
                }
                screens.seen += drive.entry!!.version
            }
            fate.step()
            if (loseAnswers && it.isWrite) throw NoAnswer()
        }
    }

    /** Runs [work]; true when the process ended in it. A new one is there then. */
    suspend fun survives(work: suspend World.() -> Unit): Boolean {
        val killed = try {
            work()
            false
        } catch (_: Killed) {
            true
        }
        fate.left = -1
        if (killed) restart() else settle()
        next = null
        nextUnsent = null
        return killed
    }

    private fun settle() {
        if (phone.store.flush()) { // the operation has said what it came to
            noteDurable()
            onDisk = phone.store.state.place?.number
        }
        assertReachable()
    }

    private fun numberIn(record: String) = JSONObject(record).getLong("partOffsetMs") / MIN

    /** Every place that was heard and is not in Drive can still get there, or back to the listener. */
    private fun assertReachable() {
        val state = phone.store.state
        assertIn(setOfNotNull(state.kept?.number, state.moved?.from?.number, handedOver(state)))
    }

    private fun handedOver(state: Stored) = state.handoff?.record?.record?.takeIf { state.known == null }?.number

    private fun assertIn(there: Set<Long>) {
        val lost = unsent - there - screens.sent - drive.writes.map { numberIn(it.text) }.toSet()
        assertTrue("heard, and nowhere any more: $lost", lost.isEmpty())
    }

    private fun noteDurable() {
        durable = last
        durableUndo = undo
        durableUnsent = unsent
        durableLatestMs = latestMs
        durableHeard = heardNatively
    }

    fun restart() {
        fate.left = -1
        if (disk.failed) screens.forgotten += wrote
        val before = phone.store.state
        phone = Phone(disk, clock, drive, retry)
        here = false
        stale = null
        writeOnItsWay = false
        sendsNow = 0
        val there = phone.store.state
        if (there.known?.heard == false && there.moved != null) {
            screens.seen += there.known.version
            screens.movedTo += there.known.version
        }
        if (there.handoff != before.handoff) settled += wrote // it went over, and the process ended right after
        val arrived = next != null && there.place?.number == next && next != onDisk
        if (arrived && there.known?.version in screens.movedTo) choice = null // a look had just left it for newer listening
        choice?.let { assertEquals("the choice", it, (there.goTo ?: there.place)?.number) }
        last = if (arrived) next!! else durable
        undo = if (there.moved == null) null else if (arrived) nextUndo else durableUndo
        unsent = if (arrived) nextUnsent ?: durableUnsent else durableUnsent
        if (there.acceptedId != before.acceptedId) accepted() // and the process ended right after
        next = null
        nextUnsent = null
        latestMs = durableLatestMs
        heardNatively = durableHeard
        settle()
    }

    // ---- what happens

    /** [elsewhere]: in a file that was added since the hand-off. */
    fun otherDevice(elsewhere: Boolean = false) {
        val place = placeRecord(++number, isoOf(clock.nowMs() + aheadMs), "ipad")
        val version = drive.put(if (elsewhere) place.copy(partFileId = "f9") else place)
        if (sendsNow > 0) raced += version
    }

    /** Sound while the screens own the place; they have loaded the player, also at a place they chose. */
    fun hearHere() {
        choice = null
        phone.store.settleGoTo()
        screens.hear(++number, clock.nowMs())
        last = number
        durable = number
    }

    /** The screens send; what another device, or this one, heard later counts then. */
    fun flushHere() {
        val mine = screens.record
        val there = drive.record
        val misled = screens.datesMislead(there, mine)
        screens.flush()
        val stays = screens.record?.number ?: 0
        if (!misled) assertEquals("the place on screen", maxOf(mine?.number ?: 0, there?.number ?: 0), stays)
        last = stays
        durable = last
    }

    /** Everything works again: what native may send gets there without the screens, and the rest with them. */
    suspend fun allArrives() {
        clock.moreMs += TAKEOVER_MS
        if (!here && phone.store.state.handoff != null) {
            // Not always [last]: a hand-off that found the disk full is gone with its process, and only the screens have it.
            val had = phone.store.state.place?.number
            repeat(2) { send() } // the first may only find out that a lost answer was a yes
            val state = phone.store.state
            if (!state.stopped) {
                assertFalse("still unsent", state.hasUnsent)
                assertFalse(retry.isSet)
                // The other device may have gone on from it since.
                state.known?.let {
                    assertEquals("sent", had, it.record.number)
                    val wrote = drive.writes.any { write -> JSONObject(write.text).getLong("partOffsetMs") == had!! * MIN }
                    assertTrue("never written", wrote || it.version in screens.wrote || it.record.deviceId == "ipad")
                }
            }
        }
        if (!here) comeBack()
        flushHere()
        assertEquals("in Drive", last, drive.record?.number ?: 0)
    }

    /** Heard before the listener forgot the book, and never saved. */
    private var stale: HeardPlace? = null

    /** The listener forgets the book, and native hears of it. Its disk works then, and the process doesn't end. */
    fun forgetHere(open: Boolean) {
        fate.left = -1
        if (disk.full) return
        stale = phone.heard("f1", ++number * MIN)
        screens.forget(clock.nowMs())
        last = 0
        durable = 0
        if (open) handOver() else tell()
        phone.store.state.run { assertNull("the place after it", goTo ?: place) }
    }

    /** As [handOver], for a book that isn't open on the page. A place that is still to be gone to is only known to an open one. */
    fun tell() {
        val state = phone.store.state
        if (!phone.ownership.mayWebWrite() || state.handoff == null) return
        if (if (screens.record == null) screens.forgottenAt == null else state.goTo != null) return
        val had = state.handoff.record?.record
        val progress = screens.handoff()
        try {
            phone.ownership.putProgress("b1", progress.toJson(), loaded = false)
        } catch (_: IOException) {
        }
        val next = phone.store.state
        // The page took another device's place, by a clock that is behind this one: native keeps its own, on its own base.
        val theirs = screens.record?.let { timeOf(it.listenedAt!!) }
        if (state.handoff.unsent && had != null && theirs != null && timeOf(had.listenedAt!!) > theirs) {
            assertEquals("changed", state, next)
            return
        }
        assertEquals("the place", screens.record?.number, next.handoff?.record?.record?.number)
        assertEquals("the hand-off is there", screens.record != null, next.handoff != null)
        if (had?.number != screens.record?.number) choice = null
        settled += wrote
        latestMs = maxOf(latestMs, screens.latestMs)
        undo = null
        unsent = if (screens.unsent) setOfNotNull(screens.record?.number) else emptySet()
        durableUnsent = emptySet() // the screens have it
    }

    /** What was heard before that is only stored now: the player had it, and the screens did not. */
    fun saveStale() {
        val state = phone.store.state
        val place = stale ?: return
        if (phone.ownership.mayWebWrite() || state.handoff?.forgottenAt == null) return
        assertEquals("a forgotten place", Saving.Forgotten, phone.ownership.save(place))
        assertEquals("changed by a forgotten place", state, phone.store.state)
    }

    fun chooseHere() {
        screens.choose(++number, clock.nowMs())
        last = number
        durable = number
    }

    /** Play goes to the chosen place, and nothing is heard there: no connection, or a pause. */
    fun follow() {
        if (phone.ownership.mayWebWrite()) return
        val chosen = phone.store.state.goTo ?: return
        // It can be older than what was heard on screen since, when no later hand-off arrived.
        assertTrue("led back over native listening", chosen.number > heardNatively)
        if (phone.store.flush()) choice = chosen.number
        phone.store.followGoTo()
        phone.store.state.run {
            assertNull(goTo)
            assertNull("nothing was heard", kept)
            assertEquals("where Play starts", chosen.number, place!!.number)
        }
    }

    /** Sound on this phone while Bard is off screen, or not yet back. [sought]: a skip, maybe before Play. */
    fun hear(sought: Boolean = false) {
        val ownership = phone.ownership
        if (ownership.mayWebWrite()) return hearHere()
        if (phone.store.state.handoff == null) return
        if (!sought) follow()
        choice = null
        next = ++number
        nextUndo = undo
        val after = phone.store.state.run { unsent - setOfNotNull(kept?.number, place?.number) } + number
        nextUnsent = after
        screens.heardNatively += number
        val place = phone.heard("f1", number * MIN)
        val saving = if (sought) ownership.seek(place) else ownership.save(place)
        assertTrue("$saving", saving == Saving.OnDisk || saving == Saving.InMemory)
        val ms = timeOf(phone.store.state.kept!!.listenedAt)
        assertTrue("not later than what was known", ms > latestMs)
        latestMs = ms
        last = number
        unsent = after
        heardNatively = number
        if (saving == Saving.OnDisk) settle()
    }

    suspend fun send() {
        val stopped = phone.store.state.stopped
        val asked = sends
        readMs = 0
        sendsNow++
        val leavesBefore = leaves
        val sent = phone.sender.sendNow()
        sendsNow--
        if (stopped) assertEquals("asked after a collision", asked, sends)
        val stops = phone.store.state.stopped
        if (sent == Sent.Kept) assertTrue("goes on after a collision", stops)
        if (stops && !stopped && leaves == leavesBefore) {
            val version = drive.entry!!.version
            val overItsOwn = version in wroteOverRaced && wroteOverRaced[version] == phone.store.state.base
            val cause = drive.record!!.deviceId == "ipad" || version in screens.wrote + screens.forgotten + settled || overItsOwn
            assertTrue("stopped by its own write", cause)
        }
        if (sent == Sent.Kept || sent == Sent.Written) latestMs = maxOf(latestMs, readMs)
    }

    /** The look before Play. As a skip or a pause does, [ends] can call it off. */
    suspend fun look(ends: Ends = Ends.Never) = coroutineScope {
        next = null
        val at = phone.store.state
        val left = at.place?.number
        // Undo leads to where the listener was before the first move, or to what was heard since without such a place.
        nextUndo = if (at.moved == null || (undo == null && (at.kept != null || at.known?.heard == true))) left else undo
        val sendsBeside = sendsNow > 0
        val turn = LookTurn()
        val looking = async(OfLook) { phone.look.lookFirst(turn) }
        val inTime = when (ends) {
            is Ends.After -> withTimeoutOrNull(ends.ms) { looking.join() } != null
            else -> true.also { looking.join() }
        }
        val before = phone.store.state
        val look = turn.end()
        looking.cancelAndJoin()
        val state = phone.store.state
        if (!inTime && look is Look.NoAnswer) {
            // A send beside it may have been answered in this same moment.
            val expected = if (!sendsBeside) before else state.copy(moved = before.moved, handoff = before.handoff)
            assertEquals("changed after its end", expected, state)
            assertEquals("changed after its end", before.place?.number, state.place?.number)
        }
        if ((look is Look.Move || look == Look.Leave) && !writeOnItsWay) raced.clear()
        when (look) {
            is Look.Move -> {
                val found = look.record
                assertEquals("a file it was not given", "f1", look.to.partFileId)
                assertEquals(found.number, look.to.number)
                assertNull("nothing was heard there", state.kept)
                screens.seen += look.version // also when the process ends in the next step
                screens.movedTo += look.version
                latestMs = maxOf(latestMs, timeOf(found.listenedAt!!))
                if (ends != Ends.Never) {
                    phone.look.undo(turn)
                    assertNotEquals("still there", look.version, phone.store.state.known?.version)
                    assertEquals("where it was", left, phone.store.state.place?.number)
                    if (phone.store.flush()) next = null
                    return@coroutineScope
                }
                choice = null
                undo = nextUndo
                last = found.number
            }
            Look.Leave -> {
                leaves++
                assertTrue("sends on", state.stopped)
                val hasNoRoom = state.kept != null && state.moved?.from != null
                assertTrue("could have moved", hasNoRoom || at.followed || drive.record!!.partFileId == "f9")
                assertEquals("where it was", left, state.place?.number)
                latestMs = maxOf(latestMs, timeOf(drive.record!!.listenedAt!!))
            }
            Look.Stay -> {
                assertEquals("where it was", left, state.place?.number)
                val found = drive.record
                // As `pickLatest`: the times decide, as nothing else is known here.
                val mine = state.lastHeardMs ?: 0
                if (found != null && drive.entry!!.version != state.base) {
                    assertTrue("newer listening passed over", timeOf(found.listenedAt!!) <= mine || found.number == left)
                    latestMs = maxOf(latestMs, timeOf(found.listenedAt!!))
                }
            }
            Look.NoAnswer -> Unit
        }
    }

    /** False when the hand-off did not arrive. */
    fun handOver(arrives: Boolean = true) {
        if (!arrives || !phone.ownership.mayWebWrite()) return
        val handoff = screens.handoff()
        choice = null
        unsent = emptySet() // the screens have all of it, so it is theirs until this one has arrived
        durableUnsent = unsent
        try {
            phone.ownership.putHandoff(handoff)
        } catch (_: IOException) {
        }
        settled += wrote
        latestMs = maxOf(latestMs, screens.latestMs)
        undo = null
        unsent = if (screens.unsent) setOfNotNull(screens.record?.number) else emptySet()
    }

    /** The screens own the place, with all that was heard. */
    private fun accepted() {
        assertIn(taken)
        unsent = emptySet()
        durableUnsent = emptySet()
    }

    fun leave(done: Boolean) {
        phone.leaves()
        if (phone.store.state.hasToSend) assertTrue("no retry for what is unsent", retry.isSet)
        if (done) phone.ownership.leaveDone()
        here = false
    }

    /** Bard comes back. [rounds]: how many answers are stored before the page is gone; [hears]: sound goes on meanwhile. */
    suspend fun comeBack(rounds: Int = 100, hears: () -> Boolean = { false }) {
        phone.ownership.shown()
        var back = take() ?: return
        repeat(rounds) {
            assertTrue("an id was given twice", ids.add(back.id))
            back.place?.let { place ->
                if (screens.store(place)) last = screens.record!!.number
                place.moved?.let { assertEquals("Undo", undo, it.from?.number) }
                taken = setOfNotNull(place.kept?.number, place.moved?.from?.number, handedOver(phone.store.state))
            }
            assertEquals("the place on screen", last, screens.record?.number ?: 0)
            durable = last
            if (it == rounds - 1) return
            if (hears()) hear()
            back = try {
                val newer = phone.ownership.returned(back.id) { null }
                if (newer == null) {
                    back.place?.let(screens::accepted)
                    settled += wrote
                    phone.store.state.run {
                        assertNull(kept)
                        assertNull(known)
                        assertNull(moved)
                    }
                    accepted()
                    undo = null
                    here = true
                    return
                }
                newer
            } catch (_: IOException) {
                take() ?: return
            }
        }
    }

    /** Null while the disk is full. */
    private suspend fun take(): GivenBack? = try {
        phone.ownership.takeBack { null }
    } catch (_: IOException) {
        null
    }
}
