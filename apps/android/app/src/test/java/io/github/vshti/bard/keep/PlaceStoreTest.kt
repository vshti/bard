package io.github.vshti.bard.keep

import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PlaceStoreTest {
    @get:Rule val folder = TemporaryFolder()
    private val disk by lazy { TestDisk(File(folder.root, "keep")) }
    private val clock = TestClock()

    /** What the process after this one finds. */
    private fun store() = PlaceStore(disk.open(), clock)
    private fun with(record: ProgressRecord? = record(), base: String? = "v1", change: JSONObject.() -> Unit = {}) =
        store().also { assertTrue(it.handOff(handoff(record, base, change))) }

    @Test fun startsWithNothing() {
        assertEquals(Stored(), store().state)
        assertEquals(Saving.OtherBook, store().save(heard("f1", 0)))
    }

    @Test fun aSavedPlaceIsThereAfterARestart() {
        with().save(heard("f2", 20 * MIN))
        val kept = store().state.kept!!
        assertEquals(KeptPlace("f2", 20 * MIN, HOUR + 20 * MIN, 1.0, false, isoOf(NOON), "v1"), kept)
    }

    @Test fun everythingIsThereAfterARestart() {
        val store = with { put("goTo", goTo(4)) }
        store.settleGoTo()
        store.save(heard("f1", 30 * MIN))
        store.move(record("f3", device = "ipad"), "v2", record("f3"), "iPad")
        store.sending(Sending(record("f2"), heard = true))
        store.stop()
        store.nextId()
        val state = store.state
        assertNotNull(state.moved!!.from)
        assertEquals(state, store().state)
        store.accept(1)
        assertEquals(store.state, store().state)
        assertEquals(1, store().state.acceptedId)
    }

    @Test fun savesOnlyTheBookThatWasHandedOver() {
        val store = with()
        assertEquals(Saving.OtherBook, store.save(HeardPlace(listOf("x1"), 0, 5, 1.0)))
        assertEquals(Saving.OtherBook, store.save(HeardPlace(listOf("f1", "f2"), 0, 5, 1.0)))
        assertEquals(Saving.OtherBook, store.save(HeardPlace(PARTS, 3, 5, 1.0)))
        assertNull(store.state.kept)
    }

    @Test fun theTimeInTheBookStaysInsideTheFile() {
        val store = with()
        store.save(heard("f1", HOUR + 5 * MIN))
        assertEquals(HOUR + 5 * MIN, store.state.kept!!.partOffsetMs)
        assertEquals(HOUR - 1, store.state.kept!!.bookPositionMs)
    }

    // ---- only what was listened to, and when

    @Test fun aPlaceNobodyLeftIsNotListenedToAgain() {
        val store = with()
        store.save(heard("f1", 10 * MIN)) // where the record is
        assertNull(store.state.kept)
        store.save(heard("f1", 11 * MIN))
        clock.moreMs += HOUR
        store.save(heard("f1", 11 * MIN).copy(speed = 1.5)) // paused since, and stopped now
        assertEquals(isoOf(NOON), store.state.kept!!.listenedAt)
        assertEquals(1.5, store.state.kept!!.speed, 0.0)
    }

    @Test fun theStartIsNoPlaceUntilSomethingIsHeard() {
        val store = with(record = null, base = null)
        store.save(heard("f1", 0))
        assertNull(store.state.kept)
        store.save(heard("f1", 1))
        assertNotNull(store.state.kept)
    }

    @Test fun theEndCountsAlsoWhereThePlaceWasSavedAlready() {
        val store = with()
        store.save(heard("f3", HOUR))
        store.save(heard("f3", HOUR, finished = true))
        assertTrue(store.state.kept!!.finished)
    }

    @Test fun aFinishedBookStaysFinished() {
        val store = with(record(finished = true))
        store.save(heard("f1", 11 * MIN))
        store.save(heard("f1", 12 * MIN))
        assertTrue(store.state.kept!!.finished)
    }

    @Test fun everyTimeIsLaterThanAllKnownOnes() {
        val ahead = NOON + 5 * HOUR
        val store = with { put("latestAt", isoOf(ahead)) }
        store.save(heard("f1", 11 * MIN))
        assertEquals(isoOf(ahead + 1), store.state.kept!!.listenedAt)
        clock.dateMs -= 24 * HOUR
        store.save(heard("f1", 12 * MIN))
        assertEquals(isoOf(ahead + 2), store.state.kept!!.listenedAt)
        store.saw(record(listenedAt = isoOf(ahead + MIN), device = "ipad"))
        val again = store()
        again.save(heard("f1", 13 * MIN))
        assertEquals(isoOf(ahead + MIN + 1), again.state.kept!!.listenedAt)
    }

    @Test fun theLatestTimeIsPerBookAndOutlivesAnotherBook() {
        val ahead = NOON + 5 * HOUR
        val store = with { put("latestAt", isoOf(ahead)) }
        store.handOff(handoff { getJSONObject("book").put("id", "b2") })
        store.save(heard("f1", MIN))
        assertEquals(isoOf(NOON), store.state.kept!!.listenedAt)
        store.accept(store.nextId())
        store.handOff(handoff())
        store.save(heard("f1", MIN))
        assertEquals(isoOf(ahead + 1), store.state.kept!!.listenedAt)
    }

    @Test fun aTimeInsideAConflictCountsToo() {
        val conflict = JSONObject(record().toJson()).put(
            "pendingConflict",
            org.json.JSONArray().put(JSONObject().put("bookPositionMs", 1).put("partFileId", "f1").put("partOffsetMs", 1)
                .put("deviceId", "x").put("deviceName", "x").put("listenedAt", isoOf(NOON + HOUR))),
        )
        val store = store().also { it.handOff(handoffOf(handoffJson(conflict, "v1"))) }
        store.save(heard("f1", 11 * MIN))
        assertEquals(isoOf(NOON + HOUR + 1), store.state.kept!!.listenedAt)
    }

    // ---- a chosen place

    @Test fun aChosenPlaceIsFollowedOnce() {
        val store = with { put("goTo", goTo(4)) }
        assertEquals("f3", store.state.goTo!!.partFileId)
        assertEquals(Saving.GoToFirst, store.save(heard("f1", 11 * MIN)))
        assertTrue(store.settleGoTo())
        assertNull(store.state.goTo)
        assertNull(store().state.goTo)
        store.handOff(handoff { put("goTo", goTo(4)) })
        assertNull(store.state.goTo)
        store.handOff(handoff { put("goTo", goTo(5)) })
        assertNotNull(store.state.goTo)
    }

    @Test fun anotherHandOffMakesTheChosenPlaceVoid() {
        val store = with { put("goTo", goTo(4)) }
        store.handOff(handoff { put("goTo", goTo(4)) })
        assertNotNull(store.state.goTo)
        store.handOff(handoff())
        store.handOff(handoff { put("goTo", goTo(4)) })
        assertNull(store.state.goTo)
        assertEquals(4, store.state.done)
    }

    // ---- moves

    @Test fun aMoveKeepsWhatWasLeft() {
        val store = with()
        store.save(heard("f1", 11 * MIN))
        val left = store.state.kept
        assertTrue(store.move(record("f3", device = "ipad"), "v2", record("f3", 7 * MIN), "iPad"))
        val state = store.state
        assertNull(state.kept)
        assertEquals(Known(record("f3", device = "ipad"), "v2", heard = false), state.known)
        assertEquals(left, state.moved!!.from)
        assertEquals(2 * HOUR + 7 * MIN, state.moved!!.toMs)
        assertEquals("iPad", state.moved!!.deviceName)
        assertEquals(7 * MIN, state.place!!.partOffsetMs) // not the head of a record with several places
        store.save(heard("f3", 7 * MIN))
        assertNull(store.state.kept)
        store.save(heard("f3", 8 * MIN))
        assertEquals("v2", store.state.kept!!.base)
        assertEquals(8 * MIN, store.state.place!!.partOffsetMs)
    }

    @Test fun aSecondMoveKeepsTheFirstPlaceThatWasLeft() {
        val store = with()
        store.save(heard("f1", 11 * MIN))
        val left = store.state.kept
        store.move(record("f3", device = "ipad"), "v2", record("f3"), "iPad")
        store.save(heard("f3", 12 * MIN))
        store.move(record("f2", device = "pc"), "v3", record("f2"), "PC")
        assertEquals(left, store.state.moved!!.from)
        assertEquals("PC", store.state.moved!!.deviceName)
        assertEquals(HOUR + 10 * MIN, store.state.moved!!.toMs)
    }

    @Test fun aMoveFromAPlaceThatWasSentOrHandedOverCanBeUndoneToo() {
        val store = with()
        store.move(record("f3", device = "ipad"), "v2", record("f3"), "iPad")
        assertEquals("f1", store.state.moved!!.from!!.partFileId)
        assertEquals("v1", store.state.moved!!.from!!.base)
    }

    /** The screens would refuse the whole move. */
    @Test fun aBookThatWasOnlyMarkedHasNoPlaceToGoBackTo() {
        val marked = record("f1", 0, isoOf(0)).copy(partFileId = "", bookPositionMs = 0)
        for (record in listOf(marked, null)) {
            val store = with(record)
            store.move(record("f3", device = "ipad"), "v2", record("f3"), "iPad")
            assertNull(store.state.moved!!.from)
        }
    }

    // ---- the disk

    @Test fun aFullDiskKeepsThePlaceInMemoryAndTriesAgain() {
        val store = with()
        disk.full = true
        assertEquals(Saving.InMemory, store.save(heard("f1", 11 * MIN)))
        assertEquals(11 * MIN, store.state.kept!!.partOffsetMs)
        assertFalse(store.flush())
        assertNull(store().state.kept)
        disk.full = false
        assertTrue(store.flush())
        assertEquals(store.state, store().state)
    }

    @Test fun aPlaceThatIsNotOnDiskIsNotSaidToBeWhenItIsSavedAgain() {
        val store = with()
        disk.full = true
        store.save(heard("f1", 11 * MIN))
        assertEquals(Saving.InMemory, store.save(heard("f1", 11 * MIN)))
        disk.full = false
        assertEquals(Saving.OnDisk, store.save(heard("f1", 11 * MIN)))
    }

    @Test fun aHalfWrittenFileIsIgnored() {
        with().save(heard("f1", 11 * MIN))
        File(disk.dir, "place.new").writeText("""{"v":1,"hand""")
        assertEquals(11 * MIN, store().state.kept!!.partOffsetMs)
    }

    @Test fun aFileThatCannotBeReadIsSetAsideAndDoesNotLockAnything() {
        val bad = listOf("", "{", "[]", """{"v":2}""", """{"v":1,"handoff":7}""", "\u0000\u0000")
        for (text in bad) {
            File(disk.dir, "place.json").also { disk.dir.mkdirs() }.writeText(text)
            val store = store()
            assertNull(store.state.handoff)
            store.handOff(handoff(record(), "v1"))
            assertEquals(Saving.OnDisk, store.save(heard("f1", 11 * MIN)))
            assertNotNull(store().state.kept)
        }
        val aside = disk.dir.listFiles()!!.filter { it.name.startsWith("unreadable") }.map { it.readText() }
        assertEquals(bad.toSet(), aside.toSet())
        assertEquals(bad.size, aside.size)
    }

    /** Windows doesn't rename an open file, so there it can't be moved away yet; elsewhere this is the test above. */
    @Test fun aFileThatCannotBeSetAsideYetIsNotReplaced() {
        val file = File(disk.dir, "place.json").also { disk.dir.mkdirs() }
        file.writeText("{")
        val store = java.io.RandomAccessFile(file, "r").use { store() }
        assertTrue(store.handOff(handoff(record(), "v1")))
        assertEquals(listOf("{"), disk.dir.listFiles()!!.filter { it.name.startsWith("unreadable") }.map { it.readText() })
    }

    /** What this Bard wrote it must read again, or all of it would be set aside. */
    @Test fun oddValuesFromDriveDoNotMakeTheFileUnreadable() {
        val store = store()
        store.handOff(handoff(record().copy(speed = 0.0, bookPositionMs = -1), "v1"))
        val odd = record("f2", device = "ipad").copy(speed = 40.0, partOffsetMs = -5, bookPositionMs = -5)
        assertTrue(store.move(odd, "v2", odd, "iPad"))
        assertEquals(store.state, store().state)
    }

    @Test fun idsStayNewWhenTheirFileCouldNotBeRead() {
        val before = with()
        val given = List(3) { before.nextId() }
        File(disk.dir, "place.json").writeText("{")
        assertFalse(store().nextId() in given)
    }

    @Test fun anAcceptedReturnIsAllOrNothingOnDisk() {
        val store = with()
        store.save(heard("f1", 11 * MIN))
        val before = store.state
        disk.full = true
        assertTrue(runCatching { store.accept(1) }.exceptionOrNull() is java.io.IOException)
        assertEquals(before, store.state)
        assertEquals(before, store().state)
    }
}
