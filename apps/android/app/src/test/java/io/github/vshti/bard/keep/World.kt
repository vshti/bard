package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.NoAnswer
import io.github.vshti.bard.place.Place
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.place.timeOf
import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue

/**
 * Every place of the story has a number of its own, counting up in the order things really happened,
 * whatever the clocks say. It is the second in the first file.
 */
val Place.number: Long get() = partOffsetMs!! / 1000
fun placeRecord(number: Long, listenedAt: String, device: String = "phone") =
    record("f1", number * 1000, listenedAt, device)

/** The process ends at the [left]th step from now: a step of the disk, or a request before or after it arrives. */
class Fate {
    var left = -1
    var steps = 0
    fun step() {
        steps++
        if (left > 0 && --left == 0) throw Killed()
    }
}

/** What the web app's engine does with the place, as far as it matters here; its storage outlives the process. */
class Screens(private val drive: MemoryDrive) {
    var record: ProgressRecord? = null
    var base: String? = null
    var unsent = false
    var latestMs = 0L
    var chosen: Long? = null
    var n = 0L
    private var takenKept: KeptPlace? = null
    private var takenVersion: String? = null

    /** Versions in Drive whose place this phone has seen. */
    val seen = mutableSetOf<String?>(null)
    private var acceptedNumber = 0L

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

    /** Sends what waits; what another device wrote meanwhile is weighed first. */
    fun flush() {
        val inDrive = drive.record
        if (drive.entry?.version != base && inDrive != null) {
            seen += drive.entry!!.version
            latestMs = maxOf(latestMs, timeOf(inDrive.listenedAt!!))
            base = drive.entry!!.version
            val mine = record
            if (mine == null || inDrive.number >= mine.number) {
                record = inDrive
                unsent = false
                chosen = null
            } else {
                unsent = true
            }
        }
        if (unsent) base = drive.put(record!!).also(seen::add)
        unsent = false
    }

    fun handoff(): Handoff = handoff(record, base) {
        put("unsent", unsent)
        put("latestAt", if (latestMs > 0) isoOf(latestMs) else JSONObject.NULL)
        chosen?.let { put("goTo", goTo(n, "f1", it * 1000)) }
    }

    /**
     * As `SyncEngine.takeBack`: what was heard natively and is new here wins (R19). True when a move to
     * another device's place lost to a later place here that native was never told of.
     */
    fun store(place: NativeReturn): Boolean {
        var stays = false
        val (_, known, kept) = place
        for (time in listOfNotNull(known?.record?.listenedAt, kept?.listenedAt)) latestMs = maxOf(latestMs, timeOf(time))
        if (known != null && known.version != takenVersion) {
            seen += known.version
            if (known.heard) assertTrue("given again after it was accepted", known.record.number > acceptedNumber)
            if (known.heard || record == null || timeOf(known.record.listenedAt!!) >= timeOf(record!!.listenedAt!!)) {
                record = known.record
                base = known.version
                unsent = false
                chosen = null
            } else {
                stays = kept == null && known.record.deviceId != "phone"
            }
            takenVersion = known.version
        }
        if (kept != null && kept != takenKept) {
            assertTrue("given again after it was accepted", kept.number > acceptedNumber)
            record = placeRecord(kept.number, kept.listenedAt)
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
    }
}

/** The phone, its screens, Drive and another device, and which place must not get lost. */
class World(private val disk: Phones, val drive: MemoryDrive, val clock: TestClock, private val fate: Fate) {
    val screens = Screens(drive)
    var phone = Phone(disk, clock, drive)
        private set

    /** The last number that was given out. */
    private var number = 0L

    /** Where the listener of this phone was last, and that as far as it is on disk. */
    var last = 0L
    private var durable = 0L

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

    /** The screens have the place. */
    var here = false
        private set
    var loseAnswers = false

    init {
        disk.onWritten = ::noteDurable
        drive.onItsWay = { if (it.isWrite) assertTrue("written while the screens may write", phone.ownership.maySend()) }
        drive.before = { fate.step() }
        drive.after = {
            if (it.isWrite) {
                val write = drive.writes.last()
                assertTrue("written over a place nobody here has seen", write.over in screens.seen)
                screens.seen += drive.entry!!.version
                val before = write.overText?.let { text -> JSONObject(text).getLong("partOffsetMs") / 1000 } ?: 0
                assertTrue("an older place was written over a newer one", before <= drive.record!!.number)
            }
            fate.step()
            if (loseAnswers) throw NoAnswer()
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
        return killed
    }

    private fun settle() {
        if (phone.store.flush()) noteDurable() // the operation has said what it came to
    }

    private fun noteDurable() {
        durable = last
        durableUndo = undo
        durableLatestMs = latestMs
        durableHeard = heardNatively
    }

    fun restart() {
        fate.left = -1
        phone = Phone(disk, clock, drive)
        here = false
        val there = phone.store.state
        val arrived = next != null && there.place?.number == next
        val left = durable
        last = if (arrived) next!! else durable
        undo = if (there.moved == null) null else if (arrived && durableUndo == null) left else durableUndo
        next = null
        latestMs = durableLatestMs
        heardNatively = durableHeard
        settle()
    }

    // ---- what happens

    fun otherDevice() {
        drive.put(placeRecord(++number, isoOf(clock.nowMs()), "ipad"))
    }

    /** Sound while the screens own the place; they have loaded the player, also at a place they chose. */
    fun hearHere() {
        phone.store.settleGoTo()
        screens.hear(++number, clock.nowMs())
        last = number
        durable = number
    }

    /** The screens send; what another device heard later counts then. */
    fun flushHere() {
        screens.flush()
        last = screens.record?.number ?: 0
        durable = last
    }

    fun chooseHere() {
        screens.choose(++number, clock.nowMs())
        last = number
        durable = number
    }

    /** Sound on this phone while Bard is off screen, or not yet back. */
    fun hear() {
        val ownership = phone.ownership
        if (ownership.mayWebWrite()) return hearHere()
        if (phone.store.state.handoff == null) return
        phone.store.state.goTo?.let { chosen ->
            // It can be older than what was heard on screen since, when no later hand-off arrived.
            assertTrue("led back over native listening", chosen.number > heardNatively)
            phone.store.settleGoTo()
        }
        next = ++number
        val saving = ownership.save(heard("f1", number * 1000))
        assertTrue("$saving", saving == Saving.OnDisk || saving == Saving.InMemory)
        val ms = timeOf(phone.store.state.kept!!.listenedAt)
        assertTrue("not later than what was known", ms > latestMs)
        latestMs = ms
        last = number
        heardNatively = number
        if (saving == Saving.OnDisk) settle()
    }

    suspend fun send() {
        val stopped = phone.store.state.stopped
        val asked = drive.requests.size
        phone.sender.sendNow()
        if (stopped) assertEquals("asked after a collision", asked, drive.requests.size)
    }

    /** As the look before Play (Task 9). */
    fun look() {
        val state = phone.store.state
        val found = drive.record ?: return
        val version = drive.entry!!.version
        if (state.handoff == null || state.goTo != null || version == state.base) return
        // As `pickLatest`: the times decide, as nothing else is known here.
        val mine = state.kept?.listenedAt ?: state.record?.listenedAt
        if (found.deviceId != "ipad" || (mine != null && timeOf(found.listenedAt!!) <= timeOf(mine))) return
        next = found.number
        val had = state.moved != null
        screens.seen += version // also when the process ends in the middle of it
        if (!phone.ownership.move(found, version, found, "iPad")) return
        if (!had) undo = state.place?.number
        last = found.number
    }

    /** False when the hand-off did not arrive. */
    fun handOver(arrives: Boolean = true) {
        if (!arrives || !phone.ownership.mayWebWrite()) return
        val handoff = screens.handoff()
        try {
            phone.ownership.putHandoff(handoff)
        } catch (_: IOException) {
        }
        latestMs = maxOf(latestMs, screens.latestMs)
        undo = null
    }

    fun leave(done: Boolean) {
        phone.ownership.left()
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
                place.moved?.from?.let { assertEquals("Undo", undo, it.number) }
            }
            assertEquals("the place on screen", last, screens.record?.number ?: 0)
            durable = last
            if (it == rounds - 1) return
            if (hears()) hear()
            back = try {
                val newer = phone.ownership.returned(back.id) { null }
                if (newer == null) {
                    back.place?.let(screens::accepted)
                    phone.store.state.run {
                        assertNull(kept)
                        assertNull(known)
                        assertNull(moved)
                    }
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
