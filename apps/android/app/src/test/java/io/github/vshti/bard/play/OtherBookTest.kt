@file:OptIn(ExperimentalCoroutinesApi::class)

package io.github.vshti.bard.play

import io.github.vshti.bard.keep.FolderTables
import io.github.vshti.bard.keep.HOUR
import io.github.vshti.bard.keep.Handoff
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.NOON
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.TABLE
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.keep.goTo
import io.github.vshti.bard.keep.handoff
import io.github.vshti.bard.keep.handoffJson
import io.github.vshti.bard.keep.isWrite
import io.github.vshti.bard.keep.narrated
import io.github.vshti.bard.keep.record
import io.github.vshti.bard.place.ProgressRecord
import io.github.vshti.bard.place.isoOf
import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private val OTHER = listOf("g1", "g2")

/** Native goes on with a book that was open before, without the page. */
class OtherBookTest {
    @get:Rule val folder = TemporaryFolder()
    private val disk by lazy { TestDisk(folder.root) }

    private fun second(ms: Long = 20 * MIN, atMs: Long = NOON - 2 * HOUR, device: String = "phone", finished: Boolean = false) =
        record("f1", ms, isoOf(atMs), device, finished).copy(bookId = "b2", partFileId = "g1", bookPositionMs = ms)

    private fun JSONObject.second() {
        getJSONObject("book").put("id", "b2").put("title", "The other one")
            .put("parts", JSONArray(OTHER.map { JSONObject().put("fileId", it).put("durationMs", HOUR) }))
    }
    private fun other(record: ProgressRecord?, base: String?, change: JSONObject.() -> Unit = {}): Handoff =
        handoff(record, base) { second(); change() }

    /** "b2" was open, then "b1", which plays for half a minute now. */
    private suspend fun Bard.playsAfter(record: ProgressRecord = second(), change: JSONObject.() -> Unit = {}) {
        val base = drive.put(record.toJson(), "progress/b2.json")
        opens()
        playback.putHandoff(other(record, base, change)).await()
        playback.putHandoff(handoff(record(), drive.put(record()))).await()
        leaves()
        session.play()
        pass(engine.opensInMs + 30_000)
        assertEquals(PlayState.Playing, state)
    }
    private fun TestScope.bard() = Bard(this, disk)
    private suspend fun Bard.goesOn(id: String = "b2"): Boolean {
        val done = scope.async { session.start(id) }
        pass(7_000)
        return done.await()
    }
    private fun Bard.place() = keep.state!!.run { kept ?: known?.record }!!.let { it.partFileId to it.partOffsetMs!! }

    @Test fun goesOnWhereTheListenerWasAndKeepsThePlaceOfTheFirst() = runTest {
        val bard = bard()
        bard.playsAfter()
        assertEquals(listOf("b1", "b2"), bard.playback.books.map { it.id })
        assertTrue(bard.goesOn())
        bard.pass(1_000)
        assertEquals(PlayState.Playing, bard.state)
        assertEquals("b2", bard.playback.shown!!.first.id)
        assertEquals(listOf("b2", "b1"), bard.playback.books.map { it.id })
        // Ten seconds before, as Play does after hours.
        assertTrue(bard.playback.shown!!.second.let { it.partIndex == 0 && it.offsetMs in 20 * MIN - 10_000..20 * MIN })
        // The first one is in Drive, where it stopped.
        assertTrue(bard.drive.record!!.partOffsetMs!! in 10 * MIN + 19_000..10 * MIN + 31_000)

        bard.session.pause()
        bard.now()
        assertEquals("g1", bard.place().first)
        // And back again.
        assertTrue(bard.goesOn("b1"))
        bard.pass(1_000)
        // It went on at once, and has played for as long as this test waits.
        assertEquals("b1", bard.playback.shown!!.first.id)
        assertTrue(bard.playback.shown!!.second.offsetMs - bard.drive.record!!.partOffsetMs!! in 0..8_000)
    }

    @Test fun theScreensGetThePlacesOfBoth() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.goesOn()
        bard.pass(20_000)
        bard.session.pause()
        bard.playback.shown().await()
        val given = bard.playback.takeBack().await()
        assertEquals("b2", given.place!!.bookId)
        val first = given.others.single()
        assertEquals("b1", first.bookId)
        assertTrue(first.known!!.heard && first.known.record.partFileId == "f1")
        assertNull(first.live)
        assertEquals("b1", given.toJson().getJSONArray("others").getJSONObject(0).getString("bookId"))
        assertNull(bard.playback.returned(given.id).await())
        // Once.
        assertTrue(bard.keep.state!!.shelf.none { it.hasPlaces })
        assertEquals(emptyList<Any>(), bard.keep.takeBack { null }.await().others)
        assertEquals(first.known.record.partOffsetMs, bard.keep.state!!.shelf.single().record!!.partOffsetMs)
    }

    @Test fun whatDriveNeverGotComesToTheScreensAlsoAfterARestart() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.drive.refuse = { 500 }
        val before = bard.drive.record!!
        assertTrue(bard.goesOn())
        bard.session.pause()
        bard.now()
        assertEquals(before, bard.drive.record)
        val next = Bard(this, disk, bard.drive)
        next.playback.shown().await()
        val first = next.playback.takeBack().await().others.single()
        assertTrue(first.kept!!.partOffsetMs in 10 * MIN + 19_000..10 * MIN + 31_000)
    }

    @Test fun takesTheLaterPlaceOfAnotherDevice() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.drive.put(second(40 * MIN, NOON - HOUR, device = "tablet").toJson(), "progress/b2.json")
        assertTrue(bard.goesOn())
        bard.pass(1_000)
        assertTrue(bard.playback.shown!!.second.offsetMs in 40 * MIN - 10_000..40 * MIN + 2_000)
    }

    @Test fun aChoiceThatWaitedStillCounts() = runTest {
        val bard = bard()
        bard.playsAfter { put("goTo", goTo(1).put("partFileId", "g2").put("partOffsetMs", 5 * MIN).put("bookPositionMs", HOUR + 5 * MIN)) }
        // A choice in the first book, with a higher number, was followed.
        assertTrue(bard.goesOn())
        bard.pass(1_000)
        assertEquals(1, bard.playback.shown!!.second.partIndex)
    }

    @Test fun aTimerOfMinutesGoesAlong() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.session.setSleep(Sleep.Minutes(bard.clock.nowMs() + 30 * MIN))
        val timer = bard.playback.sleep
        bard.goesOn()
        bard.pass(1_000)
        assertEquals(timer, bard.playback.sleep)
        bard.pass(30 * MIN)
        assertEquals(PlayState.Paused, bard.state)
    }

    @Test fun staysWithThisOneWhileItsPlaceIsOnTheWay() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.drive.onItsWay = { if (it.isWrite) delay(20_000) }
        assertFalse(bard.goesOn())
        assertEquals("b1", bard.keep.state!!.handoff!!.book.id)
        bard.session.play()
        bard.pass(1_000)
        bard.assertAt("f1", bard.playback.shown!!.second.offsetMs)
        assertEquals(PlayState.Playing, bard.state)
    }

    @Test fun whileTheScreensHaveThePlaceTheyDoIt() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.session.pause()
        bard.opens()
        assertTrue(bard.goesOn())
        assertEquals(Action.Start("b2"), bard.page.actions.last())
        assertEquals("b1", bard.keep.state!!.handoff!!.book.id)
    }

    @Test fun anUnknownOrFinishedOneDoesNot() = runTest {
        val bard = bard()
        bard.playsAfter(second(finished = true))
        assertEquals(listOf("b1"), bard.playback.books.map { it.id })
        assertFalse(bard.goesOn("b9"))
        assertEquals("b1", bard.keep.state!!.handoff!!.book.id)
    }

    @Test fun theScreensBringTheOthersUpToDate() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.session.pause()
        bard.opens()
        val later = handoffJson(JSONObject(second(50 * MIN, NOON - HOUR).toJson()), "v9")
        bard.playback.putProgress("b2", later).await()
        assertEquals(50 * MIN, bard.keep.state!!.shelf.single().place!!.partOffsetMs)
        // The book was reset.
        bard.playback.putProgress("b2", handoffJson().put("forgottenAt", NOON)).await()
        assertEquals(listOf("b1"), bard.playback.books.map { it.id })
    }

    @Test fun signingOutForgetsThemAll() = runTest {
        val bard = bard()
        bard.playsAfter()
        bard.goesOn()
        bard.playback.signOut().await()
        assertEquals(emptyList<Any>(), bard.playback.books)
        bard.playback.shown().await()
        val given = bard.playback.takeBack().await()
        assertEquals("b1", given.others.single().bookId)
        assertNull(bard.playback.returned(given.id).await())
        assertEquals(emptyList<Any>(), bard.keep.state!!.shelf)
    }

    @Test fun anEbookFindsItsNarrationAgain() = runTest {
        val tables = FolderTables(File(folder.root, "narration"))
        val bard = Bard(this, disk, tables = tables)
        bard.opens()
        bard.playback.putNarration(TABLE.toString()).await()
        bard.playback.putHandoff(handoff { narrated() }).await()
        bard.playback.putHandoff(other(null, null)).await()
        assertNull(bard.keep.state!!.shelf.single().handoff!!.book.files.narration)
        bard.leaves()
        assertTrue(bard.goesOn("b1"))
        bard.pass(1_000)
        assertEquals(PlayState.Playing, bard.state)
        assertTrue(bard.playback.shown!!.first.files.narration != null)
    }
}
