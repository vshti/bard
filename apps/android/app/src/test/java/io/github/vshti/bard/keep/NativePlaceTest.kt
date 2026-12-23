package io.github.vshti.bard.keep

import io.github.vshti.bard.place.timeOf
import java.io.File
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

private fun JSONObject.only(vararg names: String): JSONObject {
    val unknown = keys().asSequence().toSet() - names.toSet()
    assertTrue("unknown keys $unknown", unknown.isEmpty())
    return this
}

private val cases = JSONObject(File(System.getProperty("bard.nativePlace")!!).readText()).only("about", "now", "cases")

/** The cases that the web app's stand-in passes too: one attempt to send, from what is on disk. */
@RunWith(Parameterized::class)
class NativePlaceTest(private val name: String, private val case: JSONObject) {
    @get:Rule val folder = TemporaryFolder()

    @Test fun doesWithOneAttemptWhatTheEngineCountsOn() = runTest {
        // `after` is the engine's work.
        case.only("name", "handoff", "known", "listened", "drive", "expect", "written", "after")
        case.getJSONObject("handoff").only(
            "v", "device", "book", "record", "base", "unsent", "question", "speed", "sleep", "settings",
        )
        val drive = MemoryDrive()
        var wrong: Int? = null
        val name = "progress/${case.getJSONObject("handoff").getJSONObject("book").getString("id")}.json"
        when (val inDrive = case.get("drive")) {
            JSONObject.NULL -> {}
            "unreachable" -> wrong = 503
            "unauthorized" -> wrong = 401
            is JSONObject -> {
                inDrive.only("record", "text", "version")
                drive.put(if (inDrive.has("text")) inDrive.getString("text") else inDrive.getJSONObject("record").toString(), name)
                drive.entries.single().version = inDrive.getString("version")
            }
            else -> throw AssertionError("unknown drive $inDrive")
        }
        drive.refuse = { wrong }

        val state = JSONObject().put("v", 1).put("handoff", case.getJSONObject("handoff"))
            .put("known", case.get("known")).put("kept", case.get("listened"))
        File(folder.root, "place.json").writeText(state.toString())
        val clock = TestClock().apply { dateMs = timeOf(cases.getString("now")) }
        val phone = Phone(TestDisk(folder.root), clock, drive)
        val before = phone.store.state
        assertEquals(case.getJSONObject("handoff").getJSONObject("book").getString("id"), before.handoff!!.book.id)
        val textBefore = drive.entries.singleOrNull()?.text

        val sent = phone.sender.sendNow()

        val expected = mapOf("write" to Sent.Written, "keep" to Sent.Kept, "retry" to Sent.Later, "nothing" to Sent.Nothing)
        assertEquals(expected.getValue(case.getString("expect")), sent)
        if (sent == Sent.Written) {
            val written = JSONObject(drive.writes.single().text)
            assertTrue("$written", sameJson(case.getJSONObject("written"), written))
            assertNull(phone.store.state.kept)
            assertEquals(drive.entries.single().version, phone.store.state.known!!.version)
        } else {
            assertTrue(case.isNull("written"))
            assertTrue(drive.writes.isEmpty())
            assertEquals(textBefore, drive.entries.singleOrNull()?.text)
            assertEquals(before.kept, phone.store.state.kept)
            assertEquals(before.known, phone.store.state.known)
        }
        assertEquals(phone.store.state, PlaceStore(FolderDisk(folder.root), clock).also { it.read() }.state)
    }

    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun all(): List<Array<Any>> = cases.getJSONArray("cases").let { all ->
            check(all.length() > 0) { "no cases" }
            (0 until all.length()).map(all::getJSONObject).map { arrayOf(it.getString("name"), it) }
        }
    }
}
