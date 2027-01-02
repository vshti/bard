@file:OptIn(ExperimentalCoroutinesApi::class)

package io.github.vshti.bard.play

import io.github.vshti.bard.drive.AppFiles
import io.github.vshti.bard.drive.SignOutMark
import io.github.vshti.bard.drive.Tokens
import io.github.vshti.bard.keep.FakeRetry
import io.github.vshti.bard.keep.GivenBack
import io.github.vshti.bard.keep.HOUR
import io.github.vshti.bard.keep.Handoff
import io.github.vshti.bard.keep.Keep
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.MemoryDrive
import io.github.vshti.bard.keep.NOON
import io.github.vshti.bard.keep.NotOnScreen
import io.github.vshti.bard.keep.Owner
import io.github.vshti.bard.keep.PARTS
import io.github.vshti.bard.keep.Bedtime
import io.github.vshti.bard.keep.PhoneSettings
import java.time.Instant
import java.time.ZoneId
import io.github.vshti.bard.keep.Phones
import io.github.vshti.bard.keep.NoTables
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.Tables
import io.github.vshti.bard.keep.TestClock
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.keep.TestGoogle
import io.github.vshti.bard.keep.goTo
import io.github.vshti.bard.keep.handoff
import io.github.vshti.bard.keep.isWrite
import io.github.vshti.bard.keep.record
import io.github.vshti.bard.place.isoOf
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val IN_CALL = 2
private const val SECOND = 1_000L

internal object SignedIn : SignOutMark {
    override var signedOut = false
    override var adds = false
}

/** What the screens hear. */
internal class Page(var takesActions: Boolean = true) : PlaybackListener {
    val positions = mutableListOf<Pair<Spot, Long>>()
    val states = mutableListOf<Pair<PlayState, Trouble?>>()
    val ended = mutableListOf<Int>()
    val actions = mutableListOf<Action>()
    var rested = 0
    override fun position(spot: Spot, atMs: Long) { positions += spot to atMs }
    override fun state(state: PlayState, trouble: Trouble?) { states += state to trouble }
    override fun partEnded(partIndex: Int) { ended += partIndex }
    override fun action(action: Action): Boolean = takesActions.also { if (it) actions += action }
    override fun rested() { rested++ }
}

/** Bard's player on one phone, from the start of the process. The engine and Drive are not real; the rest is. */
internal class Bard(val test: TestScope, disk: Phones, val drive: MemoryDrive = MemoryDrive(), tables: Tables = NoTables) {
    val testDisk = disk as TestDisk
    val started = test.testScheduler.currentTime
    val clock = TestClock { test.testScheduler.currentTime - started }
    val retry = FakeRetry()
    val google = TestGoogle(drive)
    val keep = Keep(
        disk.open(), AppFiles(Tokens(google, SignedIn, clock::elapsedMs), drive), clock, retry,
        StandardTestDispatcher(test.testScheduler), tables = tables,
    )
    /** As `MainScope`: what fails is in the answer to who asked for it. */
    val scope = test.backgroundScope.run { CoroutineScope(coroutineContext + SupervisorJob(coroutineContext.job)) }
    val engine = FakeEngine(scope, clock)
    var mode = 0
    var services = 0
    var awake = false
    val playback = Playback(
        engine, keep, clock, scope, { mode }, { services++ }, { awake = it }, naps = NapOnDisk({ testDisk.nap }, { testDisk.nap = it }),
    )
    val page = Page().also(playback::add)
    val heardFile: File = File.createTempFile("heard", null).apply { delete(); deleteOnExit() }
    val heardLog = HeardLog(heardFile, playback, clock).also(playback::add)
    val marksFile: File = File.createTempFile("marks", null).apply { delete(); deleteOnExit() }
    val markLog = MarkLog(marksFile, playback, clock)
    val session get() = playback.session

    /** What native saved, whether it is in Drive by now or not. */
    val kept: Pair<String?, Long?>?
        get() = keep.state!!.run { kept ?: known?.record?.takeIf { known!!.heard } }?.let { it.partFileId to it.partOffsetMs }
    val state get() = playback.state

    init {
        drive.takesMs = 0 // the tests of the look give it a time
    }

    fun pass(ms: Long) {
        test.advanceTimeBy(ms)
        test.runCurrent()
    }
    fun now() = test.runCurrent()

    /** Bard is opened, hands [h] over, and leaves. */
    suspend fun handOver(h: Handoff) {
        opens()
        assertTrue(playback.putHandoff(h).await())
        leaves()
        assertEquals(Owner.Native, keep.owner)
    }
    suspend fun opens() {
        playback.shown().await()
        assertNull(playback.returned(playback.takeBack().await().id).await())
        now()
    }
    fun leaves() {
        playback.left(clock.elapsedMs())
        playback.leaveDone()
        now()
    }

    /** With a place 10 minutes into the first file, heard an hour ago or more. */
    suspend fun ready(change: JSONObject.() -> Unit = {}) = handOver(handoff(record(), drive.put(record()), change))

    /** Plays from there, and has done so for [ms]. */
    suspend fun plays(ms: Long = 0, change: JSONObject.() -> Unit = {}) {
        ready(change)
        session.play()
        pass(engine.opensInMs)
        assertEquals(PlayState.Playing, state)
        pass(ms)
    }

    /** Within a tick and a little of what is expected. */
    fun assertKept(file: String, ms: Long) = assertNear(file, ms, kept)
    fun assertAt(file: String, ms: Long) = playback.shown!!.second.let { assertNear(file, ms, PARTS[it.partIndex] to it.offsetMs) }
    private fun assertNear(file: String, ms: Long, found: Pair<String?, Long?>?) =
        assertTrue("expected $file $ms, was $found", found?.first == file && found.second!! in ms - 300..ms + 300)
}

private fun JSONObject.settings(name: String, value: Any) { getJSONObject("settings").put(name, value) }
private fun JSONObject.edges(from: Long? = null, to: Long? = null) {
    getJSONObject("book").put("fromMs", from ?: JSONObject.NULL).put("toMs", to ?: JSONObject.NULL)
}
private fun JSONObject.chapters(vararg starts: Long) {
    val ends = starts.drop(1) + 3 * HOUR
    getJSONObject("book").put("chapters", JSONArray(starts.zip(ends).mapIndexed { i, (from, to) ->
        JSONObject().put("title", "Chapter ${i + 1}").put("startMs", from).put("endMs", to)
    }))
}

/** Ten minutes in, less the 10 s that Play goes back after hours. */
private const val START = 10 * MIN - 10 * SECOND

class PlaybackTest {
    @get:Rule val folder = TemporaryFolder()

    private fun disk() = TestDisk(folder.root)
    private fun bard(work: suspend Bard.() -> Unit) = runTest { Bard(this, disk()).work() }

    // ---- play

    @Test fun rewindsByTheLengthOfThePause() {
        assertEquals(listOf(0L, 2_000L, 2_000L, 10_000L), listOf(59_999L, 60_000L, HOUR - 1, HOUR).map(::rewindMs))
        assertEquals(
            listOf(10_000L, 20_000L, 20_000L, 30_000L, 30_000L, 60_000L),
            listOf(24 * HOUR - 1, 24 * HOUR, 72 * HOUR - 1, 72 * HOUR, 168 * HOUR - 1, 168 * HOUR).map(::rewindMs),
        )
    }

    @Test fun playStartsAtTheStoredPlaceALittleEarlier() = bard {
        ready()
        assertEquals(PlayState.Idle, state)
        session.play()
        assertEquals(PlayState.Loading, state)
        assertEquals(1, services)
        pass(100)
        assertEquals(PlayState.Playing, state)
        assertEquals(listOf("load f1 $START"), engine.log)
        pass(5 * SECOND)
        assertAt("f1", START + 5 * SECOND)
    }

    @Test fun playAtTheStartOfTheBookLeavesTheOpeningOut() = bard {
        handOver(handoff { edges(from = 40 * SECOND) })
        session.play()
        pass(engine.opensInMs)
        assertEquals(listOf("load f1 ${40 * SECOND}"), engine.log)
        assertAt("f1", 40 * SECOND)
    }

    @Test fun calledOffBeforeTheSoundTheBookIsStillAtItsStart() = bard {
        handOver(handoff { edges(from = 40 * SECOND) })
        session.play()
        pass(50)
        session.pause()
        pass(SECOND)
        assertAt("f1", 0)
        assertNull(kept)
    }

    @Test fun theStepBackAfterAPauseEndsAtTheOpening() = bard {
        val heard = record(ms = 45 * SECOND)
        handOver(handoff(heard, drive.put(heard)) { edges(from = 40 * SECOND) })
        session.play()
        pass(engine.opensInMs)
        assertEquals(listOf("load f1 ${40 * SECOND}"), engine.log)
    }

    @Test fun whoStoppedInTheOpeningGoesOnThere() = bard {
        val heard = record(ms = 25 * SECOND)
        handOver(handoff(heard, drive.put(heard)) { edges(from = 40 * SECOND) })
        session.play()
        pass(engine.opensInMs)
        assertEquals(listOf("load f1 ${15 * SECOND}"), engine.log)
    }

    @Test fun atTheCreditsTheBookEndsAndIsFinished() = bard {
        val heard = record("f3", HOUR - 2 * MIN)
        handOver(handoff(heard, drive.put(heard)) { edges(to = 3 * HOUR - MIN) })
        session.play()
        pass(engine.opensInMs + MIN + 9 * SECOND)
        assertEquals(PlayState.Playing, state)
        assertAt("f3", HOUR - MIN - SECOND)
        pass(3 * SECOND)
        assertEquals(PlayState.Ended, state)
        assertEquals(listOf(2), page.ended)
        assertTrue(keep.state!!.kept?.finished ?: keep.state!!.known!!.record.finished)
    }

    /** They begin with the last file, and a timer for the end of the chapter ends there too. */
    @Test fun theChapterBeforeTheCreditsEndsTheTimerAndTheBook() = bard {
        val heard = record("f2", HOUR - MIN)
        handOver(handoff(heard, drive.put(heard)) {
            chapters(0, HOUR, 2 * HOUR)
            edges(to = 2 * HOUR)
        })
        session.play()
        pass(engine.opensInMs)
        session.nextSleep()
        while (playback.sleep !is Sleep.EndOfChapter) session.nextSleep()
        pass(MIN + 13 * SECOND)
        assertEquals(PlayState.Ended, state)
        assertNull(playback.sleep)
        assertTrue(engine.heard.none { (file, from) -> file == "f3" && from in 1_000 until HOUR - SECOND })
        assertTrue(keep.state!!.kept?.finished ?: keep.state!!.known!!.record.finished)
    }

    @Test fun whoGoesToTheCreditsHearsThem() = bard {
        val heard = record("f3", HOUR - 2 * MIN)
        handOver(handoff(heard, drive.put(heard)) { edges(to = 3 * HOUR - MIN) })
        session.play()
        pass(engine.opensInMs + SECOND)
        repeat(3) { session.forward() }
        pass(10 * SECOND)
        assertEquals(PlayState.Playing, state)
        assertAt("f3", HOUR - 2 * MIN + 91 * SECOND)
    }

    @Test fun playTwiceIsPlayOnce() = bard {
        ready()
        session.play()
        session.play()
        pass(50)
        session.play()
        pass(5 * SECOND)
        session.play()
        pass(SECOND)
        assertEquals(1, engine.log.size)
        assertAt("f1", START + 6 * SECOND)
    }

    @Test fun aPauseBeforeTheSoundCallsItOff() = bard {
        ready()
        session.play()
        session.pause()
        pass(MIN)
        assertEquals(emptyList<String>(), engine.log)
        session.play()
        pass(50)
        session.pause()
        pass(MIN)
        assertEquals(PlayState.Paused, state)
        assertEquals(emptyList<Any>(), engine.heard)
        // Nobody heard the ten seconds before it, so the place stays, and nothing is saved.
        assertAt("f1", 10 * MIN)
        assertNull(kept)
        session.play()
        pass(200)
        assertAt("f1", START)
    }

    @Test fun shortPausesDoNotRewindLongOnesDo() = bard {
        plays(20 * SECOND)
        session.pause()
        pass(30 * SECOND)
        session.play()
        pass(0)
        assertAt("f1", START + 20 * SECOND)
        pass(SECOND)
        session.pause()
        pass(MIN)
        engine.log.clear()
        session.play()
        pass(0)
        assertEquals(1, engine.log.size)
        assertAt("f1", START + 19 * SECOND)
    }

    @Test fun withoutAnythingStoredPlayDoesNothing() = bard {
        session.play()
        pass(MIN)
        assertEquals(PlayState.Idle, state)
        assertFalse(playback.wantsSound)
        assertNull(playback.shown)
        assertNull(playback.live())
        assertEquals(1, page.rested)
        session.pause()
        session.forward()
        session.seekInChapter(5)
        pass(MIN)
        assertEquals(emptyList<String>(), engine.log)
    }

    /** What is on the disk can't be known, so a start of the book would be made up. */
    @Test fun withADiskThatCantBeReadPlayDoesNotStartFromNothing() = runTest {
        Bard(this, disk()).ready()
        val disk = disk().apply { unreadable = 1_000 }
        Bard(this, disk).run {
            session.play()
            pass(MIN)
            assertEquals(emptyList<String>(), engine.log)
            assertEquals(PlayState.Error to Trouble.PhoneFile, state to playback.problem)
            assertFalse(playback.wantsSound || awake)
            assertEquals(0, page.rested) // the service stays, to show it
            disk.unreadable = 0
            session.play()
            pass(200)
            assertAt("f1", START)
        }
    }

    @Test fun aNewProcessGoesOnAtTheKeptPlace() = runTest {
        Bard(this, disk()).run {
            plays(40 * SECOND)
            assertKept("f1", START + 30 * SECOND)
        }
        // No pause and no goodbye: the process is gone.
        Bard(this, disk()).run {
            now()
            assertAt("f1", START + 30 * SECOND)
            session.play()
            pass(100)
            assertAt("f1", START + 30 * SECOND)
        }
    }

    // ---- the chosen place

    @Test fun theChosenPlaceComesFirstAndOnce() = bard {
        ready { put("goTo", goTo(4)) }
        session.play()
        pass(50)
        assertEquals(4L, keep.state!!.done)
        assertEquals(emptyList<Any>(), engine.heard)
        pass(5 * SECOND)
        assertEquals(listOf("load f3 ${5 * MIN}"), engine.log)
        session.pause()
        now()
        assertKept("f3", 5 * MIN + 5 * SECOND)
        session.play()
        pass(SECOND)
        assertAt("f3", 5 * MIN + 6 * SECOND)
    }

    /** It is settled then, and nothing is kept: only the mark says where Play starts. */
    @Test fun theChosenPlaceSurvivesTheEndOfTheProcessBeforeTheSound() = runTest {
        Bard(this, disk()).run {
            ready { put("goTo", goTo(4)) }
            session.play()
            pass(50)
        }
        Bard(this, disk()).run {
            session.play()
            pass(100)
            assertAt("f3", 5 * MIN)
        }
    }

    @Test fun onlyAChosenPlaceIsEnoughToStart() = runTest {
        Bard(this, disk()).handOver(handoff { put("goTo", goTo(1)) })
        Bard(this, disk()).run {
            session.play()
            pass(100)
            assertAt("f3", 5 * MIN)
        }
    }

    @Test fun withSoundTheChosenPlaceIsFollowedAtOnce() = bard {
        plays(20 * SECOND)
        opens()
        playback.putHandoff(handoff(record()) { put("goTo", goTo(7)) }).await()
        leaves()
        pass(5 * SECOND)
        assertAt("f3", 5 * MIN + 5 * SECOND)
        assertEquals("f1", engine.heard.single().first)
        assertEquals(7L, keep.state!!.done)
        // The place that was left was not saved over the chosen one.
        assertNull(keep.state!!.kept)
        assertEquals("f3", keep.state!!.place!!.partFileId)
        pass(12 * SECOND)
        assertEquals("f3", kept!!.first)
    }

    /**
     * The phone was just following the iPad to 5:00 when Bard left the screen. The iPad plays on to 5:40. Play
     * on the phone hours later, without a connection, is no listening at 5:00.
     */
    @Test fun aFollowedPlaceWithoutSoundIsNotListening() = runTest {
        val disk = disk()
        val there = record("f1", 5 * MIN, isoOf(NOON - HOUR), device = "ipad")
        val drive = MemoryDrive()
        Bard(this, disk, drive).run {
            handOver(handoff(there, drive.put(there)) {
                put("goTo", goTo(1, "f1", 5 * MIN)).put("latestAt", there.listenedAt)
            })
            drive.put(record("f1", 40 * MIN, isoOf(NOON), device = "ipad"))
            clock.moreMs += HOUR
            drive.refuse = { 503 }
            engine.offline = true
            session.play()
            pass(SILENT_MS + SECOND)
            assertEquals(PlayState.Paused to Trouble.NoConnection, state to playback.problem)
            assertNull(keep.state!!.kept)
            session.play()
            session.pause()
            pass(MIN)
            session.play()
            pass(SECOND)
            session.pause()
            pass(REST_MS + MIN)
            assertNull(keep.state!!.kept)
            assertFalse(keep.state!!.hasUnsent)
            engine.offline = false
            session.play()
            pass(100)
            assertAt("f1", 5 * MIN)
            assertNull(keep.state!!.kept)
        }
        assertEquals(emptyList<Any>(), drive.writes)
        // The process ended there. Nothing was heard, so there is nothing to go back over either.
        Bard(this, disk, drive).run {
            clock.moreMs += 2 * HOUR
            session.play()
            pass(100)
            assertAt("f1", 5 * MIN)
            assertNull(kept)
            pass(20 * SECOND)
            assertKept("f1", 5 * MIN + 15 * SECOND)
        }
    }

    @Test fun aSkipBeforePlayStartsFromTheChosenPlace() = bard {
        ready { put("goTo", goTo(2)) }
        session.forward()
        now()
        assertKept("f3", 5 * MIN + 30 * SECOND)
        assertEquals(2L, keep.state!!.done)
    }

    // ---- the look in Drive before a late Play

    private val theirs = record("f3", 7 * MIN, isoOf(NOON - 5 * MIN), "ipad")

    /** Ten minutes in three hours ago, as in Drive; since then the iPad was 7 minutes into the third file. */
    private suspend fun Bard.iPadWentOn(change: JSONObject.() -> Unit = {}) {
        ready(change)
        drive.put(theirs)
        drive.takesMs = 10
        drive.requests.clear()
    }

    /** Where it was, with the two places for the engine to settle, and nothing written over the iPad's. */
    private fun Bard.assertPlaysFromHere() {
        assertEquals(PlayState.Playing, state)
        assertEquals("f1", engine.heard.lastOrNull()?.first ?: PARTS[playback.shown!!.second.partIndex])
        pass(20 * SECOND)
        session.pause()
        pass(10 * SECOND)
        assertEquals("f1", keep.state!!.kept!!.partFileId)
        assertNull(keep.state!!.known)
        assertNull(keep.state!!.moved)
        assertEquals(keep.state!!.handoff!!.base, keep.state!!.kept!!.base)
        assertEquals(theirs, drive.record)
    }

    @Test fun afterALongPauseItGoesOnWhereAnotherDeviceStopped() = bard {
        iPadWentOn()
        session.play()
        pass(29)
        assertEquals(emptyList<String>(), engine.log)
        assertEquals(PlayState.Loading, state)
        pass(200)
        // Paused for five minutes there, not three hours: so two seconds back.
        assertEquals(listOf("load f3 ${7 * MIN - 2 * SECOND}"), engine.log)
        assertEquals("f1" to 10 * MIN, keep.state!!.moved!!.from!!.run { partFileId to partOffsetMs })
        assertNull(keep.state!!.kept)
        pass(20 * SECOND)
        assertKept("f3", 7 * MIN + 13 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals("phone" to "f3", drive.record!!.run { deviceId to partFileId })
        assertEquals(NOON, playback.live()!!.lookedAtMs)
    }

    /** Nobody heard it yet, so it is the iPad's place still. */
    @Test fun beforeThereIsSoundTheNewPlaceIsNotSaved() = runTest {
        val disk = disk()
        val drive = MemoryDrive()
        Bard(this, disk, drive).run {
            iPadWentOn()
            engine.offline = true
            session.play()
            pass(5 * SECOND)
            session.pause()
            pass(5 * MIN)
            assertAt("f3", 7 * MIN)
            assertNull(keep.state!!.kept)
        }
        Bard(this, disk, drive).run {
            session.play()
            pass(100)
            assertAt("f3", 7 * MIN - 2 * SECOND)
            assertNull(kept)
        }
        assertEquals(emptyList<Any>(), drive.writes)
    }

    /** As in the web app. */
    @Test fun theSpeedComesAlong() = runTest {
        val disk = disk()
        val drive = MemoryDrive()
        Bard(this, disk, drive).run {
            ready { put("speed", 1.2) }
            drive.put(theirs.copy(speed = 40.0))
            session.play()
            pass(SECOND)
            assertEquals(3.0 to 3.0, playback.rate to engine.rate)
        }
        Bard(this, disk, drive).run {
            session.play()
            pass(100)
            assertEquals(3.0, engine.rate, 0.0)
        }
    }

    @Test fun aPauseOfAMinuteIsNoReasonToLook() = bard {
        plays(20 * SECOND)
        session.pause()
        pass(5 * SECOND)
        drive.requests.clear()
        pass(MIN - 5 * SECOND)
        session.play()
        pass(200)
        assertEquals(0, drive.requests.size)
        session.pause()
        pass(5 * SECOND)
        drive.requests.clear()
        pass(MIN - 5 * SECOND + 1)
        session.play()
        pass(200)
        assertTrue(drive.requests.isNotEmpty())
    }

    @Test fun oneLookIsEnoughForAMinute() = bard {
        ready()
        drive.takesMs = 10
        engine.offline = true
        session.play()
        pass(SECOND)
        session.pause()
        drive.requests.clear()
        pass(MIN - SECOND)
        session.play()
        pass(SECOND)
        assertEquals(0, drive.requests.size)
        session.pause()
        session.play()
        pass(SECOND)
        assertTrue(drive.requests.isNotEmpty())
    }

    @Test fun aLookThatFailedDoesNotCount() = bard {
        iPadWentOn()
        engine.offline = true
        drive.refuse = { 503 }
        session.play()
        pass(SECOND)
        session.pause()
        assertNull(playback.live()!!.lookedAtMs)
        drive.refuse = { null }
        session.play()
        pass(SECOND)
        assertAt("f3", 7 * MIN)
    }

    @Test fun withTheSettingOffOrAQuestionOpenItDoesNotLook() = runTest {
        for (change in listOf<JSONObject.() -> Unit>({ settings("followLastPosition", false) }, { put("question", true) })) {
            Bard(this, TestDisk(folder.newFolder())).run {
                iPadWentOn(change)
                session.play()
                pass(200)
                assertEquals(0, drive.requests.size)
                assertPlaysFromHere()
            }
        }
    }

    /** Two seconds in all: three requests, or a token that does not come. */
    @Test fun itWaitsTwoSecondsAtMost() = runTest {
        for ((takesMs, tokenMs) in listOf(670L to 0L, 0L to 2_010L, 400L to 300L, 60_000L to 0L)) {
            Bard(this, TestDisk(folder.newFolder())).run {
                iPadWentOn()
                drive.takesMs = takesMs
                google.takesMs = tokenMs
                session.play()
                pass(1_999)
                assertEquals(emptyList<String>(), engine.log)
                pass(2)
                assertEquals(listOf("load f1 $START"), engine.log)
                assertNull(playback.live()!!.lookedAtMs)
                pass(100)
                assertPlaysFromHere()
                google.takesMs = 0
            }
        }
        Bard(this, TestDisk(folder.newFolder())).run {
            iPadWentOn()
            drive.takesMs = 660
            session.play()
            pass(1_985)
            assertEquals(listOf("load f3 ${7 * MIN - 2 * SECOND}"), engine.log)
        }
    }

    @Test fun offlineOrSignedOutItPlaysFromHereAtOnce() = runTest {
        for (goesWrong in listOf<Bard.() -> Unit>({ drive.refuse = { 503 } }, { google.fails = true })) {
            Bard(this, TestDisk(folder.newFolder())).run {
                iPadWentOn()
                goesWrong()
                session.play()
                pass(150)
                assertPlaysFromHere()
            }
        }
    }

    @Test fun playTwiceDuringTheLookIsOneStart() = bard {
        iPadWentOn()
        session.play()
        pass(5)
        session.play()
        pass(20)
        session.play()
        pass(5 * SECOND)
        assertEquals(1, engine.log.size)
        assertEquals(3, drive.requests.size)
    }

    /**
     * [act] at every moment of the look, also in the middle of the step on disk that makes the move. The
     * last ones come after the look.
     */
    private suspend fun TestScope.atEveryMoment(act: suspend Bard.() -> Unit, then: suspend Bard.(moved: Boolean) -> Unit) {
        for (at in listOf<Any>(0L, 5L, 10L, 15L, 25L, 29L, "write", "folder", 31L)) {
            Bard(this, TestDisk(folder.newFolder())).run {
                iPadWentOn()
                val disk = testDisk
                if (at is String) {
                    disk.onStep = {
                        if (it == at) {
                            disk.onStep = {}
                            runBlocking { act() }
                        }
                    }
                }
                session.play()
                if (at is Long) {
                    pass(at)
                    act()
                } else {
                    pass(40)
                }
                try {
                    then(at == 31L)
                } catch (e: Throwable) {
                    throw AssertionError("at $at: ${e.message}", e)
                }
            }
        }
    }

    @Test fun aPauseDuringTheLookEndsIt() = runTest {
        atEveryMoment({ session.pause() }) { moved ->
            pass(MIN)
            assertEquals(PlayState.Paused, state)
            assertEquals(emptyList<Any>(), engine.heard)
            assertFalse(awake)
            assertNull(keep.state!!.kept)
            assertEquals(theirs, drive.record)
            if (moved) return@atEveryMoment
            assertAt("f1", 10 * MIN)
            assertNull(keep.state!!.moved)
            assertNull(keep.state!!.known)
            // What it had found was not taken over, so the next Play looks again.
            engine.log.clear()
            session.play()
            pass(200)
            assertEquals("f3", PARTS[playback.shown!!.second.partIndex])
        }
    }

    @Test fun aSkipDuringTheLookWins() = runTest {
        atEveryMoment({ session.forward() }) { moved ->
            pass(200)
            assertEquals(PlayState.Playing, state)
            pass(5 * SECOND)
            if (moved) return@atEveryMoment assertAt("f3", 7 * MIN + 33 * SECOND)
            assertEquals(listOf("load f1 ${10 * MIN + 30 * SECOND}"), engine.log)
            assertAt("f1", 10 * MIN + 35 * SECOND)
            assertPlaysFromHere()
        }
    }

    /** Bard is being opened, and has the player already. */
    @Test fun aBookThatIsLoadedDuringTheLookStays() = runTest {
        atEveryMoment({
            playback.shown()
            val back = playback.takeBack()
            test.backgroundScope.launch {
                back.await()
                check(playback.load(PARTS, 1, 3 * MIN))
            }
        }) { _ ->
            pass(MIN)
            assertFalse(playback.wantsSound)
            assertEquals(Spot(1, 3 * MIN), playback.live()!!.run { Spot(partIndex, offsetMs) })
            assertEquals("load f2 ${3 * MIN}", engine.log.last())
            assertEquals(emptyList<Any>(), engine.heard)
            // What the screens get fits together.
            playback.takeBack().await().place!!.run {
                assertNull(kept)
                assertEquals(known == null, this.moved == null)
            }
            assertEquals(theirs, drive.record)
        }
    }

    /**
     * Bard is opened during the look, [atMs] after Play. The third answer of Drive, and with it the move, comes after
     * 30 ms, and in that millisecond by [answerTurns] later than that, or that by so much later when it is below 0;
     * the pause by [pauseTurns], when there is one.
     * The place and the player that the screens get belong together, and nobody has listened. Only a pause ends the look.
     */
    private suspend fun TestScope.openedDuringTheLook(
        atMs: Long, answerTurns: Int, pauseTurns: Int?, isShown: Boolean, takes: suspend Bard.() -> GivenBack,
    ) {
        Bard(this, TestDisk(folder.newFolder())).run {
            iPadWentOn()
            if (isShown) playback.shown().await()
            drive.after = { test.launch { repeat(answerTurns) { yield() } }.join() } // beside both threads of the player
            val pauses = pauseTurns != null
            val back = test.async {
                delay(atMs)
                repeat(-answerTurns) { yield() }
                takes()
            }
            if (pauses) test.launch {
                delay(atMs)
                repeat(pauseTurns!!) { yield() }
                session.pause()
            }
            now()
            session.play()
            val place = back.await().place!!
            pass(0)
            val live = place.live!!
            assertNull("kept", place.kept)
            assertEquals("moved", place.known == null, place.moved == null)
            if (!pauses) assertEquals("f1", place.moved!!.from!!.partFileId)
            assertEquals("the player", if (place.moved == null) Spot(0, 10 * MIN) else Spot(2, 7 * MIN), Spot(live.partIndex, live.offsetMs))
            pass(150)
            assertEquals(if (pauses) PlayState.Paused else PlayState.Playing, state)
            assertEquals(live.partIndex, playback.live()!!.partIndex)
            if (pauses) assertNull("nobody listened", keep.state!!.kept)
            assertEquals(live.partIndex, PARTS.indexOf(keep.state!!.place!!.partFileId))
            pass(20 * SECOND)
            if (pauses) assertNull("nobody listened", keep.state!!.kept)
            assertEquals(theirs, drive.record)
        }
    }

    @Test fun openedDuringTheLookThePlaceAndThePlayerFit() {
        val ways = listOf<Pair<String, suspend Bard.() -> GivenBack>>(
            "taken back" to { playback.shown(); playback.takeBack().await() },
            "shown first" to { playback.shown().await(); yield(); playback.takeBack().await() },
            "shown long before" to { playback.takeBack().await() },
            "with a hand-off that is too early" to {
                playback.shown()
                val back = playback.takeBack()
                assertFalse(playback.putHandoff(handoff(record("f2"), "v0")).await())
                back.await()
            },
            "twice" to {
                playback.shown()
                val (first, second) = listOf(playback.takeBack(), playback.takeBack())
                val places = listOf(first.await(), second.await())
                assertEquals(places[0].place!!.run { known to moved }, places[1].place!!.run { known to moved })
                places[1]
            },
        )
        val pauses = listOf(null) + (0..14)
        for ((way, takes) in ways) for (atMs in listOf(1L, 5L, 29L, 30L, 31L)) for (answer in if (atMs == 30L) -10..14 else 0..0) {
            for (pause in pauses) try {
                runTest { openedDuringTheLook(atMs, answer, pause, isShown = way == "shown long before", takes) }
            } catch (e: Throwable) {
                throw AssertionError("$way, at $atMs, answer after $answer, pause after $pause: ${e.message}", e)
            }
        }
    }

    /** Bard is on screen, and asks for the place half a second after Play. Drive needs [takesMs] for each of three requests. */
    private suspend fun Bard.opensDuringALook(takesMs: Long): Deferred<GivenBack> {
        iPadWentOn()
        drive.takesMs = takesMs
        session.play()
        pass(500)
        playback.shown()
        return playback.takeBack().also { now() }
    }

    /** The other device's place counts, Undo has the one here, and native writes over neither. */
    @Test fun openedDuringALookItStillGoesToTheOtherDevice() = bard {
        val back = opensDuringALook(600)
        pass(1_299)
        // Until then the place is native, and the player too.
        assertFalse(back.isCompleted)
        assertFalse(keep.mayWebWrite())
        assertFalse(playback.load(PARTS, 1, 0))
        assertEquals(emptyList<String>(), engine.log)
        pass(1)
        val given = back.await()
        given.place!!.run {
            assertNull(kept)
            assertEquals(theirs, known!!.record)
            assertEquals("f1" to 10 * MIN, moved!!.from!!.run { partFileId to partOffsetMs })
            assertEquals(Spot(2, 7 * MIN) to true, live!!.run { Spot(partIndex, offsetMs) to playing })
        }
        assertNull(playback.returned(given.id).await())
        pass(20 * SECOND)
        assertTrue(keep.mayWebWrite())
        assertAt("f3", 7 * MIN + 18 * SECOND)
        assertEquals(theirs, drive.record) // from here on the screens write: handover.test.ts
    }

    @Test fun theWaitForALookEndsWithItsOwnTwoSeconds() = bard {
        val back = opensDuringALook(60_000)
        pass(1_499)
        assertFalse(back.isCompleted)
        pass(1)
        back.await().place!!.run {
            assertNull(moved)
            assertNull(live!!.lookedAtMs)
            assertEquals(Spot(0, 10 * MIN), Spot(live.partIndex, live.offsetMs))
        }
        pass(100)
        assertEquals(PlayState.Playing, state)
    }

    @Test fun aPauseOrASkipEndsTheWaitToo() = runTest {
        for (skips in listOf(false, true)) Bard(this, TestDisk(folder.newFolder())).run {
            val back = opensDuringALook(600)
            pass(100)
            if (skips) session.forward() else session.pause()
            now()
            assertTrue(back.isCompleted)
            val place = back.await().place!!
            val to = Spot(0, if (skips) 10 * MIN + 30 * SECOND else 10 * MIN)
            assertNull(place.moved)
            assertEquals(if (skips) to.offsetMs else null, place.kept?.partOffsetMs)
            assertEquals(to to skips, place.live!!.run { Spot(partIndex, offsetMs) to playing })
            assertTrue(playback.load(PARTS, 1, 3 * MIN))
            pass(5 * SECOND)
            assertNull(keep.state!!.moved)
            assertEquals(theirs, drive.record)
        }
    }

    /** Opened on screen hours ago, and never played: a pause before there was any sound does not make that a short one. */
    @Test fun aPauseDuringTheLookIsNoPause() = bard {
        ready()
        opens()
        assertTrue(playback.load(PARTS, 0, 10 * MIN))
        leaves()
        pass(HOUR)
        drive.put(theirs)
        drive.takesMs = 100
        session.play()
        pass(10)
        session.pause()
        pass(10)
        session.play()
        pass(SECOND)
        assertEquals("f1", keep.state!!.moved?.from?.partFileId)
        assertEquals("load f3 ${7 * MIN - 10 * SECOND}", engine.log.last()) // the step back after a long pause
    }

    /** The second Play looks again, and counts as much as the first. */
    @Test fun aPauseAndAPlayDuringTheWait() = bard {
        val back = opensDuringALook(600)
        pass(100)
        session.pause()
        session.play()
        pass(1_199) // two requests: the file is known by now
        assertFalse(back.isCompleted)
        pass(1)
        back.await().place!!.run {
            assertEquals("f1", moved!!.from!!.partFileId)
            assertEquals(Spot(2, 7 * MIN) to true, live!!.run { Spot(partIndex, offsetMs) to playing })
        }
    }

    /** What it found is for the screens to settle: they get the place here, and look themselves. */
    @Test fun openedDuringALookThatCantBeFollowed() = bard {
        val back = opensDuringALook(600)
        val elsewhere = theirs.copy(partFileId = "f9")
        drive.put(elsewhere)
        pass(1_300)
        back.await().place!!.run {
            assertNull(moved)
            assertNull(kept)
            assertNull(live!!.lookedAtMs)
            assertEquals(Spot(0, 10 * MIN) to true, Spot(live.partIndex, live.offsetMs) to live.playing)
        }
        assertTrue(keep.state!!.stopped)
        assertEquals(elsewhere, drive.record)
    }

    /** Then the answer is for nobody any more, and native keeps and sends the place as before. */
    @Test fun leftOrGoneDuringTheWait() = runTest {
        val ends = listOf<Bard.() -> Unit>({ playback.left(clock.elapsedMs()) }, { playback.pageGone() })
        for (end in ends) for (returns in listOf(false, true)) Bard(this, TestDisk(folder.newFolder())).run {
            val back = opensDuringALook(600)
            pass(100)
            end()
            pass(100)
            val again = if (returns) { playback.shown(); playback.takeBack() } else null
            pass(1_100)
            assertTrue(runCatching { back.await() }.exceptionOrNull() is NotOnScreen)
            pass(100)
            assertEquals(PlayState.Playing, state)
            assertAt("f3", 7 * MIN - 2 * SECOND)
            if (again != null) {
                assertEquals(theirs, again.await().place!!.known!!.record)
                assertNull(playback.returned(again.await().id).await())
                return@run
            }
            drive.takesMs = 10
            pass(20 * SECOND)
            session.pause()
            pass(SECOND)
            assertEquals("phone" to "f3", drive.record!!.run { deviceId to partFileId })
        }
    }

    /** The audio was still loading, so nobody heard anything, and the look had not reached Drive. */
    @Test fun aPauseBeforeTheSoundIsNoPause() = bard {
        ready()
        opens()
        assertTrue(playback.load(PARTS, 0, 10 * MIN))
        leaves()
        pass(HOUR)
        drive.put(theirs)
        drive.refuse = { 503 }
        session.play()
        pass(50)
        assertEquals(PlayState.Loading, state)
        assertEquals(2, engine.log.size) // the look is over
        session.pause()
        pass(10 * SECOND)
        drive.refuse = { null }
        session.play()
        pass(SECOND)
        assertEquals("f1", keep.state!!.moved?.from?.partFileId)
    }

    /**
     * The screens have the player, but have not confirmed the place. Native can't look then, and what it plays from
     * the old place would count for more than the iPad's. So Play waits, and is theirs as soon as they have confirmed.
     */
    @Test fun aPlayWhileTheScreensTakeOverIsTheirs() = bard {
        iPadWentOn()
        playback.shown()
        val back = playback.takeBack().await()
        session.play()
        pass(500)
        assertEquals(PlayState.Loading, state)
        assertEquals(emptyList<Action>(), page.actions)
        assertNull(playback.returned(back.id).await())
        now()
        assertEquals(listOf<Action>(Action.Play), page.actions)
        assertEquals(PlayState.Idle, state)
        assertFalse(playback.wantsSound || awake)
        assertEquals(emptyList<String>(), engine.log)
        // They look, and then play.
        assertTrue(playback.load(PARTS, 2, 7 * MIN))
        assertTrue(playback.play())
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        assertNull(kept)
    }

    /** Bard is gone again before it confirmed, or its page is: then native looks as it always does. */
    @Test fun aPlayWhileTheScreensTakeOverLooksOnceTheyAreGone() = runTest {
        val ends = listOf<Bard.() -> Unit>({ playback.left(clock.elapsedMs()) }, { playback.pageGone() })
        for (end in ends) Bard(this, TestDisk(folder.newFolder())).run {
            iPadWentOn()
            playback.shown()
            playback.takeBack().await()
            session.play()
            pass(500)
            end()
            pass(200)
            assertEquals(listOf("load f3 ${7 * MIN - 2 * SECOND}"), engine.log)
        }
    }

    /** The controller has let go, and the last hand-off is on its way: no page acts on the Play. */
    @Test fun aPlayWhileBardIsLeavingLooksToo() = bard {
        ready()
        opens()
        drive.put(theirs)
        drive.takesMs = 10
        playback.left(clock.elapsedMs())
        page.takesActions = false
        session.play()
        pass(300)
        assertEquals(emptyList<String>(), engine.log)
        playback.leaveDone()
        pass(200)
        assertEquals("load f3 ${7 * MIN - 2 * SECOND}", engine.log.last())
    }

    /** The screens don't say a word: a button that does nothing would be worse. The look is over then too. */
    @Test fun aPlayDoesNotWaitForTheScreensForever() = bard {
        iPadWentOn()
        playback.shown()
        playback.takeBack().await()
        session.play()
        pass(1_999)
        assertEquals(emptyList<String>(), engine.log)
        pass(2)
        assertEquals(listOf("load f1 $START"), engine.log)
        assertEquals(theirs, drive.record)
    }

    @Test fun whatTheScreensDoEndsThatWait() = runTest {
        val acts = listOf<Pair<PlayState, Bard.() -> Unit>>(
            PlayState.Paused to { session.pause() },
            PlayState.Paused to { assertTrue(playback.pause()) },
            PlayState.Paused to { assertTrue(playback.load(PARTS, 1, 0)) },
            PlayState.Playing to { assertTrue(playback.play()) },
            PlayState.Playing to { assertTrue(playback.seek(1, 0)) },
        )
        for ((then, act) in acts) Bard(this, TestDisk(folder.newFolder())).run {
            ready()
            opens()
            assertTrue(playback.load(PARTS, 0, 10 * MIN))
            leaves()
            pass(HOUR)
            playback.shown()
            val back = playback.takeBack().await()
            session.play()
            pass(100)
            act()
            pass(150)
            assertEquals(then, state)
            page.actions.clear()
            playback.returned(back.id).await()
            pass(3 * SECOND)
            assertEquals(then, state)
            assertEquals(emptyList<Action>(), page.actions)
        }
    }

    /** One answer waits for the other to be confirmed: that must not take the two seconds. */
    @Test fun askingAgainDoesNotWaitForSuchAPlay() = bard {
        iPadWentOn()
        playback.shown()
        playback.takeBack().await()
        session.play()
        val again = playback.takeBack()
        pass(10)
        assertTrue(again.isCompleted)
        assertNull(playback.returned(again.await().id).await())
        now()
        assertEquals(listOf<Action>(Action.Play), page.actions)
    }

    /** Of an earlier visit: it is not accepted, and what comes instead must wait for the look as `takeBack` does. */
    @Test fun aLateConfirmationDoesNotEndALook() = bard {
        ready()
        playback.shown().await()
        val old = playback.takeBack().await().id
        leaves()
        drive.put(theirs)
        drive.takesMs = 100
        session.play()
        pass(50)
        playback.shown()
        val back = playback.returned(old)
        pass(100)
        assertFalse(back.isCompleted)
        pass(200)
        val place = back.await()!!.place!!
        assertEquals("f1", place.moved!!.from!!.partFileId)
        assertEquals(2, place.live!!.partIndex)
    }

    @Test fun aLateConfirmationIsForNobodyOnceBardHasLeft() = bard {
        ready()
        playback.shown().await()
        val old = playback.takeBack().await().id
        leaves()
        drive.put(theirs)
        drive.takesMs = 100
        session.play()
        pass(50)
        playback.shown()
        val back = playback.returned(old)
        pass(50)
        playback.left(clock.elapsedMs())
        playback.shown()
        pass(SECOND)
        assertTrue(runCatching { back.await() }.exceptionOrNull() is NotOnScreen)
        assertEquals("f1", keep.state!!.moved?.from?.partFileId)
    }

    // ---- the look and the sleep timer

    private fun JSONObject.minutes(endsAtMs: Long) { put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", endsAtMs)) }

    /** The timer ran out during the pause: that is no reason to stop the next Play, however long the look takes. */
    @Test fun aTimerThatRanOutDoesNotEndALatePlay() = runTest {
        for (takesMs in listOf(0L, 10L, 200L)) Bard(this, TestDisk(folder.newFolder())).run {
            plays(5 * SECOND) { minutes(NOON + 10 * MIN) }
            session.pause()
            pass(HOUR)
            drive.takesMs = takesMs
            session.play()
            assertNull(playback.sleep)
            pass(3 * takesMs + 200)
            assertEquals("$takesMs", PlayState.Playing, state)
            assertEquals(1f, engine.volume)
            pass(5 * MIN)
            assertEquals("$takesMs", PlayState.Playing, state)
        }
    }

    /** It comes with the hand-off, and ran out a moment before that was taken. */
    @Test fun aTimerThatRanOutJustBeforeDoesNotEndPlayEither() = bard {
        iPadWentOn { minutes(NOON - 5 * SECOND) }
        drive.takesMs = 200
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        assertEquals("f3", PARTS[playback.shown!!.second.partIndex])
        assertNull(playback.sleep)
    }

    @Test fun aTimerThatRunsOnEndsTheSoundAfterTheLook() = bard {
        iPadWentOn { minutes(NOON + MIN) }
        drive.takesMs = 200
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        assertEquals(Sleep.Minutes(NOON + MIN), playback.sleep)
        pass(MIN)
        assertEquals(PlayState.Paused, state)
        assertNull(playback.sleep)
    }

    /** Nothing was heard since Play, so nothing ends: it plays on without a timer, as when it ran out before Play. */
    @Test fun aTimerThatRunsOutDuringTheLookIsGone() = runTest {
        for (leftMs in listOf(1L, 100L, 599L)) Bard(this, TestDisk(folder.newFolder())).run {
            iPadWentOn { minutes(NOON + leftMs) }
            drive.takesMs = 200
            session.play()
            pass(5 * MIN)
            assertEquals("$leftMs", PlayState.Playing, state)
            assertEquals(1f, engine.volume)
            assertNull(playback.sleep)
        }
    }

    @Test fun whatItCannotFollowIsLeftForTheScreens() = bard {
        ready()
        val elsewhere = record("f1", 7 * MIN, isoOf(NOON - 5 * MIN), "ipad").copy(partFileId = "f9")
        drive.put(elsewhere)
        session.play()
        pass(100)
        assertAt("f1", START)
        pass(20 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals(elsewhere, drive.record)
        playback.shown().await()
        val back = playback.takeBack().await().place!!
        assertEquals("f1" to keep.state!!.handoff!!.base, back.kept!!.run { partFileId to base })
        assertNull(back.moved)
        // So the screens look again themselves.
        assertNull(back.live!!.lookedAtMs)
    }

    /** The phone never had a place for the book, as when it was opened without a connection. */
    @Test fun withoutARecordItLooksWhateverThePause() = bard {
        opens()
        assertTrue(playback.putHandoff(handoff()).await())
        assertTrue(playback.load(PARTS, 0, 0))
        leaves()
        drive.put(theirs)
        session.play()
        pass(200)
        assertEquals("load f3 ${7 * MIN - 2 * SECOND}", engine.log.last())
        assertNull(keep.state!!.moved!!.from)
    }

    /** The screens loaded it a moment ago: they have looked themselves. */
    @Test fun aPlaceThatWasJustLoadedIsNoLongPause() = bard {
        opens()
        assertTrue(playback.putHandoff(handoff(record(), drive.put(record()))).await())
        assertTrue(playback.load(PARTS, 0, 10 * MIN))
        leaves()
        drive.requests.clear()
        pass(MIN)
        session.play()
        pass(200)
        assertEquals(0, drive.requests.size)
    }

    @Test fun aPlaceThatWasJustChosenIsNoLongPause() = bard {
        val chosen = record("f3", 5 * MIN, isoOf(NOON - 30 * SECOND))
        handOver(handoff(chosen, drive.put(record())) { put("goTo", goTo(4)).put("latestAt", chosen.listenedAt) })
        drive.requests.clear()
        session.play()
        pass(200)
        assertEquals("f3", PARTS[playback.shown!!.second.partIndex])
        assertEquals(0, drive.requests.size)
    }

    @Test fun aLookIsNotOneForAnotherBook() = bard {
        iPadWentOn()
        session.play()
        pass(200)
        assertNotNull(playback.live()!!.lookedAtMs)
        playback.shown()
        playback.takeBack().await()
        assertTrue(playback.load(listOf("f1", "f2"), 0, 0))
        assertNull(playback.live()!!.lookedAtMs)
    }

    /** The choice comes first; a look after it knows its time. */
    @Test fun theLookComesAfterTheChosenPlace() = runTest {
        val chosen = record("f3", 5 * MIN, isoOf(NOON - 2 * HOUR))
        for (iPadMs in listOf(NOON - 3 * HOUR, NOON - 5 * MIN)) {
            Bard(this, TestDisk(folder.newFolder())).run {
                handOver(handoff(chosen, drive.put(record())) { put("goTo", goTo(4)).put("latestAt", chosen.listenedAt) })
                drive.put(record("f2", 7 * MIN, isoOf(iPadMs), "ipad"))
                drive.takesMs = 10
                session.play()
                pass(15)
                assertEquals(4L, keep.state!!.done)
                assertEquals(emptyList<String>(), engine.log)
                pass(200)
                assertAt(if (iPadMs < NOON - 2 * HOUR) "f3" else "f2", if (iPadMs < NOON - 2 * HOUR) 5 * MIN else 7 * MIN - 2 * SECOND)
            }
        }
    }

    // ---- on the way to the sound

    @Test fun itStaysAwakeFromPlayToTheSound() = bard {
        iPadWentOn()
        assertFalse(awake)
        session.play()
        assertTrue(awake)
        pass(100)
        assertTrue(awake)
        pass(100)
        assertEquals(PlayState.Playing, state)
        assertFalse(awake)
        session.pause()
        engine.offline = true
        engine.unload()
        session.play()
        pass(SILENT_MS + SECOND)
        assertEquals(Trouble.NoConnection, playback.problem)
        assertFalse(awake)
    }

    // ---- saving and sending

    @Test fun savesEveryFifteenSecondsAndSendsNowAndThen() = bard {
        plays()
        assertNull(kept)
        pass(14 * SECOND)
        assertNull(kept)
        pass(2 * SECOND)
        assertKept("f1", START + 15 * SECOND)
        val first = drive.writes.size
        pass(100 * SECOND)
        assertEquals(first, drive.writes.size)
        pass(30 * SECOND)
        assertEquals(first + 1, drive.writes.size)
    }

    @Test fun aPauseSavesAndSends() = bard {
        plays(5 * SECOND)
        drive.takesMs = 10
        val at = clock.nowMs()
        session.pause()
        now()
        assertKept("f1", START + 5 * SECOND)
        assertEquals(isoOf(at), keep.state!!.kept!!.listenedAt)
        pass(SECOND)
        assertEquals("f1", drive.record!!.partFileId)
        assertEquals(isoOf(at), drive.record!!.listenedAt)
        assertEquals(PlayState.Paused, state)
        // A second pause is none.
        session.pause()
        pass(SECOND)
        assertEquals(isoOf(at), drive.record!!.listenedAt)
    }

    @Test fun aSeekSavesALoadDoesNot() = bard {
        opens()
        playback.putHandoff(handoff(record(), drive.put(record()))).await()
        playback.load(PARTS, 0, 10 * MIN)
        pass(SECOND)
        leaves()
        pass(MIN)
        assertNull(kept)
        session.forward()
        now()
        assertKept("f1", 10 * MIN + 30 * SECOND)
    }

    @Test fun aNewFileSaves() = bard {
        plays { getJSONObject("record").put("partOffsetMs", HOUR - 5 * SECOND) }
        pass(16 * SECOND)
        assertKept("f2", 0)
        assertEquals(listOf(0), page.ended)
    }

    @Test fun positionsComeFourTimesASecondWithTheirTime() = bard {
        plays()
        page.positions.clear()
        val from = clock.nowMs()
        pass(10 * SECOND)
        assertEquals(40, page.positions.size)
        page.positions.forEach { (spot, atMs) -> assertEquals(START + atMs - from, spot.offsetMs) }
    }

    @Test fun theBookEndsFinishedWithItsPlace() = bard {
        // The file is shorter than the hand-off says.
        engine.lengths["f3"] = 50 * MIN
        plays { getJSONObject("record").put("partFileId", "f3").put("partOffsetMs", 50 * MIN - 5 * SECOND) }
        pass(16 * SECOND)
        assertEquals(PlayState.Ended, state)
        assertEquals("f3" to 50 * MIN, kept)
        assertTrue(drive.record!!.finished)
        assertEquals(listOf(2), page.ended)
        assertTrue(playback.live()!!.finished)
        // Play has the last file once more, as in the web app.
        engine.log.clear()
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        assertAt("f3", SECOND)
    }

    // ---- places past the end

    @Test fun aPlacePastTheEndDoesNotEndTheFileOrTheBook() = bard {
        for (file in listOf("f1", "f3")) {
            engine.lengths[file] = 20 * MIN
            opens()
            playback.putHandoff(handoff(record(file, 40 * MIN), null) { put("latestAt", isoOf(clock.nowMs())) }).await()
            playback.load(PARTS, PARTS.indexOf(file), 40 * MIN)
            pass(SECOND)
            leaves()
            session.play()
            pass(2 * SECOND)
            assertAt(file, 20 * MIN - 8 * SECOND)
            session.pause()
            now()
        }
        assertEquals(emptyList<Int>(), page.ended)
    }

    @Test fun forwardPastTheEndDoesNotGoBack() = bard {
        engine.lengths["f1"] = 10 * MIN + 5 * SECOND
        plays(12 * SECOND) { getJSONObject("book").put("read", false) }
        assertAt("f1", 10 * MIN + 2 * SECOND)
        session.forward()
        assertAt("f1", 10 * MIN + 2 * SECOND)
    }

    @Test fun aFileThatChangedGoesOnInsideTheNewOne() = bard {
        plays(20 * SECOND)
        engine.fail(Trouble.FileChanged)
        pass(SECOND)
        assertEquals(PlayState.Paused to Trouble.FileChanged, state to playback.problem)
        assertKept("f1", START + 20 * SECOND)
        engine.lengths["f1"] = 5 * MIN
        engine.log.clear()
        session.play()
        pass(3 * SECOND)
        assertEquals("load", engine.log.first().substringBefore(" "))
        assertAt("f1", 5 * MIN - 7 * SECOND)
        assertEquals(emptyList<Int>(), page.ended)
        assertNull(playback.problem)
    }

    /** It would start at 0, and that would become the place. */
    @Test fun aFileThatCantBeSoughtKeepsItsPlace() = bard {
        engine.fixed += "f1"
        ready()
        session.play()
        pass(MIN)
        assertEquals(PlayState.Error to Trouble.CantPlay, state to playback.problem)
        assertEquals(emptyList<Any>(), engine.heard)
        assertAt("f1", 10 * MIN)
        assertNull(kept)
    }

    /** The length is a guess, and nothing tells where a place past it is. The end of the guess must not become the place. */
    @Test fun aPlaceThatCantBeReachedStays() = bard {
        engine.unreachableFrom["f1"] = 5 * MIN
        ready()
        session.play()
        pass(MIN)
        assertEquals(PlayState.Error to Trouble.CantPlay, state to playback.problem)
        assertEquals(emptyList<Any>(), engine.heard)
        assertAt("f1", 10 * MIN)
        assertNull(kept)
    }

    @Test fun aSkipToAPlaceThatCantBeReachedKeepsThatPlace() = bard {
        engine.unreachableFrom["f1"] = 10 * MIN + 5 * SECOND
        plays(30 * SECOND)
        val heard = engine.heard.size
        session.back()
        pass(MIN)
        assertEquals(PlayState.Error to Trouble.CantPlay, state to playback.problem)
        assertAt("f1", 10 * MIN + 10 * SECOND)
        assertKept("f1", 10 * MIN + 10 * SECOND)
        assertEquals(heard + 1, engine.heard.size)
        // Back to where it can be found again.
        session.back()
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        assertAt("f1", 10 * MIN - SECOND) // with the step back after a minute
    }

    /** The audio stands past the guess, where it can't be found again: so there is no step back after the pause. */
    @Test fun whereItCantSeekItPlaysOnWithoutAStepBack() = bard {
        engine.unreachableFrom["f1"] = 10 * MIN + 5 * SECOND
        plays(30 * SECOND)
        session.pause()
        pass(2 * MIN)
        engine.log.clear()
        session.play()
        pass(5 * SECOND)
        assertEquals(PlayState.Playing to null, state to playback.problem)
        assertEquals(emptyList<String>(), engine.log)
        assertAt("f1", 10 * MIN + 25 * SECOND)
    }

    @Test fun whenTheStepBackFailsItStaysSilentAtItsPlace() = bard {
        engine.unreachableFrom["f1"] = 10 * MIN + 5 * SECOND
        engine.tellsTooLate = true
        plays(30 * SECOND)
        session.pause()
        pass(2 * MIN)
        engine.log.clear()
        val heard = engine.heard.size
        session.play()
        pass(MIN)
        assertEquals(PlayState.Error to Trouble.CantPlay, state to playback.problem)
        assertFalse(playback.wantsSound)
        assertFalse("opened anew", engine.log.any { it.startsWith("load") })
        assertEquals(heard, engine.heard.size)
        assertAt("f1", 10 * MIN + 20 * SECOND)
        assertKept("f1", 10 * MIN + 20 * SECOND)
    }

    /** The listener skips on while the file is still being opened: it ends before that. */
    @Test fun aSkipPastTheEndOnTheWayGoesToTheRealEnd() = bard {
        engine.lengths["f1"] = 10 * MIN + 5 * SECOND
        engine.opensInMs = 10 * SECOND
        ready { getJSONObject("book").put("read", false) }
        session.play()
        pass(SECOND)
        session.forward()
        assertAt("f1", 10 * MIN + 20 * SECOND)
        pass(12 * SECOND)
        assertEquals(PlayState.Playing, state)
        assertAt("f1", 9 * MIN + 57 * SECOND)
        assertEquals(emptyList<Int>(), page.ended)
    }

    // ---- skips and seeks

    @Test fun aSkipCrossesFilesOnlyWithRealLengths() = bard {
        plays { getJSONObject("record").put("partOffsetMs", HOUR - 5 * SECOND) }
        session.forward()
        pass(200)
        assertAt("f2", 15 * SECOND)
        assertEquals(PlayState.Playing, state)
        session.back()
        session.back()
        pass(200)
        assertAt("f1", HOUR - 5 * SECOND)
    }

    @Test fun withAGuessedLengthASkipStaysInTheFile() = bard {
        engine.lengths["f1"] = 2 * HOUR
        plays { getJSONObject("record").put("partOffsetMs", HOUR - 5 * SECOND); getJSONObject("book").put("read", false) }
        session.forward()
        pass(200)
        assertAt("f1", HOUR + 15 * SECOND)
        assertEquals(PlayState.Playing, state)
        repeat(400) { session.back() }
        now()
        assertAt("f1", 0)
    }

    @Test fun aSeekInTheChapterFindsTheFile() = bard {
        plays { chapters(0, 30 * MIN, 90 * MIN); getJSONObject("record").put("partOffsetMs", 40 * MIN) }
        session.seekInChapter(45 * MIN)
        pass(200)
        assertAt("f2", 15 * MIN)
        assertKept("f2", 15 * MIN)
    }

    // ---- the look in Drive before a late skip

    /** The last process was at 10 minutes; since then the iPad was 7 minutes into the third file. */
    private suspend fun TestScope.closed(change: JSONObject.() -> Unit = {}, work: suspend Bard.() -> Unit) {
        val disk = TestDisk(folder.newFolder())
        val before = Bard(this, disk).apply { iPadWentOn(change) }
        Bard(this, disk, before.drive).run {
            drive.takesMs = 10
            keep.read().await()
            work()
        }
    }

    /** The book is still loaded, an hour after a pause. */
    private suspend fun Bard.pausedLongAgo() {
        plays(20 * SECOND)
        session.pause()
        pass(HOUR)
        drive.put(theirs.copy(listenedAt = isoOf(clock.nowMs() - 5 * MIN)))
        drive.takesMs = 10
        drive.requests.clear()
        engine.log.clear()
    }

    /** On disk, and nowhere else by now. */
    private suspend fun Bard.assertOnDisk(file: String, ms: Long) {
        playback.placeOnDisk()
        val onDisk = Bard(test, testDisk)
        onDisk.keep.read().await()
        onDisk.assertKept(file, ms)
        assertAt(file, ms)
    }

    @Test fun aLateSkipGoesFromTheNewerPlace() = runTest {
        val skips = listOf<Pair<Long, Bard.() -> Unit>>(-10 * SECOND to { session.back() }, 30 * SECOND to { session.forward() })
        for ((by, skip) in skips) {
            val work: suspend Bard.() -> Unit = {
                skip()
                assertOnDisk("f3", 7 * MIN + by)
                assertEquals("f1", keep.state!!.moved!!.from!!.partFileId) // for Undo
                playback.sendPlace()!!.await()
                assertEquals(Triple("phone", "f3", 7 * MIN + by), drive.record!!.run { Triple(deviceId, partFileId, partOffsetMs) })
                assertFalse(playback.wantsSound || awake)
                assertEquals(emptyList<Any>(), engine.log.filter { it.startsWith("load") })
            }
            closed(work = work)
            Bard(this, TestDisk(folder.newFolder())).run {
                pausedLongAgo()
                work()
            }
        }
    }

    @Test fun aLateSkipWithoutAnAnswerGoesFromHere() = runTest {
        val wrongs = listOf<Bard.() -> Unit>({ drive.refuse = { 503 } }, { google.fails = true }, { drive.takesMs = HOUR })
        for (goesWrong in wrongs) closed {
            goesWrong()
            val from = clock.nowMs()
            session.back()
            assertOnDisk("f1", START)
            assertTrue(clock.nowMs() - from <= 2_000)
            val sending = playback.sendPlace()!!
            now()
            assertTrue(retry.isSet)
            // The place of just now counts for more than all that Drive could say, so the next one need not ask.
            val second = clock.nowMs()
            session.back()
            assertOnDisk("f1", START - 10 * SECOND)
            assertEquals(second, clock.nowMs())
            sending.cancel()
            assertEquals(theirs, drive.record)
        }
    }

    @Test fun eachPressDuringTheLookOfASkipCounts() = runTest {
        for (atMs in listOf(0L, 15L)) closed {
            session.back()
            pass(atMs)
            session.back()
            assertOnDisk("f3", 7 * MIN - 20 * SECOND)
            assertEquals(3, drive.requests.size)
        }
    }

    @Test fun aLateSkipLooksOnlyAsPlayDoes() = runTest {
        closed({ settings("followLastPosition", false) }) {
            session.back()
            assertOnDisk("f1", START)
            assertEquals(0, drive.requests.size)
        }
    }

    @Test fun aSkipAfterAShortPauseOrDuringPlayDoesNotLook() = bard {
        plays(20 * SECOND)
        drive.requests.clear()
        session.back()
        assertAt("f1", START + 10 * SECOND)
        pass(SECOND)
        session.pause()
        pass(5 * SECOND)
        drive.requests.clear()
        pass(MIN - 5 * SECOND)
        session.back()
        assertAt("f1", START + SECOND) // at once
        pass(SECOND)
        assertEquals(0, drive.requests.size)
    }

    @Test fun playDuringTheLookOfASkipPlaysFromWhereItLeads() = runTest {
        for (atMs in listOf(0L, 5L, 15L, 25L)) for (answers in listOf(true, false)) closed {
            if (!answers) drive.takesMs = HOUR
            session.back()
            pass(atMs)
            session.play()
            pass(1)
            assertEquals(PlayState.Loading, state)
            assertEquals(emptyList<String>(), engine.log)
            pass(2_000)
            val (file, ms) = if (answers) "f3" to 7 * MIN - 10 * SECOND else "f1" to START
            assertEquals(listOf("load $file $ms"), engine.log)
            pass(200)
            assertEquals(PlayState.Playing, state)
            assertKept(file, ms)
        }
    }

    @Test fun twoSkipsAndAPlayDuringTheLook() = runTest {
        closed {
            session.back()
            session.back()
            session.play()
            pass(SECOND)
            assertEquals(PlayState.Playing, state)
            assertEquals(2, playback.live()!!.partIndex)
            assertTrue("${playback.live()!!.offsetMs}", playback.live()!!.offsetMs in 7 * MIN - 20 * SECOND..7 * MIN - 19 * SECOND)
            assertKept("f3", 7 * MIN - 20 * SECOND)
            assertFalse(awake)
        }
    }

    /** Pause takes back the Play, and not the skip before it. */
    @Test fun aPauseDuringTheLookOfASkipLeavesTheSkip() = runTest {
        for (plays in listOf(true, false)) closed {
            session.back()
            pass(5)
            if (plays) session.play()
            pass(5)
            session.pause()
            assertOnDisk("f3", 7 * MIN - 10 * SECOND)
            pass(SECOND)
            assertFalse(playback.wantsSound || awake)
            assertEquals(emptyList<String>(), engine.log)
        }
    }

    /** What the listener chose last wins. */
    @Test fun aSeekDuringTheLookOfASkipWins() = runTest {
        closed {
            session.back()
            pass(15)
            session.seekInChapter(20 * MIN)
            assertOnDisk("f1", 20 * MIN)
            pass(SECOND)
            assertKept("f1", 20 * MIN)
            assertNull(keep.state!!.moved)
        }
    }

    /** [act] at every moment of the look of two skips, also in the middle of the step on disk that makes the move. */
    private suspend fun TestScope.duringASkip(act: suspend Bard.() -> Unit, then: suspend Bard.() -> Unit) {
        for (at in listOf<Any>(0L, 5L, 15L, 25L, 29L, "write", "folder")) try {
            closed {
                if (at is String) testDisk.onStep = {
                    if (it == at) {
                        testDisk.onStep = {}
                        runBlocking { act() }
                    }
                }
                session.back()
                session.back()
                pass(at as? Long ?: 40)
                if (at is Long) act()
                pass(3 * SECOND)
                assertFalse(playback.wantsSound || awake)
                assertEquals(theirs, drive.record)
                then()
            }
        } catch (e: Throwable) {
            throw AssertionError("at $at: ${e.message}", e)
        }
    }

    @Test fun signingOutDuringTheLookOfASkipWritesNoPlace() = runTest {
        duringASkip({ playback.signOut() }) {
            assertNull(kept)
            assertNull(playback.lastBook)
            assertNull(playback.live())
            assertNull(keep.state!!.handoff)
        }
    }

    @Test fun theScreensTakingOverDuringTheLookOfASkipWriteNoPlace() = runTest {
        var given: Deferred<GivenBack>? = null
        duringASkip({
            playback.shown()
            given = playback.takeBack()
        }) {
            // The player and the place belong together.
            val back = given!!.await()
            back.place!!.run {
                assertNull(kept)
                assertNull(moved)
                assertNull(known)
                assertEquals(Spot(0, 10 * MIN), live!!.run { Spot(partIndex, offsetMs) })
            }
            assertNull(playback.returned(back.id).await())
        }
    }

    @Test fun anotherBookDuringTheLookOfASkipStays() = runTest {
        duringASkip({
            playback.shown()
            val back = playback.takeBack()
            test.backgroundScope.launch {
                assertNull(playback.returned(back.await().id).await())
                check(playback.load(listOf("x"), 0, 5))
            }
        }) {
            assertNull(kept)
            assertEquals(listOf("x") to 5L, playback.live()!!.run { fileIds to offsetMs })
        }
    }

    /** Of an earlier visit. It is answered with the place, as `takeBack` is. */
    @Test fun aLateConfirmationEndsTheLookOfASkip() = runTest {
        closed {
            session.back()
            pass(15)
            playback.shown()
            playback.returned(77).await()!!.place!!.run {
                assertNull(kept)
                assertNull(moved)
                assertEquals(0, live!!.partIndex)
            }
        }
    }

    /** Native can't look then, and from the old place the skip would count for more than the iPad's. */
    @Test fun aLateSkipWhileTheScreensTakeOverWritesNoPlace() = runTest {
        closed {
            playback.shown()
            val back = playback.takeBack().await()
            session.back()
            pass(SECOND)
            assertNull(kept)
            assertNull(playback.returned(back.id).await())
        }
    }

    /** Then Play looks by itself, and Bard waits for that. */
    @Test fun openedDuringTheLookOfASkipWithAPlay() = runTest {
        closed {
            session.back()
            pass(5)
            session.play()
            pass(5)
            playback.shown()
            val back = playback.takeBack()
            pass(SECOND)
            back.await().place!!.run {
                assertNull(kept)
                assertEquals(theirs, known!!.record)
                assertEquals(Spot(2, 7 * MIN) to true, live!!.run { Spot(partIndex, offsetMs) to playing })
            }
        }
    }

    // ---- the sleep timer

    @Test fun theTimerFadesStopsSavesAndSends() = bard {
        plays { put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + MIN)) }
        pass(54 * SECOND)
        assertEquals(1f, engine.volume, 0.5f)
        assertTrue(engine.volume < 1f)
        pass(6 * SECOND)
        assertEquals(PlayState.Paused, state)
        assertNull(playback.sleep)
        assertEquals(1f, engine.volume)
        assertAt("f1", START + MIN)
        pass(SECOND)
        assertEquals("f1", drive.record!!.partFileId)
        // And it is over: it does not come back with the same hand-off.
        session.play()
        pass(5 * MIN)
        assertEquals(PlayState.Playing, state)
    }

    @Test fun theEndOfTheChapterStopsItThere() = bard {
        plays { chapters(0, 11 * MIN); put("sleep", JSONObject().put("kind", "endOfChapter")) }
        pass(2 * MIN)
        assertEquals(PlayState.Paused, state)
        assertTrue(playback.shown!!.second.offsetMs in 11 * MIN..11 * MIN + 50)
        session.play()
        pass(MIN)
        assertEquals(PlayState.Playing, state)
    }

    @Test fun theEndOfTheChapterAtTheEndOfAFile() = bard {
        plays {
            chapters(0, HOUR)
            put("sleep", JSONObject().put("kind", "endOfChapter"))
            getJSONObject("record").put("partOffsetMs", HOUR - 20 * SECOND)
        }
        pass(MIN)
        assertEquals(PlayState.Paused, state)
        assertEquals("f2" to 0L, kept)
        assertEquals(1f, engine.volume)
    }

    @Test fun theEndOfALaterChapterStopsItThere() = bard {
        plays { chapters(0, 11 * MIN, 13 * MIN, 30 * MIN); put("sleep", JSONObject().put("kind", "endOfChapter").put("chapter", 1)) }
        assertEquals(Sleep.EndOfLater(1), playback.sleep)
        assertEquals(1, playback.live()!!.toJson().getJSONObject("sleep").getInt("chapter"))
        pass(2 * MIN)
        assertEquals(PlayState.Playing, state)
        pass(2 * MIN)
        assertEquals(PlayState.Paused, state)
        assertTrue(playback.shown!!.second.offsetMs in 13 * MIN..13 * MIN + 50)
    }

    /** Past its chapter it ends with the one that plays. */
    @Test fun aSeekPastTheChapterOfTheTimer() = bard {
        plays { chapters(0, 11 * MIN, 12 * MIN, 14 * MIN); put("sleep", JSONObject().put("kind", "endOfChapter").put("chapter", 1)) }
        while (playback.shown!!.second.offsetMs < 12 * MIN) { session.forward(); now() }
        pass(3 * MIN)
        assertEquals(PlayState.Paused, state)
        assertTrue(playback.shown!!.second.offsetMs in 14 * MIN..14 * MIN + 50)
    }

    // ---- the timer that starts by itself at night

    private fun minuteOfDay(ms: Long) = Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).run { hour * 60 + minute }
    private fun night(minutes: Int, notBeforeMs: Long = 0) = PhoneSettings(
        resumeAfterCall = true, pauseOnUnplug = true,
        bedtime = Bedtime(minuteOfDay(NOON - HOUR), minuteOfDay(NOON + HOUR), minutes, notBeforeMs),
    )

    @Test fun atNightTheTimerStartsByItself() = bard {
        playback.setPhone(night(2)).await()
        plays(SECOND)
        assertTrue(playback.sleep is Sleep.Minutes)
        pass(2 * MIN)
        assertEquals(PlayState.Paused, state)
        assertNull(playback.sleep)
        session.play()
        pass(MIN)
        assertTrue(playback.sleep is Sleep.Minutes)
        pass(HOUR)
        assertEquals(PlayState.Paused, state)
        session.play()
        pass(3 * MIN) // the night is over
        assertNull(playback.sleep)
        assertEquals(PlayState.Playing, state)
    }

    @Test fun whoSwitchesItOffHasNoneThatNight() = bard {
        playback.setPhone(night(15)).await()
        plays(SECOND)
        repeat(4) { session.nextSleep() }
        assertNull(playback.sleep)
        pass(20 * MIN)
        assertEquals(PlayState.Playing, state)
        assertNull(playback.sleep)
        assertTrue(playback.live()!!.toJson().getBoolean("nightOff"))
        playback.setPhone(night(15, NOON + 30 * MIN)).await()
        pass(SECOND)
        assertNull(playback.sleep)
        pass(10 * MIN)
        assertNotNull(playback.sleep)
    }

    @Test fun whileTheScreensOwnTheBookNoTimerStartsHere() = bard {
        playback.setPhone(night(2)).await()
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        pass(5 * SECOND)
        assertNull(playback.sleep)
    }

    @Test fun aSeekMovesTheEndOfTheChapter() = bard {
        plays { chapters(0, 11 * MIN, 30 * MIN); put("sleep", JSONObject().put("kind", "endOfChapter")) }
        repeat(3) { session.forward() }
        pass(5 * MIN)
        assertEquals(PlayState.Playing, state)
        assertNotNull(playback.sleep)
    }

    @Test fun theButtonSetsTheTimerAndEndsTheFade() = bard {
        plays { put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + 30 * SECOND)) }
        pass(25 * SECOND)
        assertTrue(engine.volume < 1f)
        session.nextSleep()
        assertEquals(1f, engine.volume)
        assertEquals(Sleep.Minutes(clock.nowMs() + 30 * MIN), playback.sleep)
    }

    private fun JSONObject.scenes(vararg starts: Long) { getJSONObject("book").put("scenes", JSONArray(starts.toList())) }

    @Test fun aTimerOfMinutesWaitsForTheEndOfTheScene() = bard {
        plays {
            scenes(0, 5 * MIN, START + 4 * MIN, START + 9 * MIN)
            put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + 2 * MIN))
        }
        pass(3 * MIN)
        assertEquals(PlayState.Playing, state)
        val left = (playback.sleep as Sleep.Minutes).endsAtMs - clock.nowMs()
        assertTrue("$left", left in MIN - SECOND..MIN + SECOND)
        pass(50 * SECOND)
        assertEquals(1f, engine.volume, 0.1f)
        pass(12 * SECOND)
        assertEquals(PlayState.Paused, state)
        assertNull(playback.sleep)
        assertEquals(1f, engine.volume)
        assertKept("f1", START + 4 * MIN)
    }

    @Test fun orEndsByTheClockWhenNobodyWantsToWait() = bard {
        plays {
            scenes(0, START + 4 * MIN)
            settings("waitForScene", false)
            put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + 2 * MIN))
        }
        pass(2 * MIN + SECOND)
        assertEquals(PlayState.Paused, state)
    }

    @Test fun afterDaysItStartsWithTheScene() = bard {
        plays { scenes(0, 8 * MIN, 30 * MIN) }
        pass(5 * MIN)
        session.pause()
        now()
        pass(3 * 24 * HOUR)
        session.play()
        pass(engine.opensInMs + 100)
        assertEquals(PlayState.Playing, state)
        assertAt("f1", 8 * MIN)
    }

    // ---- "Fell asleep?"

    private fun Bard.assertNap(set: Long, touched: Long, stopped: Long, file: String = "f1") {
        val nap = playback.takeNap()!!
        assertEquals("b1", nap.bookId)
        for ((found, ms) in listOf(nap.set to set, nap.touched to touched, nap.stopped to stopped)) {
            assertTrue("expected $ms, was $found", found.fileId == file && found.offsetMs in ms - 300..ms + 300)
        }
        assertNull(playback.takeNap()) // it is given once
    }

    @Test fun aTimerThatRanOutLeavesWhereItWasSetAndLastTouched() = bard {
        plays(5 * SECOND)
        session.nextSleep()
        pass(5 * MIN)
        playback.touched()
        assertNull(playback.takeNap())
        pass(11 * MIN)
        assertEquals(PlayState.Paused, state)
        assertNap(START + 5 * SECOND, START + 5 * MIN + 5 * SECOND, START + 15 * MIN + 5 * SECOND)
    }

    @Test fun aTimerOfTheScreensCountsFromWhereItWasSetThere() = bard {
        fun spot(ms: Long) = JSONObject().put("fileId", "f1").put("offsetMs", ms)
        plays {
            put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + 3 * MIN))
            put("awake", JSONObject().put("set", spot(4 * MIN)).put("touched", spot(6 * MIN)))
        }
        val live = playback.live()!!.awake!!
        assertEquals(4 * MIN, live.set.offsetMs)
        assertTrue("$live", live.touched.offsetMs == 10 * MIN) // Play was pressed there
        pass(4 * MIN)
        assertEquals(4 * MIN, playback.takeNap()!!.set.offsetMs)
    }

    /** An older Bard's hand-off doesn't say. */
    @Test fun withoutThatItCountsFromWhereNativeTookOver() = bard {
        plays { put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + 3 * MIN)) }
        pass(4 * MIN)
        playback.takeNap()!!.run {
            assertTrue("$set", set.offsetMs in START..10 * MIN)
            assertTrue("$stopped", stopped.offsetMs in START + 3 * MIN - SECOND..START + 3 * MIN + SECOND)
        }
    }

    @Test fun aSkipAndAShakeAreTouchesAndKeepWhereItWasSet() = bard {
        plays()
        session.nextSleep()
        pass(2 * MIN)
        assertTrue(session.extendSleep())
        pass(MIN)
        session.back()
        val here = playback.shown!!.second.offsetMs
        pass(25 * MIN)
        assertEquals(PlayState.Paused, state)
        assertNap(START, here, here + 22 * MIN)
    }

    @Test fun theEndOfTheChapterLeavesOneToo() = bard {
        plays { chapters(0, 14 * MIN) }
        repeat(4) { session.nextSleep() }
        assertEquals(Sleep.EndOfChapter, playback.sleep)
        pass(5 * MIN)
        assertEquals(PlayState.Paused, state)
        assertNap(START, START, 14 * MIN)
    }

    /** The night is long, and Android may have ended the process in it. */
    @Test fun itOutlivesTheProcessButNotASignOut() = runTest {
        val disk = disk()
        Bard(this, disk).run { plays(); session.nextSleep(); pass(16 * MIN) }
        assertNotNull(disk.nap)
        assertNotNull(Bard(this, disk).playback.takeNap())
        assertNull(disk.nap)
        Bard(this, disk).run {
            plays()
            session.nextSleep()
            pass(16 * MIN)
            assertNotNull(disk.nap)
            playback.signOut().await()
        }
        assertNull(disk.nap)
    }

    @Test fun aPauseOrATimerThatIsOffLeavesNothing() = bard {
        plays()
        playback.touched()
        session.nextSleep()
        pass(MIN)
        session.pause()
        pass(20 * MIN)
        assertNull(playback.takeNap())
    }

    // ---- the shake

    @Test fun aShakeAddsTenMinutesAndEndsTheFade() = bard {
        plays { put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + 30 * SECOND)) }
        pass(25 * SECOND)
        assertTrue(engine.volume < 1f)
        assertTrue(playback.feelsShakes)
        assertTrue(session.extendSleep())
        assertEquals(1f, engine.volume)
        assertEquals(Sleep.Minutes(NOON + 30 * SECOND + 10 * MIN), playback.sleep)
        pass(9 * MIN)
        assertEquals(PlayState.Playing, state)
        pass(2 * MIN)
        assertEquals(PlayState.Paused, state)
    }

    /** At double speed the rest of the chapter takes half the time. */
    @Test fun aShakeAtTheEndOfTheChapterCountsWhatIsLeftOfIt() = bard {
        plays {
            chapters(0, 14 * MIN - 10 * SECOND)
            put("sleep", JSONObject().put("kind", "endOfChapter")).put("speed", 2)
            getJSONObject("record").put("speed", 2)
        }
        assertTrue(session.extendSleep())
        val left = (playback.sleep as Sleep.Minutes).endsAtMs - clock.nowMs()
        assertTrue("$left", left in 12 * MIN - SECOND..12 * MIN + SECOND)
    }

    @Test fun shakesAreFeltOnlyWithSoundATimerAndTheSetting() = bard {
        plays()
        assertFalse(playback.feelsShakes)
        assertFalse(session.extendSleep())
        session.nextSleep()
        assertTrue(playback.feelsShakes)
        val phone = PhoneSettings(resumeAfterCall = true, pauseOnUnplug = true, shake = false)
        var told = 0
        playback.add(object : PlaybackListener { override fun changed() { told++ } })
        playback.setPhone(phone).await()
        assertFalse(playback.feelsShakes)
        assertTrue(told > 0) // whoever listens to the sensor hears of it
        assertFalse(session.extendSleep())
        playback.setPhone(phone.copy(shake = true)).await()
        assertTrue(playback.feelsShakes)
        session.pause()
        assertFalse(playback.feelsShakes)
        assertFalse(session.extendSleep())
    }

    @Test fun whileTheScreensOwnTheBookTheyExtendTheTimer() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        val timer = Sleep.Minutes(NOON + 30 * MIN)
        playback.setSleep(timer)
        pass(5 * SECOND)
        assertTrue(session.extendSleep())
        assertEquals(listOf<Action>(Action.ExtendSleep), page.actions)
        assertEquals(timer, playback.sleep)
        page.takesActions = false
        assertTrue(session.extendSleep())
        assertEquals(Sleep.Minutes(NOON + 40 * MIN), playback.sleep)
    }

    @Test fun anInterruptionDuringTheFade() = bard {
        plays { put("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", NOON + 30 * SECOND)) }
        pass(23 * SECOND)
        engine.suspend(true)
        pass(3 * SECOND)
        engine.suspend(false)
        pass(500)
        assertEquals(PlayState.Playing, state)
        assertTrue(engine.volume in 0.2f..0.45f)
        engine.suspend(true)
        // It runs out meanwhile, so no sound comes back in the night.
        pass(MIN)
        engine.suspend(false)
        pass(MIN)
        assertEquals(PlayState.Paused, state)
        assertEquals(1f, engine.volume)
    }

    // ---- interruptions

    @Test fun aShortSoundSuspendsAndItGoesOn() = bard {
        plays(20 * SECOND)
        val sent = drive.requests.size
        engine.suspend(true)
        pass(2 * HOUR)
        assertEquals(PlayState.Playing, state)
        assertTrue(playback.isSuspended)
        assertKept("f1", START + 20 * SECOND)
        assertEquals(sent, drive.requests.size)
        engine.suspend(false)
        pass(SECOND)
        // The words that were cut off come again, and more of them after so long.
        assertAt("f1", START + 11 * SECOND)
    }

    @Test fun afterSpokenDirectionsTheLastWordsComeAgain() = bard {
        plays(20 * SECOND)
        engine.suspend(true)
        pass(4 * SECOND)
        engine.buffersMs = 500
        engine.suspend(false)
        pass(100)
        assertTrue("seek f1 ${START + 17 * SECOND}" in engine.log)
        // Until there is sound the place is the one that was reached.
        playback.halted()
        now()
        assertKept("f1", START + 20 * SECOND)
    }

    @Test fun afterSpokenDirectionsItPlaysOnFromTheLastWords() = bard {
        plays(20 * SECOND)
        engine.suspend(true)
        pass(4 * SECOND)
        engine.suspend(false)
        pass(SECOND)
        assertAt("f1", START + 18 * SECOND)
        assertEquals(PlayState.Playing, state)
    }

    @Test fun anInterruptionAtTheVeryStartGoesNoFurtherBack() = bard {
        plays(SECOND) { put("goTo", goTo(1, "f1", 0)) }
        engine.suspend(true)
        pass(SECOND)
        engine.suspend(false)
        pass(SECOND)
        assertAt("f1", SECOND)
    }

    @Test fun afterACallItGoesOnOnlyWhenWanted() = bard {
        plays(20 * SECOND) { settings("resumeAfterCall", false) }
        engine.suspend(true)
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        mode = IN_CALL
        pass(SECOND)
        assertEquals(PlayState.Paused, state)
        engine.suspend(false)
        pass(MIN)
        assertEquals(PlayState.Paused, state)
        assertEquals(START + 20 * SECOND, drive.record!!.partOffsetMs)
    }

    @Test fun aPauseDuringACallHolds() = bard {
        plays(20 * SECOND)
        mode = IN_CALL
        engine.suspend(true)
        pass(SECOND)
        session.pause()
        assertEquals(PlayState.Paused, state)
        assertFalse(playback.isSuspended)
        engine.suspend(false)
        pass(MIN)
        assertEquals(PlayState.Paused, state)
        assertAt("f1", START + 20 * SECOND)
    }

    @Test fun unpluggedWhileSuspendedItStaysSilent() = bard {
        plays(20 * SECOND)
        engine.suspend(true)
        pass(SECOND)
        engine.halt()
        engine.suspend(false)
        pass(MIN)
        assertEquals(PlayState.Paused, state)
    }

    @Test fun unpluggingFollowsTheSetting() = bard {
        plays()
        assertTrue(engine.pauseOnUnplug)
        opens()
        playback.putHandoff(handoff { settings("pauseOnUnplug", false) }).await()
        assertFalse(engine.pauseOnUnplug)
    }

    /** The two settings of the phone, changed in Bard with no book open there: no hand-off tells of them. */
    @Test fun aSettingOfThePhoneCountsWithoutABookOpen() = bard {
        ready { settings("pauseOnUnplug", false) }
        opens()
        val before = keep.state!!
        playback.setPhone(PhoneSettings(resumeAfterCall = false, pauseOnUnplug = true)).await()
        assertEquals(before, keep.state!!.copy(phone = before.phone)) // the place and its owner are as they were
        assertEquals(Owner.Screens, keep.owner)
        leaves()
        session.play() // on the headset
        pass(5 * SECOND)
        assertEquals(PlayState.Playing, state)
        assertTrue(engine.pauseOnUnplug) // the headphones are pulled: ExoPlayer stops it
        engine.suspend(true)
        mode = IN_CALL
        pass(SECOND)
        assertEquals(PlayState.Paused, state)
    }

    @Test fun aSettingOfThePhoneCountsAtOnceWhoeverHasThePlace() = bard {
        plays()
        assertEquals(Owner.Native, keep.owner)
        playback.setPhone(PhoneSettings(resumeAfterCall = true, pauseOnUnplug = false)).await()
        assertFalse(engine.pauseOnUnplug)
        assertEquals(PlayState.Playing, state)
        opens()
        playback.setPhone(PhoneSettings(resumeAfterCall = true, pauseOnUnplug = true)).await()
        assertTrue(engine.pauseOnUnplug)
        // One that was made before the change, and arrives after it.
        playback.putHandoff(handoff { settings("pauseOnUnplug", false) }).await()
        assertTrue(engine.pauseOnUnplug)
    }

    /** The phone does not give the sound to Bard during a call: nothing was heard, so nothing moves. */
    @Test fun playDuringACallChangesNothing() = bard {
        ready()
        engine.refused = true
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Paused, state)
        assertAt("f1", 10 * MIN)
        assertNull(kept)
    }

    // ---- no connection

    @Test fun aGapShorterThanWhatIsLoadedIsNotHeard() = bard {
        engine.bufferMs = 3 * MIN
        plays(20 * SECOND)
        engine.offline = true
        pass(2 * MIN)
        engine.offline = false
        pass(MIN)
        assertEquals(PlayState.Playing, state)
        assertAt("f1", START + 200 * SECOND)
        assertEquals(emptyList<Any>(), engine.heard)
    }

    @Test fun withoutAConnectionItPausesForRealAndKeepsThePlace() = bard {
        engine.bufferMs = MIN
        plays(20 * SECOND)
        engine.offline = true
        drive.before = { throw IOException() }
        pass(MIN + SILENT_MS - SECOND)
        assertEquals(PlayState.Playing, state)
        pass(2 * SECOND)
        assertEquals(PlayState.Paused to Trouble.NoConnection, state to playback.problem)
        assertKept("f1", START + 80 * SECOND)
        // Not by itself, which would be in the middle of the night.
        engine.offline = false
        pass(5 * MIN)
        assertEquals(PlayState.Paused, state)
        engine.log.clear()
        session.play()
        pass(200)
        assertNull(playback.problem)
        assertEquals("load", engine.log.single().substringBefore(" "))
        assertAt("f1", START + 78 * SECOND)
    }

    @Test fun aSlowConnectionIsNotNone() = bard {
        ready()
        engine.opensInMs = 10 * MIN
        session.play()
        repeat(20) {
            pass(20 * SECOND)
            engine.received += 1
        }
        assertEquals(PlayState.Loading, state)
        pass(SILENT_MS + SECOND)
        assertEquals(Trouble.NoConnection, playback.problem)
    }

    @Test fun withoutASignInItSaysSo() = bard {
        ready()
        engine.fails = Trouble.SignInNeeded
        session.play()
        pass(MIN)
        assertEquals(PlayState.Paused to Trouble.SignInNeeded, state to playback.problem)
        assertAt("f1", 10 * MIN)
        assertEquals(PlayState.Paused to Trouble.SignInNeeded, page.states.last())
        assertEquals(1, engine.log.size)
    }

    // ---- the widget, with Bard closed

    /** The page has the place and hasn't opened the book: it is still the last one. */
    @Test fun theLastBookIsKnownWhileBardOpens() {
        bard { ready() }
        bard {
            opens()
            assertNull(playback.shown)
            assertEquals("b1" to Spot(0, 10 * MIN), playback.lastBook!!.let { it.first.id to it.second })
        }
    }

    /** At its start, which names no file. */
    private fun reset(at: String = isoOf(NOON - MIN)) = record(listenedAt = at).copy(partFileId = "", partOffsetMs = 0, bookPositionMs = 0)

    @Test fun aBookThatWasResetIsNotTheLastOneUntilItPlays() = bard {
        handOver(handoff(reset(), drive.put(reset())))
        assertNull(playback.lastBook)
        session.play()
        pass(engine.opensInMs)
        assertEquals("b1", playback.lastBook?.first?.id)
        pass(20 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals("b1", playback.lastBook?.first?.id)
    }

    /** Opened, marked unfinished again, and never heard: as before. */
    @Test fun aBookThatWasNeverHeardIsStillTheLastOne() = bard {
        val never = reset(isoOf(0))
        handOver(handoff(never, drive.put(never)))
        assertEquals("b1", playback.lastBook?.first?.id)
    }

    /** The player went to the start for the screens, and that is no listening. */
    @Test fun aResetOfTheOpenBookStaysOneAsBardLeaves() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        pass(30 * SECOND)
        playback.pause()
        playback.seek(0, 0)
        now()
        playback.putHandoff(handoff(reset(isoOf(clock.nowMs())))).await()
        assertNull(playback.lastBook)
        leaves()
        pass(MIN)
        assertNull(kept)
        assertNull(playback.lastBook)
    }

    // ---- who owns the place

    @Test fun offScreenTheScreensCommandNothing() = bard {
        plays(5 * SECOND)
        assertFalse(playback.pause())
        assertFalse(playback.load(PARTS, 0, 0))
        assertFalse(playback.play())
        assertFalse(playback.seek(1, 0))
        assertFalse(playback.skip(5))
        assertFalse(playback.setRate(2.0))
        assertFalse(playback.setVolume(0f))
        assertFalse(playback.setEffects(true, true, true))
        assertFalse(playback.setSleep(null))
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        assertAt("f1", START + 6 * SECOND)
    }

    @Test fun whileTheScreensOwnTheBookTheyGetTheCommands() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        pass(5 * SECOND)
        session.forward()
        session.back()
        session.seekInChapter(5)
        session.nextSleep()
        session.play()
        assertEquals(
            listOf(Action.Forward, Action.Back, Action.Seek(Spot(0, 5)), Action.SetSleep(Sleep.Minutes(clock.nowMs() + 15 * MIN)), Action.Play),
            page.actions,
        )
        assertAt("f1", 10 * MIN + 5 * SECOND)
        assertNull(playback.sleep)
        // A pause doesn't wait for them: they may be asleep.
        session.pause()
        assertEquals(Action.Pause, page.actions.last())
        assertEquals(PlayState.Paused, state)
        assertNull(kept)
    }

    @Test fun withoutScreensToActItActsItself() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        page.takesActions = false
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
    }

    /** Plan 6.1: a finger was held on the screen, and Bard left it. */
    @Test fun aPassingSpeedOfTheScreensIsNotTheBooks() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        playback.setRate(2.0)
        pass(5 * SECOND)
        playback.left(clock.elapsedMs())
        pass(20 * SECOND)
        assertEquals(1.0, playback.live()!!.speed, 0.0)
        assertEquals(1.0, keep.state!!.kept?.speed ?: drive.record!!.speed, 0.0)
    }

    @Test fun takingOverItGoesOnWithoutAGap() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.setRate(1.5)
        playback.putHandoff(handoff(record()) { put("speed", 1.5) }).await()
        playback.play()
        pass(5 * SECOND)
        playback.left(clock.elapsedMs())
        pass(10 * SECOND)
        assertNull(kept)
        pass(5 * SECOND)
        assertKept("f1", 10 * MIN + 29_850)
        assertEquals(1.5, keep.state!!.kept?.speed ?: drive.record!!.speed, 0.0)
        assertEquals(emptyList<Any>(), engine.heard)
        pass(SECOND)
        assertTrue(drive.writes.isNotEmpty())
    }

    /** The page was frozen, so it did not come to it. */
    @Test fun aPauseTheScreensDidNotSaveIsSavedByNative() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        pass(30 * SECOND)
        playback.left(clock.elapsedMs())
        pass(5 * SECOND)
        val at = clock.nowMs()
        session.pause()
        pass(20 * SECOND)
        assertEquals(isoOf(at), keep.state!!.kept?.listenedAt ?: drive.record!!.listenedAt)
        assertKept("f1", 10 * MIN + 34_900)
    }

    /** The controller had let go already, and Bard is opened again before native took over. */
    @Test fun aPauseWhileBardWasLeavingComesBackToTheScreens() = runTest {
        val disk = disk()
        val at: Long
        Bard(this, disk).run {
            opens()
            playback.putHandoff(handoff(record())).await()
            playback.load(PARTS, 0, 10 * MIN)
            playback.play()
            pass(30 * SECOND)
            playback.left(clock.elapsedMs())
            pass(8 * SECOND)
            at = clock.nowMs()
            session.pause()
            pass(2 * SECOND)
            playback.shown().await()
            val back = playback.takeBack().await()
            assertEquals(isoOf(at), back.place!!.kept!!.listenedAt)
            assertKept("f1", 10 * MIN + 37_900)
            assertEquals(back.place!!.live!!.offsetMs, back.place!!.kept!!.partOffsetMs)
        }
        // The process ends before the screens have confirmed it.
        Bard(this, disk).run {
            clock.moreMs += MIN
            playback.shown().await()
            val back = playback.takeBack().await()
            assertEquals(isoOf(at), back.place!!.kept!!.listenedAt)
            assertNull(playback.returned(back.id).await())
        }
    }

    @Test fun whatPlaysWhileBardWasLeavingComesBackToTheScreens() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        pass(30 * SECOND)
        playback.left(clock.elapsedMs())
        pass(8 * SECOND)
        playback.shown().await()
        val back = playback.takeBack().await()
        assertKept("f1", 10 * MIN + 37_900)
        assertTrue(back.place!!.live!!.playing)
        assertNotNull(back.place!!.kept)
        assertNull(playback.returned(back.id).await())
        assertEquals(PlayState.Playing, state)
    }

    @Test fun aPauseTheScreensDidSaveIsNotSavedTwice() = bard {
        opens()
        playback.putHandoff(handoff(record())).await()
        playback.load(PARTS, 0, 10 * MIN)
        playback.play()
        pass(30 * SECOND)
        playback.pause()
        now()
        playback.putHandoff(handoff(record(ms = 10 * MIN + 29_900, listenedAt = isoOf(clock.nowMs())))).await()
        leaves()
        pass(MIN)
        assertNull(kept)
    }

    /** All in one moment: the last word is the end of the book, and nothing older lands after it. */
    @Test fun pauseEndAndLeavingTogether() = bard {
        plays(5 * SECOND) { getJSONObject("record").put("partFileId", "f3").put("partOffsetMs", HOUR - 15 * SECOND) }
        engine.opensInMs = 0
        pass(20 * SECOND - 1)
        test.testScheduler.advanceTimeBy(1)
        playback.shown()
        playback.takeBack()
        test.testScheduler.runCurrent()
        playback.left(clock.elapsedMs())
        playback.leaveDone()
        session.pause()
        pass(MIN)
        val last = drive.record!!
        assertEquals("f3" to HOUR, last.partFileId to last.partOffsetMs)
        assertTrue(last.finished)
    }

    @Test fun aFileEndPauseAndLeavingTogether() = bard {
        opens()
        playback.putHandoff(handoff(record(ms = HOUR - 5 * SECOND))).await()
        playback.load(PARTS, 0, HOUR - 5 * SECOND)
        now()
        playback.play()
        pass(100)
        test.testScheduler.advanceTimeBy(5 * SECOND)
        playback.left(clock.elapsedMs())
        test.testScheduler.runCurrent()
        session.pause()
        playback.leaveDone()
        pass(MIN)
        val place = kept
        assertEquals("f2" to 0L, place)
    }

    @Test fun theScreensGetThePlayerAsItIs() = bard {
        plays(20 * SECOND)
        playback.shown()
        val live = playback.takeBack().await().place!!.live!!
        assertEquals(PARTS, live.fileIds)
        assertEquals(0 to true, live.partIndex to live.playing)
        assertEquals(START + 20 * SECOND, live.offsetMs)
        assertNull(live.pausedAtMs)
        session.pause()
        now()
        assertEquals(clock.nowMs(), playback.live()!!.pausedAtMs)
    }

    @Test fun pausedInAnotherBookPlayTakesTheOneThatWasHandedOver() = bard {
        opens()
        playback.load(listOf("x1", "x2"), 1, MIN)
        pass(SECOND)
        playback.putHandoff(handoff(record())).await()
        // Not yet: the listener may be opening the other one.
        playback.play()
        pass(SECOND)
        assertEquals("load x2 $MIN", engine.log.single())
        playback.pause()
        leaves()
        pass(SECOND)
        assertNull(kept)
        session.play()
        pass(SECOND)
        assertEquals("load f1 $START", engine.log.last())
    }

    // ---- the end of the service

    @Test fun beforeTheServiceGoesItSavesAndTriesToSendOnce() = bard {
        plays(5 * SECOND)
        drive.before = { if (it.isWrite) throw IOException() }
        session.pause()
        pass(MIN)
        val asked = drive.requests.count { it.isWrite }
        playback.leaveOff()
        assertEquals(asked + 1, drive.requests.count { it.isWrite })
        assertTrue(retry.isSet)
        assertFalse(engine.loaded)
        // It can still go on, at the same place.
        session.play()
        pass(100)
        assertAt("f1", START + 3 * SECOND)
    }

    @Test fun aLongPauseLetsTheServiceGoWithoutBeingListening() = bard {
        plays(5 * SECOND)
        val at = clock.nowMs()
        session.pause()
        pass(REST_MS - SECOND)
        assertEquals(0, page.rested)
        pass(2 * SECOND)
        assertEquals(1, page.rested)
        assertFalse(engine.loaded)
        assertEquals(isoOf(at), drive.record!!.listenedAt)
    }

    @Test fun aPauseThatEndsInTimeKeepsTheService() = bard {
        plays(5 * SECOND)
        session.pause()
        pass(REST_MS - SECOND)
        session.play()
        pass(MIN)
        assertEquals(0, page.rested)
        assertEquals(PlayState.Playing, state)
    }

    // ---- a book whose progress the listener deletes

    /** On screen: five seconds from 10 minutes, paused, saved by the page. */
    private suspend fun Bard.hearsOnScreen(change: JSONObject.() -> Unit = {}) {
        opens()
        playback.putHandoff(handoff(change = change)).await()
        assertTrue(playback.load(PARTS, 0, 10 * MIN))
        assertTrue(playback.play())
        pass(5 * SECOND)
        assertTrue(playback.pause())
        now()
    }
    private suspend fun Bard.forgets() {
        drive.entries.clear()
        playback.putHandoff(handoff { put("forgottenAt", clock.nowMs()) }).await()
        now()
    }
    private val waysOut = listOf<Pair<String, Bard.() -> Unit>>(
        "left" to { leaves() },
        "left without a word" to { playback.left(clock.elapsedMs()); pass(16 * SECOND) },
        "page gone" to { playback.pageGone(); now() },
    )

    @Test fun aForgottenBookStaysForgottenWhenBardLeaves() = runTest {
        for ((name, goes) in waysOut) for (setBack in listOf(false, true)) for (saved in listOf(true, false)) {
            Bard(this, TestDisk(folder.newFolder())).run {
                hearsOnScreen()
                if (saved) playback.putHandoff(handoff(record(ms = 10 * MIN + 5 * SECOND), drive.put(record()))).await()
                pass(MIN)
                if (setBack) clock.dateMs -= HOUR
                forgets()
                goes()
                pass(MIN)
                val case = "$name, set back $setBack, saved $saved"
                assertNull(case, kept)
                assertNull(case, drive.record)
                assertFalse(case, retry.isSet)
                assertNull(case, back().place!!.run { known ?: this.kept })
            }
        }
    }

    @Test fun aForgottenBookStaysForgottenAfterSigningOut() = runTest {
        for (saved in listOf(true, false)) Bard(this, TestDisk(folder.newFolder())).run {
            hearsOnScreen()
            if (saved) playback.putHandoff(handoff(record(ms = 10 * MIN + 5 * SECOND), drive.put(record()))).await()
            forgets()
            playback.signOut().await()
            assertNull(keep.state!!.handoff)
            assertNull(back().place)
        }
    }

    /** The page could not save it, and nobody else has it. */
    @Test fun aFirstListeningThatNobodySavedIsKept() = runTest {
        for ((name, goes) in waysOut) Bard(this, TestDisk(folder.newFolder())).run {
            hearsOnScreen()
            goes()
            pass(SECOND)
            assertKept("f1", 10 * MIN + 5 * SECOND)
            assertEquals(name, "phone", drive.record?.deviceId)
        }
    }

    /** Also when the date says that it was before that. */
    @Test fun whatIsHeardAfterForgettingIsKept() = runTest {
        for ((name, goes) in waysOut) for (setBack in listOf(false, true)) Bard(this, TestDisk(folder.newFolder())).run {
            val forgottenAt = clock.nowMs()
            if (setBack) clock.dateMs -= HOUR
            pass(MIN)
            hearsOnScreen { put("forgottenAt", forgottenAt) }
            playback.putHandoff(handoff { put("forgottenAt", forgottenAt).put("speed", 1.5) }).await() // the same one again
            goes()
            pass(SECOND)
            assertKept("f1", 10 * MIN + 5 * SECOND)
            assertEquals(name, "phone", drive.record?.deviceId)
        }
    }

    /** The listener's own choice, off screen and without Play. */
    @Test fun aSkipAfterForgettingIsKept() = bard {
        hearsOnScreen()
        forgets()
        leaves()
        assertNull(kept)
        session.forward()
        pass(SECOND)
        assertKept("f1", 10 * MIN + 35 * SECOND)
    }

    /** As on the web: what plays on is new listening. */
    @Test fun aBookThatPlaysOnWhenItIsForgottenIsKeptFromThere() = bard {
        hearsOnScreen()
        assertTrue(playback.play())
        pass(5 * SECOND)
        forgets()
        pass(5 * SECOND)
        leaves()
        pass(SECOND)
        assertKept("f1", 10 * MIN + 15 * SECOND)
    }

    /** It was opened before the hand-off of the book there was replaced: then only the time can tell. */
    @Test fun anotherBooksHandOffWasThereWhenItWasHeard() = runTest {
        for (before in listOf(true, false)) Bard(this, TestDisk(folder.newFolder())).run {
            val atMs = clock.nowMs()
            hearsOnScreen { getJSONObject("book").put("id", "b2").put("parts", JSONArray().put(JSONObject().put("fileId", "x").put("durationMs", 5))) }
            pass(SECOND)
            playback.putHandoff(handoff { put("forgottenAt", if (before) atMs else clock.nowMs()) }).await()
            leaves()
            pass(SECOND)
            if (before) assertKept("f1", 10 * MIN + 5 * SECOND) else assertNull(kept)
        }
    }

    /** Forgotten on another device: the page keeps its copy, on a base of nothing. Only new listening puts the book back. */
    @Test fun aBookForgottenOnAnotherDeviceIsNotPutBackByLeaving() = bard {
        hearsOnScreen()
        playback.putHandoff(handoff(record(ms = 10 * MIN + 5 * SECOND))).await()
        leaves()
        pass(MIN)
        assertNull(kept)
        assertNull(drive.record)
        session.play()
        pass(5 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals("phone", drive.record?.deviceId)
    }

    private suspend fun Bard.back(): GivenBack {
        playback.shown().await()
        return playback.takeBack().await()
    }
}
