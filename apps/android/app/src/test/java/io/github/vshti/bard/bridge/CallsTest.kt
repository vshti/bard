@file:OptIn(ExperimentalCoroutinesApi::class)

package io.github.vshti.bard.bridge

import io.github.vshti.bard.keep.A
import io.github.vshti.bard.keep.C
import io.github.vshti.bard.keep.FolderTables
import io.github.vshti.bard.keep.HOUR
import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.NOON
import io.github.vshti.bard.keep.NotOnScreen
import io.github.vshti.bard.keep.Owner
import io.github.vshti.bard.keep.PARTS
import io.github.vshti.bard.keep.PhoneSettings
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.TABLE
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.keep.Unusable
import io.github.vshti.bard.keep.goTo
import io.github.vshti.bard.keep.handoff
import io.github.vshti.bard.keep.handoffJson
import io.github.vshti.bard.keep.isWrite
import io.github.vshti.bard.keep.narrated
import io.github.vshti.bard.keep.record
import io.github.vshti.bard.place.ConflictEntry
import io.github.vshti.bard.place.entryOf
import io.github.vshti.bard.place.isoOf
import io.github.vshti.bard.play.Action
import io.github.vshti.bard.play.Bard
import io.github.vshti.bard.play.PlayState
import io.github.vshti.bard.play.Trouble
import io.github.vshti.bard.widget.Tint
import java.io.File
import java.io.IOException
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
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

private const val SECOND = 1_000L

/** One activity with Bard's page in it. */
private class Window(private val bard: Bard, val stage: Stage) {
    val screen = stage.Screen()
    var signedOut = false
    val covers = mutableListOf<Pair<String, ByteArray?>>()
    val tints = mutableListOf<Tint?>()
    val steps = mutableListOf<String>()
    var queueGone = 0
    var tokenGone: CompletableDeferred<Unit> = CompletableDeferred(Unit)
    var markWaits: CompletableDeferred<Unit> = CompletableDeferred(Unit)
    var marked: () -> Boolean = { true }
    val calls = Calls(
        screen, bard.playback, { signedOut },
        { id, image, tint -> covers += id to image; tints += tint },
        { signedOut = true; steps += "signed out, ${bard.state}"; tokenGone.await() },
        { markWaits.await(); marked().also { steps += "on disk: $it, ${if (bard.keep.state?.handoff == null) "empty" else "a book"}" } },
        { queueGone++ }, bard.heardLog, bard.markLog,
    )
    /** Everything the page heard, in order. */
    val heard = mutableListOf<JSONObject>()
    fun of(type: String) = heard.filter { it.getString("type") == type }

    fun opens() {
        screen.pageStarted()
        screen.start()
        screen.listen { heard += it }
    }
    /** As `handover.ts`: takes the place, and says it is stored. */
    suspend fun takes(): JSONObject {
        val back = calls.takeBack()
        assertTrue(calls.returned(back.pick("id")).isNull("back"))
        return back
    }
    suspend fun hands(change: JSONObject.() -> Unit = {}) =
        calls.putHandoff(json("handoff", handoffJson(JSONObject(record().toJson()), null, change)))
    fun loads(ms: Long = 10 * MIN) =
        calls.load(JSONObject().put("fileIds", JSONArray(PARTS)).put("partIndex", 0).put("offsetMs", ms))
    fun leaves() = screen.stop(bard.clock.elapsedMs())
}

private fun JSONObject.pick(name: String) = JSONObject().put(name, get(name))
private fun json(name: String, value: Any?) = JSONObject().put(name, value ?: JSONObject.NULL)

class CallsTest {
    @get:Rule val folder = TemporaryFolder()

    private fun bard(work: suspend Bard.(Window) -> Unit) = runTest {
        Bard(this, TestDisk(folder.newFolder()), tables = FolderTables(folder.newFolder())).run {
            page.takesActions = false
            work(Window(this, Stage(playback, clock, scope)))
        }
    }

    private suspend fun code(work: suspend () -> Unit): String? = try {
        work()
        null
    } catch (e: Exception) {
        codeOf(e)
    }

    // ---- who may command

    @Test fun thePlayerIsRefusedUntilThePlaceIsTaken() = bard { page ->
        ready()
        page.opens()
        val commands = listOf<Pair<String, () -> Unit>>(
            "load" to { page.loads() },
            "play" to { page.calls.play() },
            "pause" to { page.calls.pause() },
            "seek" to { page.calls.seek(JSONObject().put("partIndex", 0).put("offsetMs", 5)) },
            "rate" to { page.calls.setRate(json("rate", 1.5)) },
            "volume" to { page.calls.setVolume(json("volume", 0.5)) },
            "effects" to { page.calls.setEffects(JSONObject().put("skipSilence", true).put("volumeBoost", false).put("calmLoud", false)) },
            "sleep" to { page.calls.setSleep(json("sleep", null)) },
        )
        for ((name, command) in commands) assertEquals(name, "refused", code { command() })
        assertFalse(page.calls.mayWrite())
        page.takes()
        assertTrue(page.calls.mayWrite())
        for ((name, command) in commands) assertNull(name, code { command() })
        page.leaves()
        page.calls.leave()
        now()
        for ((name, command) in commands) assertEquals(name, "refused", code { command() })
        assertFalse(page.calls.mayWrite())
    }

    @Test fun thePageGetsTheNapOnceAndOnlyWhileItHasTheScreen() = bard { page ->
        plays()
        session.nextSleep()
        pass(16 * MIN)
        assertEquals("not-on-screen", code { page.calls.takeNap() })
        page.opens()
        val nap = page.calls.takeNap().getJSONObject("nap")
        assertEquals("b1", nap.getString("bookId"))
        assertEquals("f1", nap.getJSONObject("set").getString("fileId"))
        assertTrue(nap.getJSONObject("stopped").getLong("offsetMs") > nap.getJSONObject("touched").getLong("offsetMs"))
        assertTrue(page.calls.takeNap().isNull("nap"))
    }

    @Test fun thePageGetsWhatWasHeardWithoutItUntilItSaysThatItHasIt() = bard { page ->
        plays(20 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals("not-on-screen", code { page.calls.heard() })
        assertEquals("not-on-screen", code { page.calls.dropHeard(JSONObject().put("upTo", 1)) })
        page.opens()
        assertEquals("b1", page.calls.heard().getJSONArray("heard").getJSONObject(0).getString("book"))
        val upTo = page.calls.heard().getLong("upTo")
        assertEquals("bad-call", code { page.calls.dropHeard(JSONObject()) })
        page.calls.dropHeard(JSONObject().put("upTo", upTo))
        assertEquals(0, page.calls.heard().getJSONArray("heard").length())
        assertEquals(0, page.calls.heard().getInt("upTo"))
    }

    @Test fun thePlayerDoesWhatThePageAsks() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.calls.setEffects(JSONObject().put("skipSilence", true).put("volumeBoost", true).put("calmLoud", true))
        page.calls.load(JSONObject().put("fileIds", JSONArray(PARTS)).put("partIndex", 1).put("offsetMs", 60_000.4))
        page.calls.setRate(json("rate", 1.5))
        page.calls.setVolume(json("volume", 0.5))
        page.calls.play()
        pass(SECOND)
        assertEquals(Triple(true, true, true), engine.effects)
        assertEquals("load f2 60000", engine.log.single())
        assertEquals(1.5 to 0.5f, engine.rate to engine.volume)
        page.calls.seek(JSONObject().put("partIndex", 0).put("offsetMs", 5_000))
        page.calls.setSleep(json("sleep", JSONObject().put("kind", "minutes").put("endsAtMs", clock.nowMs() + MIN)))
        assertNotNull(playback.sleep)
        pass(SECOND)
        page.calls.pause()
        assertEquals(PlayState.Paused, state)
    }

    @Test fun anEbookComesWithItsNarrationAndTheSoundsInIt() = bard { page ->
        page.opens()
        page.takes()
        val slice = JSONObject().put("fileId", "E1").put("at", 100).put("size", 5_000).put("packed", JSONObject.NULL).put("of", 20_000)
        val load = JSONObject().put("fileIds", JSONArray(listOf(A, C))).put("partIndex", 0).put("offsetMs", 0)
        assertEquals("bad-call", code { page.calls.load(load.put("inside", JSONObject().put(A, JSONObject().put("fileId", "E1")))) })
        page.calls.load(load.put("inside", JSONObject().put(A, slice)))
        assertEquals("bad-call", code { page.calls.putNarration(JSONObject()) })
        assertEquals("bad-call", code { page.calls.putNarration(json("table", "{}")) })
        page.calls.putNarration(json("table", TABLE.toString()))
        page.hands { narrated() }
        assertTrue(keep.state!!.handoff!!.book.isReady)
    }

    @Test fun theMeasuredTimesOfAnMp3ComeWithIt() = bard { page ->
        page.opens()
        page.takes()
        fun load(uneven: JSONObject) = page.calls.load(
            JSONObject().put("fileIds", JSONArray(listOf("f1"))).put("partIndex", 0).put("offsetMs", 0).put("uneven", JSONObject().put("f1", uneven)),
        )
        val uneven = JSONObject().put("durationMs", 600_000).put("guessMs", 200_000).put("at", JSONArray(listOf(0.5)))
        load(uneven)
        assertEquals(mapOf("f1" to io.github.vshti.bard.play.Uneven(600_000, 200_000, listOf(0.5))), engine.uneven)
        assertEquals("bad-call", code { load(JSONObject()) })
    }

    @Test fun whatMakesNoSenseIsRejectedAndNamesNothing() = bard { page ->
        page.opens()
        page.takes()
        assertEquals("bad-call", code { page.calls.load(json("fileIds", "f1")) })
        assertEquals("bad-call", code { page.calls.load(JSONObject().put("fileIds", JSONArray(PARTS)).put("partIndex", 9).put("offsetMs", 0)) })
        assertEquals("bad-call", code { page.calls.putHandoff(JSONObject()) })
        assertEquals("bad-call", code { page.calls.putCover(JSONObject().put("bookId", "b1").put("base64", "%%")) })
        assertEquals("bad-call", code { page.calls.returned(JSONObject()) })
        assertEquals("disk", codeOf(IOException("C:/somebody/A title.m4b")))
        assertEquals("failed", codeOf(IllegalStateException("A title")))
        assertEquals("not-on-screen", codeOf(NotOnScreen()))
        assertEquals("bad-call", codeOf(Unusable("v")))
    }

    // ---- on screen, and the end of a page

    @Test fun onlyWhileItIsOnScreenDoesItGetThePlace() = bard { page ->
        page.opens()
        page.leaves()
        assertEquals("not-on-screen", code { page.calls.takeBack() })
        assertEquals("not-on-screen", code { page.calls.returned(json("id", 1)) })
        page.screen.start()
        assertNull(code { page.takes() })
        assertEquals(listOf(false, true), page.of("screen").map { it.getBoolean("shown") })
        assertEquals(clock.nowMs(), page.of("screen").last().getLong("atMs"))
    }

    /** Opened and closed at once: the page starts off screen, and would wait for the place for ever. */
    @Test fun aPageThatStartsOffScreenHearsIt() = bard { page ->
        page.screen.pageStarted()
        page.screen.start()
        page.leaves()
        page.screen.listen { page.heard += it }
        assertEquals(listOf(false), page.of("screen").map { it.getBoolean("shown") })
        assertEquals("not-on-screen", code { page.calls.takeBack() })
    }

    @Test fun withThePageGoneThePlaceIsNative() = runTest {
        val ends = listOf<Pair<String, (Window) -> Unit>>("closed" to { it.screen.end() }, "loads anew" to { it.screen.pageStarted() })
        for ((name, end) in ends) Bard(this, TestDisk(folder.newFolder())).run {
            val page = Window(this, Stage(playback, clock, scope))
            page.opens()
            page.takes()
            page.hands()
            page.loads()
            page.calls.play()
            pass(20 * SECOND)
            end(page)
            assertFalse(name, page.calls.mayWrite())
            now()
            assertEquals(name, Owner.Native, keep.owner)
            assertEquals(name, PlayState.Playing, state)
            assertKept("f1", 10 * MIN + 20 * SECOND - 100)
            page.heard.clear()
            pass(SECOND)
            assertEquals(name, emptyList<JSONObject>(), page.heard)
            assertEquals(name, "refused", code { page.calls.pause() })
        }
    }

    /** Android may say that a page starts only after the page itself was heard of. */
    @Test fun aLateWordOfItsStartDoesNotEndAPage() = bard { page ->
        page.screen.start()
        page.screen.listen { page.heard += it }
        page.screen.pageStarted()
        page.takes()
        assertTrue(page.calls.mayWrite())
        page.screen.pageStarted() // this one is a new page
        assertFalse(page.calls.mayWrite())
    }

    @Test fun aPageThatIsLoadedAnewTakesOver() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.screen.pageStarted()
        page.screen.listen { page.heard += it }
        assertFalse(page.calls.mayWrite())
        assertEquals("b1", page.takes().getJSONObject("place").getString("bookId"))
        assertTrue(page.calls.mayWrite())
    }

    /** Android can make the new activity before it ends the old one, whose last words must not count. */
    @Test fun anOldActivityDoesNotTakeThePlaceFromTheNewOne() = bard { old ->
        val new = Window(this, old.stage)
        old.opens()
        old.takes()
        new.opens()
        new.takes()
        old.leaves()
        old.screen.end()
        now()
        assertTrue(new.calls.mayWrite())
        assertEquals(Owner.Screens, keep.owner)
        assertEquals("refused", code { old.calls.play() })
        assertEquals("not-on-screen", code { old.calls.takeBack() })
    }

    /** Reloaded or crashed, and Bard has left before the new page is there: that one asks before it hears of it. */
    @Test fun aPageThatComesWhenBardIsGoneAgainTakesNothing() = bard { old ->
        ready()
        old.opens()
        old.takes()
        old.screen.end()
        old.leaves()
        now()
        val new = Window(this, old.stage)
        new.screen.pageStarted()
        new.screen.listen { new.heard += it }
        assertEquals("not-on-screen", code { new.calls.takeBack() })
        drive.requests.clear()
        plays(20 * SECOND)
        session.pause()
        now()
        assertTrue(drive.requests.any { it.isWrite })
        new.screen.start()
        new.takes()
        assertTrue(new.calls.mayWrite())
    }

    // ---- what the page hears

    @Test fun thePageHearsThePlayer() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads(HOUR - 2 * SECOND)
        pass(SECOND)
        page.heard.clear()
        val from = clock.nowMs()
        page.calls.play()
        pass(SECOND)
        assertEquals(listOf("loading", "playing"), page.of("state").map { it.getString("state") }.distinct())
        page.of("position").last().run {
            assertEquals(0, getInt("partIndex"))
            assertEquals(getLong("atMs") - from, getLong("offsetMs") - (HOUR - 2 * SECOND))
        }
        pass(2 * SECOND)
        assertEquals(0, page.of("partEnded").single().getInt("partIndex"))
        assertTrue(page.of("state").all { it.getBoolean("wants") })
        page.heard.clear()
        engine.fail(Trouble.SignInNeeded)
        assertFalse(page.of("state").last().getBoolean("wants"))
        assertEquals("paused" to "SignInNeeded", page.of("state").last().run { getString("state") to getString("trouble") })
    }

    private fun Window.silences() = of("silence").map { if (it.isNull("why")) null else it.getString("why") }

    /** So that no screen shows a book as playing while nothing is heard. */
    @Test fun thePageHearsWhyThereIsNoSound() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        now()
        assertEquals(emptyList<String?>(), page.silences())
        page.calls.play()
        pass(SECOND)
        assertEquals(listOf("waiting", null), page.silences())
        engine.suspend(true)
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
        assertEquals("held", page.silences().last())
        engine.suspend(false)
        pass(SECOND)
        assertNull(page.silences().last())
        engine.suspend(true)
        pass(SECOND)
        page.calls.pause()
        assertNull(page.silences().last()) // a pause is no trouble
    }

    @Test fun aPageThatComesBackHearsThatThereIsNoSound() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.calls.play()
        pass(SECOND)
        page.calls.letGo()
        page.leaves()
        page.calls.leave()
        now()
        page.heard.clear()
        engine.suspend(true)
        pass(SECOND)
        assertEquals(emptyList<String?>(), page.silences()) // it sleeps
        page.screen.start()
        assertEquals(listOf<String?>("held"), page.silences())
        val new = Window(this, page.stage)
        new.opens()
        assertEquals(listOf<String?>("held"), new.silences())
    }

    @Test fun aNewPageHearsWhyItStopped() = bard { old ->
        ready()
        session.play()
        pass(SECOND)
        engine.fail(Trouble.CantPlay)
        pass(SECOND)
        val page = Window(this, old.stage)
        page.opens()
        assertEquals(listOf("CantPlay"), page.of("trouble").map { it.getString("trouble") })
    }

    /** Signing in starts the page anew: the new one must not ask for what was just done. */
    @Test fun afterSigningInNobodyHearsOfItAnyMore() = bard { old ->
        ready()
        session.play()
        pass(SECOND)
        old.opens()
        engine.fail(Trouble.SignInNeeded)
        pass(SECOND)
        val place = keep.state!!.copy(lastId = 0)
        playback.signedIn()
        now()
        assertTrue(old.of("state").last().isNull("trouble"))
        val page = Window(this, old.stage)
        page.opens()
        assertEquals(emptyList<JSONObject>(), page.of("trouble"))
        assertEquals(place, keep.state!!.copy(lastId = 0))
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
    }

    @Test fun signingInHidesNoOtherTrouble() = bard { page ->
        ready()
        session.play()
        pass(SECOND)
        engine.fail(Trouble.CantPlay)
        playback.signedIn()
        page.opens()
        assertEquals("CantPlay", page.of("trouble").single().getString("trouble"))
    }

    // ---- Back

    private fun Window.acts(back: Int): Boolean =
        calls.actOnBack(json("id", of("back")[back].getLong("id"))).getBoolean("act")

    @Test fun backGoesToThePageThatIsThere() = bard { page ->
        var left = 0
        page.screen.back { left++ }
        assertEquals(1, left)
        page.opens()
        repeat(2) { page.screen.back { left++ } }
        assertTrue(page.acts(0))
        assertTrue(page.acts(1))
        assertFalse(page.acts(1)) // once each
        pass(10 * SECOND)
        assertEquals(1, left)
        page.screen.end()
        page.screen.back { left++ }
        assertEquals(2, left)
    }

    @Test fun aPageThatHangsDoesNotKeepBack() = bard { page ->
        var left = 0
        page.opens()
        repeat(2) { page.screen.back { left++ } }
        pass(900)
        assertEquals(0, left)
        pass(200)
        assertEquals(1, left)
        assertFalse(page.acts(0)) // it wakes up: that press is used
        assertFalse(page.acts(1))
        pass(10 * SECOND)
        assertEquals(1, left)
    }

    /** Bard is off screen already when the time is up: it must not go there again once it is back. */
    @Test fun aBackThatLeavingOvertookIsOver() = bard { page ->
        var left = 0
        page.opens()
        page.screen.back { left++ }
        page.leaves()
        page.screen.start()
        pass(10 * SECOND)
        assertEquals(0, left)
        assertFalse(page.acts(0))
    }

    @Test fun bookmarksFromAWatchWaitForThePage() = bard { page ->
        ready()
        assertTrue(markLog.add())
        assertEquals("not-on-screen", code { page.calls.marks() })
        assertEquals("not-on-screen", code { page.calls.dropMarks(JSONObject().put("upTo", 1)) })
        page.opens()
        assertEquals("bad-call", code { page.calls.dropMarks(JSONObject()) })
        val said = page.calls.marks()
        assertEquals("f1", said.getJSONArray("marks").getJSONObject(0).getString("file"))
        page.calls.dropMarks(JSONObject().put("upTo", said.getLong("upTo")))
        assertEquals(0, page.calls.marks().getJSONArray("marks").length())
        markLog.add()
        page.calls.signOut()
        assertEquals(0, markLog.all().first.size)
    }

    // ---- the settings of the phone

    @Test fun thePhonesSettingsArriveWithNoBookAndOutlastTheProcess() {
        val disk = TestDisk(folder.newFolder())
        runTest {
            Bard(this, disk).run {
                val page = Window(this, Stage(playback, clock, scope))
                page.opens()
                page.signedOut = true
                page.calls.setPhone(JSONObject().put("resumeAfterCall", false).put("pauseOnUnplug", true).put("shake", false))
                assertEquals("bad-call", code { page.calls.setPhone(json("resumeAfterCall", true)) })
                page.calls.signOut() // nothing of the account's
            }
        }
        runTest {
            Bard(this, disk).run {
                keep.read().await()
                assertEquals(PhoneSettings(resumeAfterCall = false, pauseOnUnplug = true, shake = false), keep.state!!.phone)
            }
        }
    }

    @Test fun aFullPhoneSaysSoAndTheSettingCounts() = bard { page ->
        page.opens()
        testDisk.full = true
        assertEquals("disk", code { page.calls.setPhone(JSONObject().put("resumeAfterCall", true).put("pauseOnUnplug", true)) })
        assertTrue(engine.pauseOnUnplug)
    }

    /** Hours with the screen off: the page isn't woken four times a second for places that native keeps. */
    @Test fun offScreenThePageHearsThePlaceOnlyWithTheNextNews() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.calls.play()
        pass(2 * SECOND)
        page.leaves()
        page.heard.clear()
        pass(SECOND)
        assertTrue(page.of("position").isNotEmpty()) // its controller still has the player
        page.calls.letGo()
        page.calls.leave()
        page.heard.clear()
        pass(5 * SECOND)
        assertEquals(emptyList<JSONObject>(), page.heard)
        page.screen.start()
        assertEquals(listOf("position", "screen"), page.heard.take(2).map { it.getString("type") })
        assertTrue(page.heard[0].getLong("offsetMs") > 10 * MIN + 7 * SECOND)
        pass(SECOND)
        assertTrue(page.of("position").size > 1)
    }

    /** Else the screens would show, and save, a place up to a quarter of a second before the last sound. */
    @Test fun aPauseTellsThePlaceFirst() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.calls.play()
        pass(100 + 5 * SECOND + 111)
        page.heard.clear()
        page.calls.pause()
        assertEquals(listOf("position", "state"), page.heard.map { it.getString("type") })
        assertEquals(10 * MIN + 5_111, page.heard.first().getLong("offsetMs"))
    }

    /** The place after a look is the player's at once, and carries the time it was heard: nobody listened here. */
    @Test fun whereALookWentIsToldAtOnce() = bard { page ->
        ready()
        val at = isoOf(NOON - 5 * MIN)
        drive.put(record("f3", 7 * MIN, at, "ipad"))
        drive.takesMs = 200
        session.play()
        page.opens()
        pass(601)
        page.of("position").last().run {
            assertEquals(2 to 7 * MIN, getInt("partIndex") to getLong("offsetMs"))
            assertEquals(NOON - 5 * MIN, getLong("atMs"))
        }
    }

    @Test fun aChosenPlaceIsToldAtOnce() = bard { page ->
        handOver(handoff(record()) { put("goTo", goTo(3)) })
        page.opens()
        session.play()
        pass(50)
        assertEquals(2 to 5 * MIN, page.of("position").first().run { getInt("partIndex") to getLong("offsetMs") })
    }

    /** What the page hears after this is newer than the answer; and all of it arrives before the answer does. */
    @Test fun thePageKnowsWhatIsNewerThanItsAnswer() = bard { page ->
        plays(5 * SECOND)
        page.opens()
        drive.takesMs = 3 * SECOND // a last upload holds the answer back
        page.heard.clear()
        val back = page.calls.takeBack().getJSONObject("place").getJSONObject("live")
        assertTrue(back.getBoolean("playing"))
        val given = page.heard.indexOfFirst { it.getString("type") == "given" }
        assertTrue(given >= 0)
        session.pause()
        assertEquals("paused", page.heard.drop(given).last().getString("state"))
    }

    // ---- what a headset asks for

    @Test fun thePageActsWhileItHasThePlayer() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        session.play()
        session.forward()
        session.back()
        session.seekInChapter(HOUR + MIN)
        session.nextSleep()
        pass(SECOND)
        playback.setSleep(Sleep.EndOfChapter)
        assertTrue(page.stage.action(Action.ExtendSleep))
        assertEquals(listOf("play", "forward", "back", "seek", "sleep", "extendSleep"), page.of("action").map { it.getString("action") })
        page.of("action")[3].run { assertEquals(1 to MIN, getInt("partIndex") to getLong("offsetMs")) }
        assertEquals("minutes", page.of("action")[4].getJSONObject("sleep").getString("kind"))
        assertEquals(clock.nowMs() - SECOND, page.of("action")[0].getLong("atMs"))
        assertFalse(playback.wantsSound)
    }

    @Test fun aPauseIsSilentAtOnceAndThenTold() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.calls.play()
        pass(SECOND)
        page.heard.clear()
        session.pause()
        assertEquals(PlayState.Paused, state)
        assertEquals(listOf("position", "state", "action"), page.heard.map { it.getString("type") })
    }

    /** Bard is leaving, and the controller has let go: only native can do it. */
    @Test fun onceTheControllerLetGoNativeActs() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.leaves()
        session.play()
        assertEquals(1, page.of("action").size) // it is still there
        page.calls.letGo()
        session.play()
        pass(SECOND)
        assertEquals(1, page.of("action").size)
        assertEquals(PlayState.Playing, state)
        // Back again, and it has the place once more.
        page.screen.start()
        page.takes()
        session.forward()
        assertEquals("forward", page.of("action").last().getString("action"))
    }

    @Test fun withoutAPageNativeActs() = bard { _ ->
        ready()
        session.play()
        pass(SECOND)
        assertEquals(PlayState.Playing, state)
    }

    /** The answer that gave it the place came when Bard had left again, so its controller never took hold, and has nothing to let go. */
    @Test fun aPageThatNeverTookHoldIsLeftAlone() = bard { page ->
        ready()
        page.opens()
        page.takes()
        page.leaves()
        page.calls.leave()
        now()
        page.heard.clear()
        session.play()
        pass(3 * SECOND)
        assertEquals(PlayState.Playing, state)
        assertEquals(emptyList<JSONObject>(), page.of("position").drop(1)) // one, for the state that follows it
        assertEquals(emptyList<JSONObject>(), page.of("action"))
    }

    /** Android stopped the page before it could say anything. */
    @Test fun aPageThatSleepsIsNotWokenOnceNativeHasThePlace() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.calls.play()
        page.leaves()
        pass(16 * SECOND)
        page.heard.clear()
        pass(5 * SECOND)
        assertEquals(emptyList<JSONObject>(), page.heard)
    }

    /** A Play that waited for the screens is theirs in the same moment in which they own the place. */
    @Test fun aPlayThatWaitedReachesThePage() = bard { page ->
        ready()
        page.opens()
        val back = page.calls.takeBack()
        session.play()
        pass(100)
        assertEquals(0, page.of("action").size)
        assertTrue(page.calls.returned(back.pick("id")).isNull("back"))
        pass(3 * SECOND)
        assertEquals(listOf("play"), page.of("action").map { it.getString("action") })
        assertFalse(playback.wantsSound)
    }

    // ---- the hand-off

    @Test fun aHandOffThatCantBeStoredIsRejectedAndOneThatIsIgnoredIsNot() = bard { page ->
        page.opens()
        assertNull(code { page.hands() })
        assertNull(keep.state!!.handoff)
        page.takes()
        testDisk.full = true
        assertEquals("disk", code { page.hands() })
        testDisk.full = false
        assertNull(code { page.hands() })
        assertEquals("b1", keep.state!!.handoff!!.book.id)
    }

    @Test fun aCoverGoesToTheNotification() = bard { page ->
        page.calls.putCover(JSONObject().put("bookId", "b1").put("base64", Base64.getEncoder().encodeToString(byteArrayOf(1, 2, 3))))
        page.calls.putCover(JSONObject().put("bookId", "b1").put("base64", JSONObject.NULL))
        assertEquals("b1" to listOf<Byte>(1, 2, 3), page.covers[0].let { it.first to it.second!!.toList() })
        assertNull(page.covers[1].second)
        assertEquals(listOf(null, null), page.tints) // an older page sends none
    }

    @Test fun theColoursComeWithTheCover() = bard { page ->
        fun cover(accent: Any?) = JSONObject().put("bookId", "b1").put("base64", "AQID").put(
            "tint", JSONObject().put("tint1", "#17535a").put("tint2", "#123c49").put("accent", accent).put("accentOn", "#14121f"),
        )
        page.calls.putCover(cover("#f3a65f"))
        assertEquals(Tint(0xFF17535A.toInt(), 0xFF123C49.toInt(), 0xFFF3A65F.toInt(), 0xFF14121F.toInt()), page.tints.single())
        // Odd ones are left out, and the cover arrives all the same.
        for (odd in listOf("red", 5, null)) page.calls.putCover(cover(odd))
        page.calls.putCover(cover("#f3a65f").put("tint", "blue"))
        assertEquals(5, page.covers.size)
        assertEquals(List(4) { null }, page.tints.drop(1))
    }

    // ---- a tap on the widget

    @Test fun aTapOnTheWidgetReachesThePage() = bard { page ->
        page.opens()
        page.leaves()
        page.screen.openPlayer("b1")
        assertEquals(listOf("b1"), page.of("openPlayer").map { it.getString("bookId") })
    }

    /** The tap started Bard: its page isn't there yet. */
    @Test fun aTapWaitsForThePageAndIsToldOnce() = bard { page ->
        page.screen.openPlayer("b1")
        page.opens()
        assertEquals(listOf("b1"), page.of("openPlayer").map { it.getString("bookId") })
        page.opens()
        assertEquals(1, page.of("openPlayer").size)
    }

    @Test fun aTapOnADownloadOpensTheirScreenAlsoWhenItStartsBard() = bard { page ->
        page.screen.openPlayer("b1")
        page.screen.openDownloads() // the last one counts
        page.opens()
        assertEquals(1, page.of("openDownloads").size)
        assertEquals(0, page.of("openPlayer").size)
        page.screen.openDownloads()
        assertEquals(2, page.of("openDownloads").size)
    }

    @Test fun aBookOnTheIconReachesThePageAlsoWhenItStartsBard() = bard { page ->
        page.screen.openBook("b1")
        page.opens()
        page.screen.openBook("b2")
        assertEquals(listOf("b1", "b2"), page.of("openBook").map { it.getString("bookId") })
    }

    @Test fun howFarAnUpdateIsReachesOnlyAPageThatIsSeen() = bard { page ->
        page.opens()
        page.screen.update(0.5)
        page.leaves()
        page.screen.update(0.6)
        assertEquals(listOf(0.5), page.of("update").map { it.getDouble("part") })
    }

    // ---- downloads

    /** Off screen it would only wake the page. It asks for all of it when it is back. */
    @Test fun aPageOnTheScreenHearsOfDownloads() = bard { page ->
        val event = JSONObject().put("bookId", "b1").put("state", "none")
        page.screen.download(event)
        page.opens()
        page.screen.download(event)
        assertEquals("b1", page.of("download").single().getString("bookId"))
        page.leaves()
        page.screen.download(event)
        assertEquals(1, page.of("download").size)
        page.screen.start()
        page.screen.download(event)
        assertEquals(2, page.of("download").size)
        Window(this, page.stage).opens()
        page.screen.download(event)
        assertEquals(2, page.of("download").size)
    }

    /** What is stored may still be there for a moment. */
    @Test fun aTapShowsTheBookThatIsKeptButNotAfterSigningOut() = bard {
        assertNull(bookToOpen(null, signedOut = false))
        keep.read().await()
        assertNull(bookToOpen(keep.state, signedOut = false))
        ready()
        assertEquals("b1", bookToOpen(keep.state, signedOut = false))
        assertNull(bookToOpen(keep.state, signedOut = true))
    }

    // ---- signing out

    @Test fun signingOutStopsAndForgets() = bard { page ->
        ready()
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.calls.play()
        pass(20 * SECOND)
        page.calls.pause()
        page.calls.play()
        pass(SECOND)
        // The page has saved this.
        page.hands { put("record", JSONObject(record(ms = 10 * MIN + 21 * SECOND).toJson())) }
        retry.isSet = true
        page.heard.clear()
        page.calls.signOut()
        assertEquals("signed out, Playing", page.steps.first()) // before anything else
        assertEquals("on disk: true, a book", page.steps.drop(1).single())
        assertEquals(PlayState.Idle, state)
        assertEquals("idle", page.of("state").last().getString("state"))
        assertFalse(playback.wantsSound || engine.loaded)
        assertEquals("" to null, page.covers.single())
        assertEquals(1, page.queueGone)
        assertFalse(retry.isSet)
        assertNull(playback.shown)
        assertNull(playback.live())
        val onDisk = File(testDisk.dir, "place.json").readText()
        for (word in listOf("b1", "f1", "f2", "title", "Somebody", "phone", "Phone")) assertFalse(word, word in onDisk)
        assertNull(playback.takeBack().await().place)
        // Nothing of it comes back.
        page.hands()
        page.calls.putCover(JSONObject().put("bookId", "b1").put("base64", "AQID"))
        assertNull(keep.state!!.handoff)
        assertEquals(1, page.covers.size)
        session.play()
        pass(5 * SECOND)
        assertEquals(PlayState.Idle, state)
    }

    /** Listening that the screens could not take yet is not thrown away: they get it still, and then it goes. */
    @Test fun signingOutKeepsWhatTheScreensDoNotHave() = bard { page ->
        drive.refuse = { 503 }
        plays(40 * SECOND)
        session.pause()
        now()
        page.opens()
        page.calls.signOut()
        assertEquals(PlayState.Idle, state)
        assertNotNull(keep.state!!.kept)
        val back = page.takes().getJSONObject("place")
        assertEquals("f1", back.getJSONObject("kept").getString("partFileId"))
        assertTrue(back.isNull("live"))
        assertNull(keep.state!!.handoff)
        assertFalse("b1" in File(testDisk.dir, "place.json").readText())
    }

    /** The page saves while it has the place, but it can fail, and then nobody else has this. */
    @Test fun signingOutKeepsWhatThePageDidNotHandOver() = bard { page ->
        page.opens()
        page.takes()
        page.hands()
        page.loads()
        page.calls.play()
        pass(40 * SECOND)
        page.calls.pause()
        page.calls.signOut()
        assertEquals(PlayState.Idle, state)
        assertFalse(page.calls.mayWrite()) // so it asks for it
        val kept = page.takes().getJSONObject("place").getJSONObject("kept")
        assertEquals("f1", kept.getString("partFileId"))
        assertEquals(10 * MIN + 40 * SECOND, kept.getLong("partOffsetMs") + 100)
        assertEquals(isoOf(clock.nowMs()), kept.getString("listenedAt"))
        assertNull(keep.state!!.handoff)
        assertFalse("b1" in File(testDisk.dir, "place.json").readText())
    }

    @Test fun afterSigningOutIdsAndChoicesGoOnCounting() = runTest {
        val disk = TestDisk(folder.newFolder())
        val last: Long
        Bard(this, disk).run {
            page.takesActions = false
            val page = Window(this, Stage(playback, clock, scope))
            ready { put("goTo", goTo(7)) }
            session.play()
            pass(SECOND)
            session.pause()
            page.opens()
            last = page.takes().getLong("id")
            File(disk.dir, "unreadable-1.json").writeText("b1")
            page.calls.signOut()
            assertFalse(File(disk.dir, "unreadable-1.json").exists())
        }
        Bard(this, disk).run {
            val page = Window(this, Stage(playback, clock, scope))
            page.opens()
            assertTrue(page.takes().getLong("id") > last)
            assertEquals(7L, keep.state!!.done)
        }
    }

    @Test fun signingOutDoesNotWaitForGoogleToStopTheSound() = bard { page ->
        plays(SECOND)
        page.opens()
        page.takes()
        page.tokenGone = CompletableDeferred()
        val done = test.launch { page.calls.signOut() }
        now()
        assertEquals(PlayState.Idle, state)
        assertFalse(done.isCompleted)
        page.tokenGone.complete(Unit)
        now()
        assertTrue(done.isCompleted)
    }

    /** If the process ended with the books gone and no mark, the next start would show Bard signed in. */
    @Test fun signingOutForgetsNothingBeforeItIsOnDisk() = bard { page ->
        plays(SECOND)
        page.opens()
        page.takes()
        page.markWaits = CompletableDeferred()
        val done = test.launch { page.calls.signOut() }
        now()
        assertEquals(PlayState.Idle, state) // the sound waits for no disk
        assertFalse(keep.state!!.forgets || done.isCompleted)
        page.markWaits.complete(Unit)
        now()
        assertTrue(keep.state!!.forgets && done.isCompleted) // the second just heard is kept for the page
    }

    @Test fun signingOutTriesTheMarkAgainOnceThereIsRoom() = bard { page ->
        ready()
        page.opens()
        page.takes()
        page.marked = { keep.state!!.handoff == null }
        assertNull(code { page.calls.signOut() })
        assertEquals(listOf("on disk: false, a book", "on disk: true, empty"), page.steps.drop(1))
    }

    @Test fun signingOutSaysWhenTheMarkIsNotOnDisk() = bard { page ->
        ready()
        page.opens()
        page.takes()
        page.marked = { false }
        assertEquals("disk", code { page.calls.signOut() })
        assertNull(keep.state!!.handoff)
        assertEquals(1, page.covers.size)
    }

    @Test fun signingOutWithAFullDiskSaysSoAndDoesTheRest() = bard { page ->
        ready()
        page.opens()
        page.takes()
        testDisk.full = true
        assertEquals("disk", code { page.calls.signOut() })
        assertEquals(1, page.covers.size)
        assertEquals(1, page.queueGone)
        assertTrue(page.signedOut)
        assertNull(keep.state!!.handoff)
        testDisk.full = false
        page.takes() // the next step writes it
        assertFalse("b1" in File(testDisk.dir, "place.json").readText())
    }

    // ---- a book that is not open on the page

    private suspend fun Window.tells(record: JSONObject?, bookId: String = "b1", change: JSONObject.() -> Unit = {}) =
        calls.putProgress(JSONObject().put("bookId", bookId).put("progress", handoffJson(record, null, change)))
    private suspend fun Window.forgets() = tells(null) { put("forgottenAt", NOON) }

    /** Heard for the first time without a connection; the process ended, and Bard is there again without the book. */
    private suspend fun Bard.neverSent(page: Window, change: JSONObject.() -> Unit = {}) {
        page.opens()
        page.takes()
        page.hands { put("unsent", true).change() }
    }

    @Test fun aBookForgottenWithoutBeingOpenIsNotSentAgain() = bard { page ->
        neverSent(page)
        page.forgets()
        assertNull(keep.state!!.handoff)
        page.leaves()
        page.calls.leave()
        keep.sendNow().await()
        pass(MIN)
        assertNull(drive.record)
        assertFalse(retry.isSet)
    }

    /** The job of the first sending runs, at any moment of it, when Bard is opened and the book is forgotten. */
    @Test fun aBookForgottenWhileItIsSentStaysForgotten() = runTest {
        for (ms in 0L..60 step 3) Bard(this, TestDisk(folder.newFolder())).run {
            val page = Window(this, Stage(playback, clock, scope))
            neverSent(page)
            page.leaves()
            page.calls.leave()
            now()
            val sending = keep.sendNow()
            pass(ms)
            page.opens()
            page.takes()
            drive.entries.clear()
            page.forgets()
            page.leaves()
            page.calls.leave()
            sending.await()
            keep.sendNow().await()
            pass(MIN)
            assertNull("after $ms", drive.record)
            assertNull("after $ms", keep.state!!.handoff)
        }
    }

    /** Else what is heard in the notification after that would be of no book. */
    @Test fun aForgottenBookThatIsLoadedKeepsItsHandOff() = bard { page ->
        neverSent(page)
        page.loads()
        page.forgets()
        assertNull(keep.state!!.handoff!!.record)
        page.leaves()
        page.calls.leave()
        now()
        assertNull(drive.record)
        session.play()
        pass(5 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals(10 * MIN + 5 * SECOND, drive.record!!.partOffsetMs!!.let { (it + 500) / SECOND * SECOND })
    }

    /** The page sent it, and then it was forgotten on another device. */
    @Test fun whatThePageHasSentIsNotSentAgain() = bard { page ->
        neverSent(page)
        page.tells(JSONObject(record().toJson())) { put("base", "v1") }
        assertEquals("v1", keep.state!!.base)
        page.leaves()
        page.calls.leave()
        keep.sendNow().await()
        assertNull(drive.record)
    }

    /** The choice was open on the page that is gone, and only that one knew it. */
    @Test fun aQuestionStaysUntilTheBookIsOpenedAgain() = bard { page ->
        neverSent(page) { put("question", true) }
        page.tells(JSONObject(record().toJson())) { put("unsent", true) }
        assertTrue(keep.state!!.handoff!!.question)
        page.hands { put("unsent", true) }
        assertFalse(keep.state!!.handoff!!.question)
    }

    /** The page has an older place, or a forgetting from before: what native has is the only copy. */
    @Test fun aPlaceThatOnlyNativeStillHasIsSent() = bard { page ->
        neverSent(page) { put("goTo", goTo(3)) }
        val before = keep.state!!.handoff
        page.tells(JSONObject(record(ms = MIN, listenedAt = isoOf(NOON - 4 * HOUR)).toJson()))
        page.tells(null) { put("forgottenAt", NOON - 4 * HOUR) }
        page.tells(null, "b2") { put("forgottenAt", NOON) }
        assertEquals("bad-call", code { page.tells(null) })
        assertEquals(before, keep.state!!.handoff)
        page.leaves()
        page.calls.leave()
        keep.sendNow().await()
        assertEquals(10 * MIN, drive.record!!.partOffsetMs)
    }

    /** Minute 40 of the iPad, and [mine] with it, which the page has added. */
    private fun conflict(ipadAtMs: Long, vararg mine: ConflictEntry) = JSONObject(
        record(ms = 40 * MIN, listenedAt = isoOf(ipadAtMs), device = "ipad").copy(pendingConflict = mine.toList()).toJson(),
    )

    /** The page sent it into a conflict; the phone or the iPad listened last. Then another device forgot the book. */
    @Test fun whatThePageHasSentIntoAConflictIsNotSentAgain() = runTest {
        for (ipadAtMs in listOf(NOON - 4 * HOUR, NOON - 2 * HOUR)) Bard(this, TestDisk(folder.newFolder())).run {
            val page = Window(this, Stage(playback, clock, scope))
            neverSent(page)
            page.tells(conflict(ipadAtMs, entryOf(record()))) { put("base", "v1").put("question", true) }
            keep.state!!.handoff!!.run {
                assertEquals(40 * MIN, record!!.record.partOffsetMs)
                assertFalse(unsent)
                assertTrue(question)
            }
            page.leaves()
            page.calls.leave()
            keep.sendNow().await()
            pass(MIN)
            assertNull(drive.record)
        }
    }

    /** The conflict has other places, one of them later: what native has is still the only copy. */
    @Test fun aLaterPlaceInAConflictDoesNotHideOneThatOnlyNativeHas() = bard { page ->
        neverSent(page)
        val before = keep.state!!.handoff
        val mine = entryOf(record())
        val others = listOf(
            mine.copy(deviceId = "car"),
            mine.copy(listenedAt = isoOf(NOON - 3 * HOUR - 1)),
            mine.copy(partFileId = "f2"),
            mine.copy(partOffsetMs = 10 * MIN - 1),
            mine.copy(deviceId = "car", partOffsetMs = 50 * MIN, listenedAt = isoOf(NOON - HOUR)),
        )
        for (other in others) {
            page.tells(conflict(NOON - 4 * HOUR, other)) { put("base", "v1").put("question", true) }
            assertEquals("$other", before, keep.state!!.handoff)
        }
        page.leaves()
        page.calls.leave()
        keep.sendNow().await()
        assertEquals(10 * MIN, drive.record!!.partOffsetMs)
    }

    /** Heard natively since: that is nobody's to forget before the page has it. */
    @Test fun nothingIsForgottenWhileNativeOwnsThePlace() = bard { page ->
        neverSent(page)
        page.leaves()
        page.calls.leave()
        now()
        page.opens()
        page.forgets()
        assertNotNull(keep.state!!.handoff)
    }
}
