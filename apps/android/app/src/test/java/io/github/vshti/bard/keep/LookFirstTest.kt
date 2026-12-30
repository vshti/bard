package io.github.vshti.bard.keep

import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.NoAnswer
import io.github.vshti.bard.place.ConflictEntry
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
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

@OptIn(ExperimentalCoroutinesApi::class)
class LookFirstTest {
    @get:Rule val folder = TemporaryFolder()
    private val drive = MemoryDrive()
    private val disk by lazy { TestDisk(File(folder.root, "keep")) }

    private fun TestScope.phone() = Phone(disk, TestClock { currentTime }, drive)

    /** Drive has `record()`, 10 minutes into the first file three hours ago, and so has the phone. Bard is off screen. */
    private suspend fun TestScope.away(change: JSONObject.() -> Unit = {}): Phone {
        val version = drive.put(record())
        return phone().also { it.handOver(handoff(record(), version, change)) }
    }

    private fun Phone.hears(file: String, ms: Long) {
        clock.moreMs += MIN
        assertEquals(Saving.OnDisk, ownership.save(heard(file, ms)))
    }

    private fun theirs(file: String = "f3", ms: Long = 7 * MIN, atMs: Long = NOON - HOUR) = record(file, ms, isoOf(atMs), "ipad")
    private fun entry(r: ProgressRecord) =
        ConflictEntry(r.bookPositionMs, r.partFileId, r.partOffsetMs, r.deviceId, r.deviceName, r.listenedAt!!)

    private suspend fun Phone.looks() = look.lookFirst()
    private suspend fun Phone.moves(): Look.Move = looks().let { assertTrue("$it", it is Look.Move); it as Look.Move }

    // ---- when

    @Test fun looksAfterMoreThanAMinuteOfBoth() {
        fun state(change: JSONObject.() -> Unit = {}) = Stored(handoff(record(), "v1", change))
        fun looks(pausedFor: Long?, lookedFor: Long?, state: Stored? = state()) =
            looksFirst(state, NOON, pausedFor?.let { NOON - it }, lookedFor?.let { NOON - it })
        assertTrue(looks(60_001, null))
        assertFalse(looks(60_000, null))
        assertFalse(looks(0, null))
        assertTrue(looks(60_001, 60_001))
        assertFalse(looks(60_001, 60_000))
        assertFalse(looks(60_001, 0))
        // Nobody knows how long ago, or the date was set back.
        assertTrue(looks(null, null))
        assertTrue(looks(-1, -1))

        assertFalse(looks(HOUR, null, null))
        assertFalse(looks(HOUR, null, Stored()))
        assertFalse(looks(HOUR, null, state { put("question", true) }))
        assertFalse(looks(HOUR, null, state { getJSONObject("settings").put("followLastPosition", false) }))
        // No place at all: that is not a pause of a moment ago.
        assertTrue(looks(5, null, Stored(handoff())))
        assertFalse(looks(5, 5, Stored(handoff())))
    }

    // ---- newer listening

    @Test fun goesToNewerListeningAndKeepsWhatItLeft() = runTest {
        val phone = away()
        phone.hears("f1", 20 * MIN)
        val left = phone.store.state.kept!!
        val found = theirs(atMs = NOON + HOUR)
        val version = drive.put(found)
        assertEquals(Look.Move(entry(found), found, version), phone.looks())
        phone.store.state.run {
            assertEquals(Known(found, version, heard = false), known)
            assertNull(kept)
            assertEquals(left, moved!!.from)
            assertEquals("ipad" to 2 * HOUR + 7 * MIN, moved!!.deviceName to moved!!.toMs)
        }
        assertEquals(phone.store.state, phone().store.state)
        // That is no listening.
        assertEquals(Sent.Nothing, phone.sender.sendNow())
        phone.hears("f3", 8 * MIN)
        assertTrue(phone.store.state.kept!!.listenedAt > found.listenedAt!!)
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(version, drive.writes.single().over)
        assertEquals(8 * MIN, drive.record!!.partOffsetMs)
    }

    @Test fun thirtySecondsAwayIsTheSamePlace() = runTest {
        val phone = away()
        for (ms in listOf(-30_000L, 0, 30_000)) {
            drive.put(theirs("f1", 10 * MIN + ms))
            assertEquals(Look.Stay, phone.looks())
        }
        assertNull(phone.store.state.moved)
        for (ms in listOf(-30_001L, 30_001)) {
            val other = away()
            drive.put(theirs("f1", 10 * MIN + ms))
            assertEquals(10 * MIN + ms, other.moves().to.partOffsetMs)
        }
    }

    @Test fun staysWhenThisPhoneIsTheNewest() = runTest {
        val phone = away()
        for (atMs in listOf(NOON - 4 * HOUR, NOON - 3 * HOUR)) { // the second at the very same time
            drive.put(theirs(atMs = atMs))
            assertEquals(Look.Stay, phone.looks())
        }
        phone.hears("f2", 5 * MIN)
        drive.put(theirs())
        val before = phone.store.state
        assertEquals(Look.Stay, phone.looks())
        assertEquals(before, phone.store.state)
        // It is a collision all the same, for the engine.
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertEquals("ipad", drive.record!!.deviceId)
    }

    @Test fun staysWhenDriveHasWhatItHadOrNothing() = runTest {
        val phone = away()
        assertEquals(Look.Stay, phone.looks())
        drive.entries.clear()
        assertEquals(Look.Stay, phone.looks())
        assertFalse(phone.store.state.stopped)
        assertTrue(drive.requests.none { it.isWrite })
    }

    /** Reset elsewhere: Play begins the book anew. */
    @Test fun goesToTheStartWhenTheBookWasResetElsewhere() = runTest {
        val start = theirs().copy(partFileId = "", partOffsetMs = 0, bookPositionMs = 0)
        val phone = away()
        drive.put(start)
        assertEquals(0L, phone.moves().to.bookPositionMs)
    }

    /** What is heard from here on is later than all it has read (R17). */
    @Test fun remembersTheTimesItRead() = runTest {
        val phone = away()
        phone.hears("f1", 10 * MIN + 5_000)
        drive.put(theirs("f1", 10 * MIN, NOON + HOUR))
        assertEquals(Look.Stay, phone.looks())
        phone.hears("f1", 11 * MIN)
        assertEquals(isoOf(NOON + HOUR + 1), phone.store.state.kept!!.listenedAt)
    }

    // ---- a second move (R22)

    /** Followed the iPad to the third file, heard on there, and could not send that. */
    private suspend fun Phone.heardOnAfterAMove(): KeptPlace {
        clock.moreMs += MIN
        drive.put(theirs(atMs = clock.nowMs()))
        moves()
        hears("f3", 40 * MIN)
        return store.state.kept!!
    }

    @Test fun aSecondMoveNeverDropsUnsentListening() = runTest {
        val phone = away()
        phone.hears("f1", 20 * MIN)
        val from = phone.store.state.kept!!
        val kept = phone.heardOnAfterAMove()
        drive.put(theirs("f2", 3 * MIN, NOON + HOUR))
        val before = phone.store.state
        assertEquals(Look.Leave, phone.looks())
        for (state in listOf(phone.store.state, phone().store.state)) {
            assertEquals(kept, state.kept)
            assertEquals(from, state.moved!!.from)
            assertEquals(before.known, state.known)
            assertTrue(state.stopped)
        }
        // It plays on from here, and nothing goes over the iPad's.
        phone.hears("f3", 41 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertEquals("ipad", drive.record!!.deviceId)
        assertTrue(drive.writes.isEmpty())
        // The screens get all of it, on the version that is no longer Drive's.
        phone.ownership.shown()
        phone.ownership.takeBack { null }.place!!.run {
            assertEquals(from, moved!!.from)
            assertEquals(41 * MIN to known!!.version, this.kept!!.run { partOffsetMs to base })
            assertNotEquals(drive.entry!!.version, this.kept!!.base)
        }
    }

    @Test fun withoutAPlaceBeforeTheFirstMoveTheSecondOneKeepsWhatWasHeard() = runTest {
        val phone = phone().also { it.handOver(handoff()) }
        val kept = phone.heardOnAfterAMove()
        assertNull(phone.store.state.moved!!.from)
        drive.put(theirs("f2", 3 * MIN, NOON + HOUR))
        phone.moves()
        assertEquals(kept, phone.store.state.moved!!.from)
        // And from then on that one counts.
        phone.hears("f2", 4 * MIN)
        val last = phone.store.state.kept
        drive.put(theirs("f1", 30 * MIN, NOON + 3 * HOUR))
        assertEquals(Look.Leave, phone.looks())
        assertEquals(kept to last, phone.store.state.run { moved!!.from to this.kept })
    }

    /** In Drive it is safe, so the look goes on as before. */
    @Test fun onceSentASecondMoveIsFree() = runTest {
        for (record in listOf(record(), null)) {
            disk.dir.deleteRecursively()
            drive.entries.clear()
            val phone = phone().also { it.handOver(handoff(record, record?.let(drive::put))) }
            phone.heardOnAfterAMove()
            assertEquals(Sent.Written, phone.sender.sendNow())
            drive.put(theirs("f2", 3 * MIN, NOON + HOUR))
            phone.moves()
            assertEquals(if (record == null) "f3" else "f1", phone.store.state.moved!!.from!!.partFileId)
        }
    }

    // ---- an unsettled conflict

    @Test fun goesToTheNewestPlaceOfAConflict() = runTest {
        val phone = away()
        val newest = entry(theirs("f2", 3 * MIN, NOON - MIN))
        val found = theirs(atMs = NOON - 2 * HOUR).copy(pendingConflict = listOf(newest, entry(record())), speed = 1.5)
        val version = drive.put(found)
        assertEquals(Look.Move(newest, found, version), phone.looks())
        for (state in listOf(phone.store.state, phone().store.state)) {
            assertEquals("f2" to 3 * MIN, state.place!!.run { partFileId to partOffsetMs })
            assertEquals(NOON - MIN, state.lastHeardMs)
            assertEquals(1.5, state.speed!!, 0.0)
        }
        phone.hears("f2", 4 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertTrue(drive.writes.isEmpty())
        assertEquals(Look.Stay, phone.looks())
    }

    @Test fun ownUnsentListeningCountsInAConflict() = runTest {
        for (near in listOf(false, true)) {
            val phone = away()
            phone.hears("f2", if (near) 3 * MIN + 10_000 else 30 * MIN) // after noon
            drive.put(theirs(atMs = NOON - 2 * HOUR).copy(pendingConflict = listOf(entry(theirs("f2", 3 * MIN)), entry(record()))))
            assertEquals(Look.Stay, phone.looks())
            assertNotNull(phone.store.state.kept)
        }
    }

    @Test fun aMoveGoesOnOnceTheConflictIsSettledElsewhere() = runTest {
        val phone = away()
        drive.put(theirs().copy(pendingConflict = listOf(entry(record()))))
        phone.moves()
        drive.put(theirs("f2", 3 * MIN, NOON - MIN))
        assertEquals("f2", phone.moves().to.partFileId)
        // Undo still goes to where the listener was before the first one.
        assertEquals("f1", phone.store.state.moved!!.from!!.partFileId)
    }

    /** The phone was last given the iPad's place, and the conflict holds only older ones. */
    @Test fun neverGoesBackToAnOlderPlace() = runTest {
        val phone = phone()
        val given = theirs("f2", 3 * MIN, NOON - MIN)
        phone.handOver(handoff(given, drive.put(given)))
        drive.put(theirs().copy(pendingConflict = listOf(entry(record()))))
        assertEquals(Look.Stay, phone.looks())
    }

    // ---- this same device (R21)

    @Test fun aLaterRecordOfThisSameDeviceCounts() = runTest {
        val phone = away()
        drive.put(record("f2", 2 * MIN, isoOf(NOON - 4 * HOUR)))
        assertEquals(Look.Stay, phone.looks())
        val later = record("f2", 2 * MIN, isoOf(NOON - HOUR))
        val version = drive.put(later)
        phone.moves()
        assertEquals(Known(later, version, heard = false), phone.store.state.known)
        assertEquals("f1", phone.store.state.moved!!.from!!.partFileId)
    }

    @Test fun aLaterPlaceOfThisDeviceInAConflictCountsToo() = runTest {
        val phone = away()
        val mine = entry(record("f2", 2 * MIN, isoOf(NOON - MIN)))
        drive.put(theirs().copy(pendingConflict = listOf(mine)))
        assertEquals(mine, phone.moves().to)
    }

    /** The answer to its own write got lost, and the place went on. */
    @Test fun itsOwnEarlierWriteIsNothingNew() = runTest {
        val phone = away()
        phone.hears("f2", 5 * MIN)
        drive.after = { if (it.isWrite) throw io.github.vshti.bard.drive.NoAnswer() }
        assertEquals(Sent.Later, phone.sender.sendNow())
        assertEquals(Look.Stay, phone.looks())
        phone.hears("f2", 6 * MIN)
        assertEquals(Look.Stay, phone.looks())
        drive.after = {}
        assertEquals(Sent.Written, phone.sender.sendNow())
        assertEquals(6 * MIN, drive.record!!.partOffsetMs)
    }

    // ---- what only the screens can settle

    private suspend fun TestScope.leaves(text: String) {
        disk.dir.deleteRecursively()
        val phone = away()
        phone.hears("f2", 5 * MIN)
        val kept = phone.store.state.kept
        val requests = { drive.requests.size }
        drive.put(text)
        assertEquals(Look.Leave, phone.looks())
        phone.store.state.run {
            assertTrue(stopped)
            assertNull(moved)
            assertNull(known)
            assertEquals(kept, this.kept)
        }
        // Not even once that is gone from Drive.
        drive.entries.clear()
        val asked = requests()
        phone.hears("f2", 6 * MIN)
        assertEquals(Sent.Kept, phone().sender.sendNow())
        assertEquals(asked, requests())
        // The screens get the place with the version it was heard on, so they find the other one.
        phone.ownership.shown()
        val back = phone.ownership.takeBack { null }.place!!
        assertEquals(kept!!.base, back.kept!!.base)
        assertEquals(6 * MIN, back.kept!!.partOffsetMs)
    }

    @Test fun aPlaceInAFileItWasNotGivenIsLeftToTheScreens() = runTest { leaves(theirs("f9", atMs = NOON + HOUR).toJson()) }

    @Test fun aRecordItDoesNotFullyKnowIsLeftToTheScreens() = runTest {
        val json = { JSONObject(theirs("f3", atMs = NOON + HOUR).toJson()) }
        for (text in listOf(
            json().put("mood", "good").toString(), json().put("schemaVersion", 2).toString(), "{", "[]",
            json().put("bookId", "b2").toString(),
            json().apply { remove("partOffsetMs") }.toString(), json().apply { remove("partFileId") }.toString(),
        )) leaves(text)
    }

    @Test fun anOlderPlaceInAnUnknownFileChangesNothing() = runTest {
        val phone = away()
        drive.put(theirs("f9", atMs = NOON - 4 * HOUR))
        assertEquals(Look.Stay, phone.looks())
        assertFalse(phone.store.state.stopped)
    }

    @Test fun theNextHandOffEndsIt() = runTest {
        val phone = away()
        val version = drive.put(theirs("f9"))
        assertEquals(Look.Leave, phone.looks())
        phone.handOver(handoff(theirs("f9"), version))
        phone.hears("f2", 5 * MIN)
        assertEquals(Sent.Written, phone.sender.sendNow())
    }

    /** As it stands: nothing is sent after a collision, also not from the place it moved to. */
    @Test fun afterACollisionAMoveSendsNothing() = runTest {
        val phone = away()
        phone.hears("f1", 20 * MIN)
        drive.put(theirs(atMs = NOON + HOUR))
        assertEquals(Sent.Kept, phone.sender.sendNow())
        phone.moves()
        phone.hears("f3", 8 * MIN)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertTrue(drive.writes.isEmpty())
        assertEquals(20 * MIN, phone.store.state.moved!!.from!!.partOffsetMs)
    }

    // ---- without a record

    @Test fun withoutARecordAnyPlaceInDriveCounts() = runTest {
        for (found in listOf(theirs(), record("f2"), theirs().copy(listenedAt = "yesterday"))) {
            val phone = phone().also { it.handOver(handoff()) }
            drive.put(found)
            assertEquals(found.partFileId, phone.moves().to.partFileId)
            assertNull(phone.store.state.moved!!.from)
        }
    }

    @Test fun aBookThatWasOnlyMarkedHasNoPlace() = runTest {
        val marked = theirs("f1", 0, 0).copy(partFileId = "", bookPositionMs = 0)
        for (phone in listOf(phone().also { it.handOver(handoff()) }, away())) {
            drive.put(marked)
            assertEquals(Look.Stay, phone.looks())
        }
    }

    // ---- a chosen place

    private suspend fun TestScope.chose(record: ProgressRecord?): Phone {
        disk.dir.deleteRecursively()
        val version = record?.let(drive::put)
        val phone = phone()
        phone.handOver(handoff(record, version) { put("goTo", goTo(1, "f2", 5 * MIN)).put("latestAt", isoOf(NOON - 2 * HOUR)) })
        phone.store.followGoTo()
        return phone
    }

    @Test fun listeningAfterTheChoiceCounts() = runTest {
        val phone = chose(record("f2", 5 * MIN, isoOf(NOON - 2 * HOUR)))
        drive.put(theirs(atMs = NOON - 2 * HOUR - 1))
        assertEquals(Look.Stay, phone.looks())
        drive.put(theirs(atMs = NOON - 2 * HOUR + 1))
        phone.moves()
        assertEquals("f2", phone.store.state.moved!!.from!!.partFileId)
        assertFalse(phone.store.state.followed)
    }

    /** The record is of before the choice, so nobody knows whether the iPad was before or after it. */
    @Test fun aChoiceWithoutATimeIsNotLeftForAnother() = runTest {
        for (record in listOf(record(), null)) {
            val phone = chose(record)
            drive.put(theirs(atMs = NOON - 2 * HOUR))
            assertEquals(Look.Stay, phone.looks())
            drive.put(theirs(atMs = NOON - 2 * HOUR + 1))
            assertEquals(Look.Leave, phone.looks())
            assertEquals("f2", phone.store.state.place!!.partFileId)
        }
    }

    @Test fun nearTheChosenPlaceThereIsNothingToSettle() = runTest {
        val phone = chose(record())
        drive.put(theirs("f2", 5 * MIN + 30_000, NOON - HOUR))
        assertEquals(Look.Stay, phone.looks())
        assertFalse(phone.store.state.stopped)
    }

    /** Then the place has a time again. */
    @Test fun afterListeningFromTheChoiceTheTimesDecide() = runTest {
        val phone = chose(record())
        phone.hears("f2", 30 * MIN)
        drive.put(theirs(atMs = NOON + HOUR))
        phone.moves()
        assertEquals(30 * MIN, phone.store.state.moved!!.from!!.partOffsetMs)
    }

    // ---- no answer, or too late

    @Test fun withoutAnAnswerNothingChanges() = runTest {
        val phone = away()
        phone.hears("f2", 5 * MIN)
        val before = phone.store.state
        drive.put(theirs(atMs = NOON + HOUR))
        drive.refuse = { 503 }
        assertEquals(Look.NoAnswer, phone.looks())
        drive.refuse = { 401 }
        assertEquals(Look.NoAnswer, phone.looks())
        drive.refuse = { null }
        drive.token = "t2"
        phone.google.fails = true
        assertEquals(Look.NoAnswer, phone.looks())
        assertEquals(before, phone.store.state)
    }

    /** Whatever Drive says, in whatever moment the look ends. */
    @Test fun anAnswerAfterTheEndChangesNothing() = runTest {
        for (text in listOf(theirs(atMs = NOON + HOUR).toJson(), theirs("f9", atMs = NOON + HOUR).toJson(), "{", theirs("f2", 5 * MIN, NOON + HOUR).toJson())) {
            for (endsAtMs in 0L..29) {
                val phone = away()
                phone.hears("f2", 5 * MIN)
                val before = phone.store.state
                val version = drive.put(text)
                val turn = LookTurn()
                val look = async { phone.look.lookFirst(turn) }
                delay(endsAtMs)
                assertEquals(Look.NoAnswer, turn.end())
                assertEquals(Look.NoAnswer, look.await())
                assertEquals(before, phone.store.state)
                assertEquals(before, phone().store.state)
                phone.hears("f2", 6 * MIN)
                assertEquals(Sent.Kept, phone.sender.sendNow())
                assertEquals(version, drive.entry!!.version)
            }
        }
        assertTrue(drive.writes.isEmpty())
    }

    @Test fun whatTheEndFindsDecidedStands() = runTest {
        val phone = away()
        drive.put(theirs())
        val turn = LookTurn()
        val look = phone.look.lookFirst(turn)
        assertTrue(look is Look.Move)
        assertEquals(look, turn.end())
        assertEquals(look, turn.end())
    }

    // ---- called off just when it had moved

    @Test fun aMoveCanBeUndoneAsIfItHadNotBeen() = runTest {
        val phone = away()
        phone.hears("f1", 20 * MIN)
        val before = phone.store.state
        val version = drive.put(theirs(atMs = NOON + HOUR))
        val turn = LookTurn()
        phone.look.lookFirst(turn)
        phone.look.undo(turn)
        assertEquals(before, phone.store.state.copy(latest = before.latest))
        assertEquals(NOON + HOUR, phone.store.state.latest["b1"]) // it has read that all the same
        assertEquals(phone.store.state, phone().store.state)
        // Sought from the old place: the other device's stays in Drive, and both reach the engine.
        phone.clock.moreMs += MIN
        phone.ownership.seek(phone.heard("f1", 21 * MIN))
        assertEquals(before.base, phone.store.state.kept!!.base)
        assertEquals(Sent.Kept, phone.sender.sendNow())
        assertEquals(version, drive.entry!!.version)
    }

    /** Else the player would stay at a place that the listener's pause had called off. */
    @Test fun aSettingOfThePhoneMeanwhileKeepsNoMoveAlive() = runTest {
        val phone = away()
        phone.hears("f1", 20 * MIN)
        val before = phone.store.state
        drive.put(theirs(atMs = NOON + HOUR))
        val turn = LookTurn()
        phone.look.lookFirst(turn)
        val setting = PhoneSettings(resumeAfterCall = false, pauseOnUnplug = true)
        assertTrue(phone.store.setPhone(setting))
        phone.look.undo(turn)
        assertEquals(before.copy(phone = setting), phone.store.state.copy(latest = before.latest))
    }

    /** The iPad writes, a look finds that and moves, and a pause calls the move off, all in one moment. */
    private suspend fun Phone.movesAndIsCalledOff(files: AppFiles): String {
        val hooks = drive.takesMs to drive.after
        drive.takesMs = 0
        drive.after = {}
        val version = drive.put(theirs(atMs = NOON + HOUR))
        val turn = LookTurn()
        val look = LookFirst(store, files, ownership)
        assertTrue(look.lookFirst(turn) is Look.Move)
        look.undo(turn)
        drive.takesMs = hooks.first
        drive.after = hooks.second
        return version
    }

    /** [atMs]: null is when Drive has just answered the last question before the write. */
    private suspend fun TestScope.calledOffDuringASend(handedOver: Boolean, atMs: Long?, then: suspend Phone.(before: Stored, version: String) -> Unit) {
        disk.dir.deleteRecursively()
        drive.entries.clear()
        drive.writes.clear()
        val phone = away { put("unsent", handedOver) }
        if (!handedOver) phone.hears("f2", 5 * MIN)
        val before = phone.store.state
        // The look has its own way to Drive, so that it can overtake the send.
        val files = phone().files
        phone.google.takesMs = 5
        var version = ""
        if (atMs == null) drive.after = {
            if ("fields=id,modifiedTime" in it.url && !it.isWrite) {
                drive.after = {}
                version = phone.movesAndIsCalledOff(files)
            }
        }
        drive.requests.clear()
        val send = async { phone.sender.sendNow() }
        if (atMs != null) {
            delay(atMs)
            // Once the request is on its way nothing can hold it back.
            val isOnItsWay = drive.requests.any { it.isWrite }
            if (!isOnItsWay) version = phone.movesAndIsCalledOff(files)
            send.await()
            if (isOnItsWay) return
        }
        send.await()
        try {
            phone.then(before, version)
        } catch (e: Throwable) {
            throw AssertionError("handed over: $handedOver, at $atMs: ${e.message}", e)
        }
    }
    private val momentsOfASend = (0L..50).toList() + null

    /** The send must not go over what the look has read, and what it held is not lost. */
    @Test fun afterAMoveThatWasCalledOffNoSendGoesOverIt() = runTest {
        for (handedOver in listOf(false, true)) for (at in momentsOfASend) calledOffDuringASend(handedOver, at) { before, version ->
            assertEquals(version, drive.entry!!.version)
            assertEquals(before.kept, store.state.kept)
            assertTrue(store.state.hasUnsent)
            assertTrue(retry.isSet || store.state.stopped)
            // The next attempt meets the iPad's place. What was heard goes to the engine, on the version it was heard on.
            assertEquals(Sent.Kept, sender.sendNow())
            assertEquals(version, drive.entry!!.version)
            assertTrue(drive.writes.isEmpty())
            ownership.shown()
            ownership.takeBack { null }.place!!.run {
                assertEquals(before.kept, kept)
                assertNull(known)
                assertNull(moved)
            }
        }
    }

    /** The write was on its way when all that happened, so it is in Drive, and native knows its own again. */
    @Test fun aWriteBeforeAMoveThatWasCalledOffIsKnownAgain() = runTest {
        for (answers in listOf(true, false)) {
            disk.dir.deleteRecursively()
            drive.entries.clear()
            val phone = away()
            phone.hears("f2", 5 * MIN)
            drive.before = {
                if (it.isWrite) {
                    drive.before = {}
                    phone.movesAndIsCalledOff(phone().files)
                }
            }
            drive.after = { if (it.isWrite && !answers) throw NoAnswer() }
            assertEquals(if (answers) Sent.Written else Sent.Later, phone.sender.sendNow())
            drive.after = {}
            phone.hears("f2", 6 * MIN)
            assertEquals(Sent.Written, phone.sender.sendNow())
            assertEquals(6 * MIN, drive.record!!.partOffsetMs)
        }
    }

    /** The screens look themselves then. */
    @Test fun whileTheScreensAreGivenThePlaceItDoesNotMove() = runTest {
        val phone = away()
        drive.put(theirs())
        phone.ownership.shown()
        phone.ownership.takeBack { null }
        assertEquals(Look.NoAnswer, phone.looks())
        assertNull(phone.store.state.moved)
    }

    /** As if the iPad had not written after all: nothing keeps back what the send held. */
    @Test fun whatASendHeldIsStillSentLater() = runTest {
        for (handedOver in listOf(false, true)) for (at in momentsOfASend) calledOffDuringASend(handedOver, at) { before, _ ->
            if (store.state.stopped) return@calledOffDuringASend // it had read the iPad's place itself
            assertTrue(store.state.hasToSend)
            drive.entry!!.version = before.base!!
            drive.entry!!.text = before.handoff!!.record!!.json.toString()
            assertEquals(Sent.Written, sender.sendNow())
            assertEquals(before.place!!.partOffsetMs, drive.record!!.partOffsetMs)
            assertFalse(store.state.hasUnsent)
        }
    }

    @Test fun nothingIsUndoneOnceSomethingCameOnTop() = runTest {
        for (onTop in listOf<suspend (Phone) -> Unit>(
            { it.hears("f3", 8 * MIN) },
            { it.ownership.shown(); it.ownership.takeBack { null } },
        )) {
            val phone = away()
            drive.put(theirs())
            val turn = LookTurn()
            phone.look.lookFirst(turn)
            onTop(phone)
            val state = phone.store.state
            phone.look.undo(turn)
            assertEquals(state, phone.store.state)
        }
        val phone = away()
        val turn = LookTurn()
        assertEquals(Look.Stay, phone.look.lookFirst(turn))
        val state = phone.store.state
        phone.look.undo(turn)
        assertEquals(state, phone.store.state)
    }

    /** A send reads a later time just between the two. */
    @Test fun aTimeReadMeanwhileDoesNotKeepTheMove() = runTest {
        val phone = away()
        drive.put(theirs())
        val turn = LookTurn()
        phone.look.lookFirst(turn)
        phone.store.saw(listOf(NOON + HOUR))
        phone.look.undo(turn)
        assertEquals("f1", phone.store.state.place!!.partFileId)
        assertEquals(NOON + HOUR, phone.store.state.latest["b1"])
    }

    // ---- beside others

    @Test fun doesNothingOnceTheScreensOwnThePlace() = runTest {
        val phone = away()
        drive.put(theirs())
        drive.before = {
            drive.before = {}
            phone.toScreens()
        }
        val look = async { phone.looks() }
        assertEquals(Look.NoAnswer, look.await())
        assertNull(phone.store.state.moved)
        assertNull(phone.store.state.known)
    }

    /** The screens came and went while Drive was asked, and left another place with the same version. */
    @Test fun anAnswerForAnEarlierHandOffChangesNothing() = runTest {
        val phone = away()
        val base = phone.store.state.base
        drive.put(theirs())
        drive.before = {
            drive.before = {}
            phone.handOver(handoff(record("f2", 5 * MIN, isoOf(NOON - 2 * HOUR)), base))
        }
        assertEquals(Look.NoAnswer, phone.looks())
        assertEquals("f2", phone.store.state.place!!.partFileId)
        assertNull(phone.store.state.moved)
    }

    /** Its own write arrives while the look reads: what it read can be from before that. */
    @Test fun readsAgainWhenSomethingWasSentMeanwhile() = runTest {
        val phone = away()
        phone.hears("f2", 5 * MIN)
        var sends = true
        drive.after = {
            if ("alt=media" !in it.url && "spaces" !in it.url && !it.isWrite && sends) {
                sends = false
                assertEquals(Sent.Written, phone.sender.sendNow())
                drive.put(theirs(atMs = NOON + HOUR))
            }
        }
        phone.moves()
        assertEquals(drive.entry!!.version, phone.store.state.known!!.version)
        assertEquals(5 * MIN, phone.store.state.moved!!.from!!.partOffsetMs)
    }

    /** The place was about to be written when the look found something newer: it must not go over that. */
    @Test fun aWriteOnItsWayIsHeldBack() = runTest {
        for (file in listOf("f3", "f9")) {
            disk.dir.deleteRecursively()
            drive.token = "t1"
            val phone = away()
            phone.hears("f2", 5 * MIN)
            var version = ""
            drive.before = {
                if (it.isWrite) {
                    drive.before = {}
                    drive.token = "t2" // so it is refused, and would be sent again
                    version = drive.put(theirs(file, atMs = NOON + HOUR))
                    val look = phone.looks()
                    assertTrue("$look", if (file == "f3") look is Look.Move else look == Look.Leave)
                }
            }
            assertEquals(Sent.Nothing, phone.sender.sendNow())
            assertEquals(version, drive.entry!!.version)
            phone.google.cached = drive.token
        }
        assertTrue(drive.writes.isEmpty())
    }
}
