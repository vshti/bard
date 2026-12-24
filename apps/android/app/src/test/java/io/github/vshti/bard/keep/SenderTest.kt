package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.NoAnswer
import io.github.vshti.bard.place.ConflictEntry
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(ExperimentalCoroutinesApi::class)
class SenderTest {
    @get:Rule val folder = TemporaryFolder()
    private val drive = MemoryDrive()
    private val disk by lazy { TestDisk(File(folder.root, "keep")) }

    private fun TestScope.phone() = Phone(disk, TestClock { currentTime }, drive)

    /** [Retry.set] does nothing while the job itself runs, so the job has to say it. */
    @Test fun theJobRunsAgainAsLongAsSomethingIsToBeSent() {
        val unsent = Stored(handoff = handoff(record()) { put("unsent", true) })
        assertTrue(runAgain(Sent.Later, Stored()))
        assertTrue(runAgain(Sent.Later, null))
        assertTrue(runAgain(Sent.Written, unsent))
        assertTrue(runAgain(Sent.Nothing, unsent))
        assertFalse(runAgain(Sent.Written, Stored()))
        assertFalse(runAgain(Sent.Kept, unsent.copy(stopped = true)))
    }

    /** Drive has `record()`, the phone was handed that, and Bard is off screen. */
    private suspend fun TestScope.away(change: JSONObject.() -> Unit = {}): Phone {
        val version = drive.put(record())
        return phone().also { it.handOver(handoff(record(), version, change)) }
    }

    private fun Phone.hears(ms: Long) {
        clock.moreMs += MIN
        assertEquals(Saving.OnDisk, ownership.save(heard("f2", ms)))
    }

    @Test fun sendsWhatWasHeardOnTheVersionItKnows() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        val place = phone.store.state.kept!!
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(5 * MIN, drive.record!!.partOffsetMs)
        assertEquals(place.listenedAt, drive.record!!.listenedAt)
        assertEquals(Known(drive.record!!, drive.entry!!.version, heard = true), phone.store.state.known)
        assertNull(phone.store.state.kept)
        assertNull(phone.store.state.sending)
        assertEquals(Sent.Nothing, phone.sender.sendNow())
        phone.hears(6 * MIN)
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(2, drive.writes.size)
    }

    @Test fun aPlaceOnlyHandedOnWasNotHeard() = runTest {
        val phone = away { put("unsent", true) }
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertFalse(phone.store.state.known!!.heard)
        phone.hears(5 * MIN)
        phone.sender.sendNow()
        assertTrue(phone.store.state.known!!.heard)
    }

    @Test fun anUnsentPlaceIsSentWithoutAnEarlierMark() = runTest {
        val phone = phone()
        phone.handOver(handoff(record().copy(markedBy = "ipad"), null) { put("unsent", true) })
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertNull(drive.record!!.markedBy)
    }

    @Test fun asksDriveNothingWithoutAReason() = runTest {
        val phone = phone()
        assertEquals(Sent.Nothing, phone.sender.sendNow())
        val away = away()
        assertEquals(Sent.Nothing, away.sender.sendNow())
        assertTrue(drive.requests.isEmpty())
    }

    @Test fun aQuestionIsNotAnsweredByListening() = runTest {
        val phone = away { put("question", true) }
        phone.hears(5 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertTrue(drive.requests.isEmpty())
        assertNotNull(phone.store.state.kept)
    }

    @Test fun sendsNothingWhileTheScreensOwnThePlace() = runTest {
        val phone = phone()
        phone.toScreens()
        phone.ownership.putHandoff(handoff(record()) { put("unsent", true) })
        assertEquals(Sent.Nothing, phone.sender.sendNow())
        phone.leaves()
        delay(TAKEOVER_MS - 1)
        assertEquals(Sent.Nothing, phone.sender.sendNow())
        assertTrue(drive.requests.isEmpty())
        delay(1)
        assertEquals(Sent.Written, phone.sender.sendNow())
    }

    // ---- what Drive has

    @Test fun afterACollisionNothingIsSentUntilTheNextHandOffButSavingGoesOn() = runTest {
        val phone = away()
        val theirs = drive.put(record("f3", device = "ipad", listenedAt = isoOf(NOON + HOUR)))
        phone.hears(5 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        val asked = drive.requests.size
        phone.hears(6 * MIN)
        assertEquals(isoOf(NOON + HOUR + 1), phone.store.state.kept!!.listenedAt) // later than what it read there
        assertEquals(Sent.Kept, phone.sender.sendNow())
        val later = phone() // also after a restart
        assertEquals(Sent.Kept, later.sender.sendNow())
        assertEquals(asked, drive.requests.size)
        assertTrue(drive.writes.isEmpty())
        later.handOver(handoff(record("f3", device = "ipad"), theirs))
        later.hears(7 * MIN)
        assertEquals(Sent.Written, later.sender.sendNow())
    }

    @Test fun neverSendsOnTopOfARecordThisBardDoesNotKnowAllOf() = runTest {
        val newer = JSONObject(record().toJson()).put("mood", "happy")
        val phone = phone()
        phone.handOver(handoffOf(handoffJson(newer, drive.put(record()))))
        phone.hears(5 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertTrue(drive.writes.isEmpty())
    }

    @Test fun keepsWhatElseTheRecordInDriveSays() = runTest {
        val version = drive.put(record().copy(parId = "p1", markedBy = "ipad"))
        val phone = phone()
        phone.handOver(handoff(record(), version))
        phone.hears(5 * MIN)
        phone.sender.sendNow()
        assertEquals("p1", drive.record!!.parId)
        assertNull(drive.record!!.markedBy)
    }

    // ---- answers that get lost

    @Test fun aWriteWhoseAnswerIsLostIsNotRepeated() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.after = { if (it.isWrite) throw NoAnswer() }
        assertEquals(Sent.Later, phone.sender.sendNow())
        assertNotNull(phone.store.state.kept)
        drive.after = {}
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(1, drive.writes.size)
        assertNull(phone.store.state.kept)
        assertEquals(Known(drive.record!!, drive.entry!!.version, heard = true), phone.store.state.known)
    }

    @Test fun whatWasHeardSinceALostAnswerGoesOnTopOfIt() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.after = { if (it.isWrite) throw NoAnswer() }
        phone.sender.sendNow()
        drive.after = {}
        phone.hears(6 * MIN)
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(6 * MIN, drive.record!!.partOffsetMs)
        assertEquals(2, drive.writes.size)
    }

    @Test fun aWriteThatNeverArrivedIsMadeAgain() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.before = { if (it.isWrite) throw NoAnswer() }
        assertEquals(Sent.Later, phone.sender.sendNow())
        drive.before = {}
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(1, drive.writes.size)
    }

    @Test fun afterALostAnswerAnotherDevicesPlaceIsStillACollision() = runTest {
        for (theirs in listOf<(ProgressRecord) -> ProgressRecord>(
            { record("f3", device = "ipad") },
            { it.copy(partOffsetMs = 1) },
            { it.copy(listenedAt = isoOf(NOON - HOUR)) },
            { it.copy(deviceId = "ipad") },
            { it.copy(pendingConflict = listOf(ConflictEntry(1, "f1", 1, "ipad", "iPad", isoOf(NOON)))) },
        )) {
            drive.entries.clear()
            val phone = away()
            phone.hears(5 * MIN)
            drive.after = { if (it.isWrite) throw NoAnswer() }
            phone.sender.sendNow()
            drive.after = {}
            drive.put(theirs(drive.record!!))
            val writes = drive.writes.size
            assertEquals(Sent.Kept, phone.sender.sendNow())
            assertEquals(writes, drive.writes.size)
            assertNotNull(phone.store.state.kept)
        }
    }

    @Test fun aMarkMadeElsewhereOnOurLostWriteStays() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.after = { if (it.isWrite) throw NoAnswer() }
        phone.sender.sendNow()
        drive.after = {}
        drive.put(drive.record!!.copy(finished = true, markedBy = "ipad"))
        phone.hears(6 * MIN)
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertTrue(drive.record!!.finished)
    }

    // ---- while a request is under way

    @Test fun whatIsHeardDuringAWriteStaysAndGoesNext() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.after = { if (it.isWrite && drive.writes.size == 1) phone.hears(6 * MIN) }
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(6 * MIN, phone.store.state.kept!!.partOffsetMs)
        assertEquals(drive.entry!!.version, phone.store.state.kept!!.base)
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(6 * MIN, drive.record!!.partOffsetMs)
    }

    /** The same spot, but later: the time in Drive is the older one. */
    @Test fun whatIsHeardAgainDuringAWriteIsStillToBeSent() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.after = {
            if (it.isWrite && drive.writes.size == 1) {
                phone.hears(6 * MIN)
                phone.hears(5 * MIN)
            }
        }
        phone.sender.sendNow()
        val later = phone.store.state.kept!!.listenedAt
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(later, drive.record!!.listenedAt)
    }

    /** Native goes to the iPad's place, and plays on from there. */
    private fun Phone.follows() {
        val theirs = record("f3", device = "ipad", listenedAt = isoOf(NOON + HOUR))
        assertEquals(Saving.OnDisk, ownership.move(theirs, drive.put(theirs), theirs, "iPad"))
        hears(7 * MIN)
    }

    @Test fun aMoveDuringAWriteStands() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.after = { if (it.isWrite) phone.follows() }
        phone.sender.sendNow()
        val moved = phone.store.state
        assertEquals("ipad", moved.known!!.record.deviceId)
        assertEquals(drive.entry!!.version, moved.known!!.version)
        assertEquals(7 * MIN, moved.kept!!.partOffsetMs)
    }

    @Test fun aMoveDuringAReadIsNoCollision() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        var moves = 0
        drive.after = { if ("alt=media" !in it.url && "spaces" !in it.url && moves++ == 0) phone.follows() }
        assertEquals(Sent.Later, phone.sender.sendNow())
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(7 * MIN, drive.record!!.partOffsetMs)
    }

    @Test fun writesNothingOnceTheScreensAsk() = runTest {
        // Between the read and the write, and between a refused token and the next try.
        for (expired in listOf(false, true)) {
            drive.entries.clear()
            drive.token = "t1"
            val phone = away()
            phone.google.cached = "t1"
            phone.hears(5 * MIN)
            phone.sender.sendNow()
            phone.hears(6 * MIN)
            val writes = drive.writes.size
            var back: GivenBack? = null
            drive.before = { request ->
                val now = if (expired) request.isWrite else "alt=media" in request.url
                if (now && back == null) {
                    if (expired) drive.token = "t2"
                    phone.ownership.shown()
                    backgroundScope.async { back = phone.ownership.takeBack { null } }
                    delay(1)
                }
            }
            assertEquals(Sent.Nothing, phone.sender.sendNow())
            delay(10)
            drive.before = {}
            assertEquals(writes, drive.writes.size)
            assertEquals(6 * MIN, back!!.place!!.kept!!.partOffsetMs)
        }
    }

    @Test fun twoAtOnceWriteOnce() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        val sent = List(3) { async { phone.sender.sendNow() } }.awaitAll()
        assertEquals(listOf(Sent.Written, Sent.Nothing, Sent.Nothing), sent)
        assertEquals(1, drive.writes.size)
    }

    // ---- when

    @Test fun whilePlayingAtMostEveryTwoMinutes() = runTest {
        val phone = away()
        val sentAt = mutableListOf<Long>()
        var ms = 0L
        repeat(33) {
            phone.ownership.save(phone.heard("f2", ++ms))
            if (phone.sender.onPlayingTick() == Sent.Written) sentAt += currentTime / 1000
            delay(15_000)
        }
        assertEquals(5, sentAt.size)
        assertTrue("$sentAt", sentAt.zipWithNext().all { (a, b) -> b - a >= 120 })
    }

    /** The process can end at any moment, and then only [Retry] sends. */
    @Test fun theRetryIsThereFromBeforeTheFirstRequestUntilNothingIsUnsent() = runTest {
        val phone = away()
        phone.sender.sendNow()
        assertFalse(phone.retry.isSet)
        phone.hears(5 * MIN)
        var asked = 0
        drive.onItsWay = { asked++; assertTrue(phone.retry.isSet) }
        drive.after = { if (it.isWrite && drive.writes.size == 1) phone.hears(6 * MIN) }
        phone.sender.sendNow()
        assertTrue(asked > 0)
        assertTrue(phone.retry.isSet) // for what was heard meanwhile
        phone.sender.sendNow()
        assertFalse(phone.retry.isSet)
    }

    @Test fun aLookAtBardDoesNotEndTheRetryForGood() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.refuse = { 503 }
        phone.sender.sendNow()
        phone.ownership.shown()
        phone.ownership.takeBack { null }
        assertFalse(phone.retry.isSet)
        phone.leaves()
        assertTrue(phone.retry.isSet)
    }

    @Test fun whatIsHandedOverUnsentIsRetriedInWhateverOrderBardLeaves() = runTest {
        for (leavesFirst in listOf(true, false)) {
            val phone = phone()
            phone.toScreens()
            if (leavesFirst) phone.leaves()
            phone.ownership.putHandoff(handoff(record()) { put("unsent", true) })
            assertEquals(leavesFirst, phone.retry.isSet)
            if (!leavesFirst) phone.leaves()
            assertTrue(phone.retry.isSet)
        }
        val asked = phone()
        asked.toScreens()
        asked.ownership.putHandoff(handoff(record()) { put("unsent", true).put("question", true) })
        asked.leaves()
        assertFalse(asked.retry.isSet)
    }

    @Test fun whatWaitsIsRetriedWhenThePageIsGone() = runTest {
        val phone = phone()
        phone.toScreens()
        phone.ownership.putHandoff(handoff(record()) { put("unsent", true) })
        phone.ownership.pageGone()
        assertTrue(phone.retry.isSet)
    }

    @Test fun sendsNothingWhileTheDiskCannotBeRead() = runTest {
        away().hears(5 * MIN)
        disk.unreadable = 1000
        val next = phone()
        assertEquals(Sent.Later, next.sender.sendNow())
        assertTrue(next.retry.isSet)
        assertTrue(drive.requests.isEmpty())
        disk.unreadable = 0
        assertEquals(Sent.Written, next.sender.sendNow())
        assertEquals(5 * MIN, drive.record!!.partOffsetMs)
    }

    /** What was being sent could not be stored, but the place itself was. */
    @Test fun aLostAnswerIsNoticedAlsoWhenOnlyThePlaceIsOnDisk() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        disk.full = true
        drive.after = { if (it.isWrite) throw NoAnswer() }
        phone.sender.sendNow()
        disk.full = false
        drive.after = {}
        val next = phone()
        assertNull(next.store.state.sending)
        assertEquals(Sent.Written, next.sender.sendNow())
        assertEquals(1, drive.writes.size)
    }

    /** The screens took it back before the answer, and handed it over as unsent. */
    @Test fun aLostAnswerIsNoticedAlsoOnceItIsInTheHandOff() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.after = { if (it.isWrite) throw NoAnswer() }
        phone.sender.sendNow()
        drive.after = {}
        phone.toScreens()
        val handed = phone.store.state.handoff!!
        phone.ownership.putHandoff(handed.copy(unsent = true))
        phone.leaves()
        phone.ownership.leaveDone()
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(1, drive.writes.size)
    }

    @Test fun timesInARecordThisBardDoesNotKnowAllOfCountToo() = runTest {
        val phone = away()
        val theirs = record("f3", device = "ipad", listenedAt = isoOf(NOON + HOUR))
        val other = JSONObject().put("bookPositionMs", 1).put("listenedAt", isoOf(NOON + 2 * HOUR))
        drive.put(JSONObject(theirs.toJson()).put("mood", "happy").put("pendingConflict", org.json.JSONArray().put(other)).toString())
        phone.hears(5 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        phone.hears(6 * MIN)
        assertEquals(isoOf(NOON + 2 * HOUR + 1), phone.store.state.kept!!.listenedAt)
    }

    @Test fun aRecordOfAnotherBookIsLeftAlone() = runTest {
        val phone = phone()
        phone.handOver(handoff(record(), drive.put(record().copy(bookId = "b2"))))
        phone.hears(5 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertTrue(drive.writes.isEmpty())
        assertEquals(phone.store.state, phone().store.state)
    }

    @Test fun triesLaterUntilItSucceeds() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        drive.refuse = { 503 }
        phone.sender.sendNow()
        assertTrue(phone.retry.isSet)
        drive.refuse = { null }
        phone.sender.sendNow()
        assertFalse(phone.retry.isSet)
        phone.hears(6 * MIN)
        drive.refuse = { 503 }
        phone.sender.sendNow()
        assertTrue(phone.retry.isSet)
        phone.ownership.shown()
        phone.ownership.takeBack { null }
        assertFalse(phone.retry.isSet)
    }

    @Test fun aPlaceThatIsNotOnDiskIsTriedAgainLater() = runTest {
        val phone = away()
        disk.full = true
        phone.clock.moreMs += MIN
        assertEquals(Saving.InMemory, phone.ownership.save(phone.heard("f2", MIN)))
        assertEquals(Sent.Later, phone.sender.sendNow())
        assertEquals(MIN, drive.record!!.partOffsetMs) // in Drive it is safe already
        assertTrue(phone.retry.isSet)
        disk.full = false
        assertEquals(Sent.Nothing, phone.sender.sendNow())
        assertFalse(phone.retry.isSet)
        assertEquals(phone.store.state, phone().store.state)
    }

    // ---- signed out

    /** Whoever signs in next has a Drive of their own, and it has no file for this book. */
    @Test fun nothingOfAnAccountThatSignedOutIsSent() = runTest {
        for (unreachable in listOf(false, true)) {
            val disk = TestDisk(folder.newFolder())
            val drive = MemoryDrive().also { if (unreachable) it.refuse = { 503 } }
            val phone = Phone(disk, TestClock { currentTime }, drive)
            phone.handOver(handoff(record(), null))
            phone.hears(5 * MIN)
            phone.retry.isSet = true
            phone.ownership.forget()
            assertTrue(phone.store.state.forgets)
            assertNotNull(phone.store.state.kept) // for the screens
            assertFalse(phone.retry.isSet)
            // On pause and stop, while playing, from the job, and in the process after this one.
            assertEquals(Sent.Nothing, phone.sender.sendNow())
            phone.clock.moreMs += HOUR
            assertEquals(Sent.Nothing, phone.sender.onPlayingTick())
            phone.ownership.pageGone()
            assertFalse(phone.retry.isSet)
            val later = Phone(disk, TestClock { currentTime }, drive)
            assertEquals(Sent.Nothing, later.sender.sendNow())
            assertFalse(later.retry.isSet || runAgain(Sent.Nothing, later.store.state))
            assertTrue(drive.requests.isEmpty())
        }
    }

    @Test fun signingOutStopsASendOnItsWay() = runTest {
        for (moment in listOf("before the look", "before the write")) {
            val drive = MemoryDrive()
            val phone = Phone(TestDisk(folder.newFolder()), TestClock { currentTime }, drive)
            phone.handOver(handoff(record(), null))
            phone.hears(5 * MIN)
            var asked = 0
            val at = if (moment == "before the look") 1 else 2
            drive.onItsWay = { if (++asked == at && !it.isWrite) phone.ownership.forget() }
            if (at == 2) repeat(3) { drive.put("{}", "progress/other$it.json") } // a second page to read
            assertEquals(moment, Sent.Nothing, phone.sender.sendNow())
            assertTrue(moment, drive.writes.isEmpty())
            assertFalse(moment, phone.retry.isSet)
            assertNotNull(moment, phone.store.state.kept)
        }
    }

    /** What is not on disk then is cleaned up at the next start, and not by a job. */
    @Test fun signingOutWithAFullDiskSetsNoRetry() = runTest {
        val phone = away()
        phone.hears(5 * MIN)
        disk.full = true
        runCatching { phone.ownership.forget() }
        assertEquals(Sent.Nothing, phone.sender.sendNow())
        assertFalse(phone.retry.isSet)
    }
}
