package io.github.vshti.bard.keep

import io.github.vshti.bard.place.Parsed
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.place.parseRecord
import java.io.File
import java.util.Random
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private val nothingLoaded: suspend () -> Live? = { null }

@OptIn(ExperimentalCoroutinesApi::class)
class OwnershipTest {
    @get:Rule val folder = TemporaryFolder()
    private val drive = MemoryDrive()
    private val disk by lazy { TestDisk(File(folder.root, "keep")) }

    private fun TestScope.phone() = Phone(disk, TestClock { currentTime }, drive)
    private suspend fun TestScope.away(change: JSONObject.() -> Unit = {}): Phone {
        val version = drive.put(record())
        return phone().also { it.handOver(handoff(record(), version, change)) }
    }
    private fun refusal(result: Result<*>) = assertTrue("$result", result.exceptionOrNull() is NotOnScreen)

    // ---- who owns the place

    @Test fun ownsThePlaceFromItsOwnStart() = runTest {
        val phone = phone()
        assertEquals(Owner.Native, phone.ownership.owner)
        assertFalse(phone.ownership.mayWebWrite())
        phone.toScreens()
        assertEquals(Owner.Screens, phone.ownership.owner)
        assertTrue(phone.ownership.mayWebWrite())
        assertEquals(Owner.Native, phone().ownership.owner)
    }

    @Test fun takesOverFifteenSecondsAfterBardLeftOrWhenTheScreensAreDone() = runTest {
        val phone = phone()
        phone.toScreens()
        phone.leaves()
        delay(14_999)
        assertTrue(phone.ownership.mayWebWrite())
        delay(1)
        assertFalse(phone.ownership.mayWebWrite())
        phone.toScreens()
        phone.leaves()
        phone.ownership.leaveDone()
        assertEquals(Owner.Native, phone.ownership.owner)
    }

    @Test fun theFifteenSecondsCountFromWhenBardLeft() = runTest {
        val phone = phone()
        phone.toScreens()
        val leftAt = phone.clock.elapsedMs()
        delay(10_000)
        phone.ownership.left(leftAt)
        delay(4_999)
        assertTrue(phone.ownership.mayWebWrite())
        delay(1)
        assertFalse(phone.ownership.mayWebWrite())
    }

    @Test fun nothingIsGivenWhileTheDiskCannotBeRead() = runTest {
        away().let { it.ownership.save(it.heard("f2", 7)) }
        disk.unreadable = 1000
        val phone = phone()
        phone.ownership.shown()
        assertTrue(runCatching { phone.ownership.takeBack(nothingLoaded) }.exceptionOrNull() is java.io.IOException)
        assertFalse(phone.ownership.mayWebWrite())
        disk.unreadable = 0
        assertEquals(7L, phone.ownership.takeBack(nothingLoaded).place!!.kept!!.partOffsetMs)
    }

    @Test fun aLateLeaveMeansNothing() = runTest {
        val phone = phone()
        phone.toScreens()
        phone.leaves()
        phone.toScreens()
        phone.ownership.leaveDone()
        delay(20_000)
        assertEquals(Owner.Screens, phone.ownership.owner)
    }

    @Test fun ownsThePlaceWhenThePageIsGone() = runTest {
        val phone = phone()
        phone.toScreens()
        phone.ownership.pageGone()
        assertEquals(Owner.Native, phone.ownership.owner)
        assertFalse(phone.ownership.screensMayCommand)
    }

    @Test fun savesOnlyAsTheOwner() = runTest {
        val phone = phone()
        phone.toScreens()
        phone.ownership.putHandoff(handoff(record(), "v1"))
        assertEquals(Saving.NotOurs, phone.ownership.save(phone.heard("f2", 1)))
        phone.leaves()
        assertEquals(Saving.NotOurs, phone.ownership.save(phone.heard("f2", 1)))
        assertNull(phone.store.state.kept)
        delay(15_000)
        assertEquals(Saving.OnDisk, phone.ownership.save(phone.heard("f2", 1)))
        phone.ownership.shown()
        phone.ownership.takeBack(nothingLoaded)
        assertEquals(Saving.OnDisk, phone.ownership.save(phone.heard("f2", 2)))
    }

    @Test fun theScreensMayCommandThePlayerOnceTheyWereAnswered() = runTest {
        val phone = away()
        phone.ownership.shown()
        assertFalse(phone.ownership.screensMayCommand)
        val back = phone.ownership.takeBack(nothingLoaded)
        assertTrue(phone.ownership.screensMayCommand)
        phone.ownership.returned(back.id, nothingLoaded)
        assertTrue(phone.ownership.screensMayCommand)
        phone.leaves()
        phone.ownership.leaveDone()
        assertFalse(phone.ownership.screensMayCommand)
    }

    @Test fun movesOnlyAsTheOwner() = runTest {
        val phone = away()
        val theirs = record("f3", device = "ipad")
        assertEquals(Saving.OnDisk, phone.ownership.move(theirs, "v2", theirs, "iPad"))
        phone.toScreens()
        assertEquals(Saving.NotOurs, phone.ownership.move(theirs, "v3", theirs, "iPad"))
        assertNull(phone.store.state.known)
    }

    // ---- hand-offs

    @Test fun aHandOffIsIgnoredWhileNativeOwnsThePlace() = runTest {
        val phone = away { put("goTo", goTo(3)) }
        val before = phone.store.state
        assertFalse(phone.ownership.putHandoff(handoff(record("f3")) { put("goTo", goTo(4)) }))
        phone.ownership.shown()
        phone.ownership.takeBack(nothingLoaded)
        assertFalse(phone.ownership.putHandoff(handoff(record("f3"))))
        assertEquals(before.copy(lastId = phone.store.state.lastId), phone.store.state)
        assertEquals("f3", phone.store.state.goTo!!.partFileId)
    }

    @Test fun aHandOffThatIsNotOnDiskIsRefusedButUsed() = runTest {
        val phone = phone()
        phone.toScreens()
        disk.full = true
        assertTrue(runCatching { phone.ownership.putHandoff(handoff(record())) }.exceptionOrNull() is java.io.IOException)
        assertNotNull(phone.store.state.handoff)
        disk.full = false
        assertTrue(phone.ownership.putHandoff(handoff(record())))
        assertEquals(phone.store.state, phone().store.state)
    }

    // ---- giving back

    @Test fun givesNothingWithoutAHandOffAndRejectsOffScreen() = runTest {
        val phone = phone()
        refusal(runCatching { phone.ownership.takeBack(nothingLoaded) })
        phone.ownership.shown()
        assertNull(phone.ownership.takeBack(nothingLoaded).place)
    }

    @Test fun givesAllItHasWithoutWhatOnlyNativeNeeds() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        val theirs = record("f3", device = "ipad")
        phone.ownership.move(theirs, "v2", theirs, "iPad")
        phone.ownership.save(phone.heard("f3", 11 * MIN))
        phone.ownership.shown()
        val live = Live(PARTS, 2, 11 * MIN, true, 1.0, false, Sleep.EndOfChapter, null, NOON)
        val place = phone.ownership.takeBack { live }.toJson().getJSONObject("place")
        assertEquals(setOf("bookId", "known", "kept", "moved", "live"), place.fieldNames())
        assertEquals(setOf("from", "toMs", "deviceName"), place.getJSONObject("moved").fieldNames())
        assertEquals(setOf("record", "version", "heard"), place.getJSONObject("known").fieldNames())
        assertEquals(11 * MIN, place.getJSONObject("kept").getLong("partOffsetMs"))
        assertEquals("endOfChapter", place.getJSONObject("live").getJSONObject("sleep").getString("kind"))
        assertTrue(place.getJSONObject("live").isNull("pausedAtMs"))
    }

    @Test fun waitsForAWriteOnItsWay() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        drive.takesMs = 1_000
        val sending = async { phone.sender.sendNow() }
        delay(3_500) // list, text, version; now the write
        phone.ownership.shown()
        val back = phone.ownership.takeBack(nothingLoaded)
        assertEquals(4_000, currentTime)
        assertNull(back.place!!.kept)
        assertEquals(7L, back.place!!.known!!.record.partOffsetMs)
        assertEquals(Sent.Written, sending.await())
        assertNull(phone.ownership.returned(back.id, nothingLoaded))
    }

    @Test fun cutsOffAWriteThatTakesLongerThanFiveSecondsAndReportsItsPlace() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        drive.after = { if (it.isWrite) awaitCancellation() } // it lands, but the answer never comes
        val sending = async { phone.sender.sendNow() }
        delay(100)
        phone.ownership.shown()
        val back = phone.ownership.takeBack(nothingLoaded)
        assertEquals(5_100, currentTime)
        assertEquals(7L, back.place!!.kept!!.partOffsetMs)
        assertNull(back.place!!.known)
        assertEquals(Sent.Nothing, sending.await())
        // The screens do not confirm it, and Bard leaves again: it was written after all.
        drive.after = {}
        phone.leaves()
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(1, drive.writes.size)
        assertEquals(7L, phone.store.state.known!!.record.partOffsetMs)
    }

    @Test fun rejectsWhenBardLeavesWhileItWaits() = runTest {
        for (comesBack in listOf(false, true)) {
            drive.entries.clear()
            drive.after = {}
            val phone = away()
            phone.ownership.save(phone.heard("f2", 7))
            drive.after = { if (it.isWrite) awaitCancellation() }
            async { phone.sender.sendNow() }
            delay(100)
            phone.ownership.shown()
            val taking = async { runCatching { phone.ownership.takeBack(nothingLoaded) } }
            delay(100)
            phone.leaves()
            if (comesBack) phone.ownership.shown()
            refusal(taking.await())
            assertEquals(Owner.Native, phone.ownership.owner)
            assertFalse(phone.ownership.screensMayCommand)
        }
    }

    // ---- accepting

    private suspend fun Phone.givesBack(): GivenBack {
        ownership.shown()
        return ownership.takeBack(nothingLoaded)
    }

    @Test fun acceptingPutsTheKeptPlaceIntoTheHandOff() = runTest {
        val conflict = JSONArray().put(
            JSONObject().put("bookPositionMs", 1).put("partFileId", "f1").put("partOffsetMs", 1)
                .put("deviceId", "x").put("deviceName", "x").put("listenedAt", isoOf(NOON)),
        )
        val old = JSONObject(record().toJson()).put("pendingConflict", conflict).put("parId", "p1")
        val phone = phone()
        phone.handOver(handoffOf(handoffJson(old, "v1") { put("unsent", true).put("question", true) }))
        phone.clock.moreMs += HOUR
        phone.ownership.save(phone.heard("f2", 7).copy(speed = 1.5))
        val back = phone.givesBack()
        phone.clock.moreMs += HOUR
        assertNull(phone.ownership.returned(back.id, nothingLoaded))
        for (state in listOf(phone.store.state, phone().store.state)) {
            assertNull(state.kept ?: state.known ?: state.moved)
            val handoff = state.handoff!!
            assertEquals("v1", handoff.base)
            assertFalse(handoff.unsent)
            assertTrue(handoff.question)
            val record = handoff.record!!.json
            assertTrue(sameJson(conflict, record.getJSONArray("pendingConflict")))
            assertEquals("p1", record.getString("parId"))
            assertEquals(1.5, record.getDouble("speed"), 0.0)
            assertEquals("f2", record.getString("partFileId"))
            assertEquals(HOUR + 7, record.getLong("bookPositionMs"))
            assertEquals(back.place!!.kept!!.listenedAt, record.getString("listenedAt"))
            assertEquals("Phone", record.getString("deviceName"))
            assertEquals(state.place!!.partOffsetMs, 7L)
        }
    }

    @Test fun acceptingMakesARecordWhereThereWasNone() = runTest {
        val phone = phone()
        phone.handOver(handoff())
        phone.clock.moreMs += HOUR
        phone.ownership.save(phone.heard("f2", 7))
        val back = phone.givesBack()
        phone.clock.moreMs += HOUR
        phone.ownership.returned(back.id, nothingLoaded)
        val record = (parseRecord(phone.store.state.handoff!!.record!!.json.toString()) as Parsed.Known).record
        assertEquals("b1", record.bookId)
        assertEquals(isoOf(NOON + 2 * HOUR), record.updatedAt)
        assertEquals(isoOf(NOON + HOUR), record.listenedAt)
        assertNull(phone.store.state.handoff!!.base)
    }

    @Test fun acceptingWhatWasSentTakesItsRecordAndVersion() = runTest {
        val phone = away { put("unsent", true) }
        phone.ownership.save(phone.heard("f2", 7))
        phone.sender.sendNow()
        val known = phone.store.state.known!!
        phone.ownership.returned(phone.givesBack().id, nothingLoaded)
        val handoff = phone.store.state.handoff!!
        assertEquals(known.record, handoff.record!!.record)
        assertEquals(known.version, handoff.base)
        assertFalse(handoff.unsent)
    }

    @Test fun acceptingNothingChangesNothing() = runTest {
        val phone = away { put("unsent", true).put("goTo", goTo(2)) }
        val handoff = phone.store.state.handoff
        phone.ownership.returned(phone.givesBack().id, nothingLoaded)
        assertEquals(handoff, phone.store.state.handoff)
        assertNotNull(phone.store.state.goTo)
    }

    @Test fun somethingNewerIsGivenInsteadOfAccepting() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        val first = phone.givesBack()
        phone.ownership.save(phone.heard("f2", 8))
        val newer = phone.ownership.returned(first.id, nothingLoaded)!!
        assertNotEquals(first.id, newer.id)
        assertEquals(8L, newer.place!!.kept!!.partOffsetMs)
        assertEquals(Owner.Native, phone.ownership.owner)
        assertNotNull(phone.ownership.returned(first.id, nothingLoaded))
        assertNull(phone.ownership.returned(phone.givesBack().id, nothingLoaded))
    }

    @Test fun theAcceptedIdIsAcceptedAgainOnlyWhileTheScreensOwnThePlace() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        val id = phone.givesBack().id
        assertNull(phone.ownership.returned(id, nothingLoaded))
        val after = phone.store.state
        assertNull(phone.ownership.returned(id, nothingLoaded))
        assertEquals(after, phone.store.state)
        phone.leaves()
        phone.ownership.leaveDone()
        phone.ownership.save(phone.heard("f2", 9))
        phone.ownership.shown()
        assertEquals(9L, phone.ownership.returned(id, nothingLoaded)!!.place!!.kept!!.partOffsetMs)
    }

    @Test fun anIdFromBeforeARestartIsNotAccepted() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        val id = phone.givesBack().id
        val next = phone()
        next.ownership.shown()
        val newer = next.ownership.returned(id, nothingLoaded)!!
        assertTrue(newer.id > id)
        assertEquals(7L, newer.place!!.kept!!.partOffsetMs)
        assertFalse(next.ownership.mayWebWrite())
        assertTrue(next.ownership.screensMayCommand)
    }

    @Test fun offScreenNothingIsAcceptedOrDropped() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        val id = phone.givesBack().id
        phone.leaves()
        refusal(runCatching { phone.ownership.returned(id, nothingLoaded) })
        assertEquals(7L, phone.store.state.kept!!.partOffsetMs)
        assertEquals(Owner.Native, phone.ownership.owner)
        assertEquals(7L, phone.givesBack().place!!.kept!!.partOffsetMs)
    }

    @Test fun whatIsNotOnDiskIsNotAccepted() = runTest {
        val phone = away()
        phone.ownership.save(phone.heard("f2", 7))
        val id = phone.givesBack().id
        disk.full = true
        assertTrue(runCatching { phone.ownership.returned(id, nothingLoaded) }.exceptionOrNull() is java.io.IOException)
        assertEquals(Owner.Native, phone.ownership.owner)
        assertEquals(7L, phone.store.state.kept!!.partOffsetMs)
        disk.full = false
        assertNull(phone.ownership.returned(id, nothingLoaded))
        assertEquals(phone.store.state, phone().store.state)
    }

    /** Else the screens could store a place that is gone here after a restart, and then take the one before it for newer. */
    @Test fun whatIsNotOnDiskIsNotGiven() = runTest {
        val phone = away()
        disk.full = true
        phone.ownership.save(phone.heard("f2", 7))
        assertTrue(runCatching { phone.givesBack() }.exceptionOrNull() is java.io.IOException)
        disk.full = false
        assertEquals(7L, phone.givesBack().place!!.kept!!.partOffsetMs)
        assertEquals(phone.store.state, phone().store.state)
    }

    // ---- real threads

    /** Every place that was saved as the owner is given back, or in the hand-off, once the screens own it. */
    @Test fun aSaveAgainstAcceptanceIsNeverLost() = runBlocking {
        val phone = Phone(disk, TestClock(), drive)
        phone.handOver(handoff(record(), "v1"))
        val saved = AtomicLong()
        val stop = AtomicBoolean()
        val player = thread {
            var ms = 0L
            while (!stop.get()) if (phone.ownership.save(phone.heard("f2", ++ms)) == Saving.OnDisk) saved.set(ms)
        }
        try {
            repeat(60) {
                phone.ownership.shown()
                var back = phone.ownership.takeBack(nothingLoaded)
                var given = back.place!!.kept?.partOffsetMs
                while (true) {
                    back = phone.ownership.returned(back.id, nothingLoaded) ?: break
                    given = back.place!!.kept!!.partOffsetMs
                }
                val state = phone.store.state
                assertNull(state.kept)
                assertEquals(given ?: state.place!!.partOffsetMs, state.place!!.partOffsetMs)
                assertTrue("${saved.get()}", saved.get() <= state.place!!.partOffsetMs!!)
                phone.leaves()
                phone.ownership.leaveDone()
            }
        } finally {
            stop.set(true)
            player.join()
        }
        assertTrue(saved.get() > 0)
    }

    /** One side comes first: a hand-off that was taken is what native goes on from, another changed nothing. */
    @Test fun aHandOffAgainstATakeOver() = runBlocking {
        val clock = TestClock()
        val phone = Phone(disk, clock, drive)
        val random = Random(1)
        var taken = 0
        phone.handOver(handoff(record(), "v"))
        repeat(150) { round ->
            phone.toScreens()
            phone.leaves()
            val before = phone.store.state.handoff
            val next = handoff(record("f1", round * 10L), "v$round")
            var took = false
            val web = thread { Thread.sleep(0, random.nextInt(900_000)); took = phone.ownership.putHandoff(next) }
            val service = thread { Thread.sleep(0, random.nextInt(900_000)); clock.moreMs += TAKEOVER_MS; phone.ownership.save(phone.heard("f2", round + 1L)) }
            web.join()
            service.join()
            if (took) taken++
            val state = phone.store.state
            assertEquals(if (took) next else before, state.handoff)
            assertEquals(round + 1L, state.kept!!.partOffsetMs)
            assertEquals(state.handoff?.base, state.kept!!.base)
        }
        assertTrue("only one order was seen", taken in 1..149)
    }

    @Test fun mayWebWriteWaitsForNothing() = runBlocking {
        val phone = Phone(disk, TestClock(), drive)
        var ms = Long.MAX_VALUE
        synchronized(phone.store) {
            thread { val from = System.nanoTime(); phone.ownership.mayWebWrite(); ms = System.nanoTime() - from }.join(2_000)
        }
        assertTrue(ms < 1_000_000_000)
    }

    /** Two of them would write over each other's file. */
    @Test fun onlySharedKeepMakesThePartsThatKeepThePlace() {
        val main = listOf("src/main", "src/debug").flatMap { File(it).walk() }.filter { it.extension == "kt" }
        val made = main.flatMap { file ->
            Regex("""(?<!class )\b(Keep|PlaceStore|Sender|Ownership|FolderDisk)\(""").findAll(file.readText())
                .map { "${file.name}: ${it.groupValues[1]}" }
        }.toSet()
        assertEquals(
            setOf("Keep.kt: PlaceStore", "Keep.kt: Ownership", "Keep.kt: Sender", "RetryJob.kt: Keep", "RetryJob.kt: FolderDisk"),
            made,
        )
    }
}
