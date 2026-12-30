package io.github.vshti.bard.play

import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.NOON
import io.github.vshti.bard.keep.TestDisk
import java.io.File
import kotlin.math.roundToLong
import kotlinx.coroutines.test.runTest
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SECOND = 1_000L

class HeardLogTest {
    @get:Rule val folder = TemporaryFolder()
    private fun bard(work: suspend Bard.() -> Unit) = runTest { Bard(this, TestDisk(folder.root)).work() }
    private val Bard.rows get() = heardLog.all().first

    /** The same cases as for the web app, gone through in the same way: `tests/core/stats/listening.test.ts`. */
    @Test fun itCountsAsTheWebAppDoes() {
        val cases = JSONArray(File("../../web/tests/fixtures/heard.json").readText())
        for (i in 0 until cases.length()) {
            val case = cases.getJSONObject(i)
            val heard = mutableListOf<List<Any>>()
            val start = 1_000_000L
            val recorder = ListenRecorder {
                heard += listOf(it.file, it.fromMs, it.toMs, it.at - start, it.tookMs.roundToLong(), it.speed)
            }
            var now = start
            val steps = case.getJSONArray("steps")
            for (n in 0 until steps.length()) {
                val step = steps.getJSONObject(n)
                if (step.has("wait")) now += step.getLong("wait")
                else if (step.has("silent")) {
                    recorder.report(null, now)
                    now += step.getLong("silent")
                } else {
                    val speed = step.optDouble("speed", 1.0)
                    val real = step.optDouble("real", speed)
                    for (t in 0..step.getLong("for") step 250) {
                        recorder.report(SoundAt("b", step.getString("file"), step.getLong("ms") + (t * real).toLong(), speed), now + t)
                    }
                    now += step.getLong("for")
                }
            }
            recorder.report(null, now)
            val gives = case.getJSONArray("gives")
            val expected = (0 until gives.length()).map { g ->
                gives.getJSONArray(g).run { listOf(getString(0), getLong(1), getLong(2), getLong(3), getLong(4), getDouble(5)) }
            }
            assertEquals(case.getString("name"), expected, heard)
        }
    }

    @Test fun whatIsHeardWithoutTheScreensIsKept() = bard {
        plays(3 * MIN)
        session.pause()
        pass(SECOND)
        assertTrue("$rows", rows.size in 3..4)
        val start = 10 * MIN - 10 * SECOND
        assertEquals(listOf("b1", "f1"), rows[0].run { listOf(getString("book"), getString("file")) })
        assertTrue("$rows", rows[0].getLong("fromMs") in start..start + 500)
        assertTrue("$rows", rows.last().getLong("toMs") in start + 3 * MIN - 500..start + 3 * MIN + 500)
        assertTrue("$rows", rows.sumOf { it.getLong("tookMs") } in 3 * MIN - 1_000..3 * MIN + 500)
        assertTrue("$rows", rows[0].getLong("at") in NOON..NOON + 1_000)
        rows.zipWithNext { a, b -> assertEquals(a.getLong("toMs"), b.getLong("fromMs")) }
    }

    @Test fun theScreensCountForThemselves() = bard {
        plays(20 * SECOND)
        opens()
        assertTrue(playback.hasSound)
        val before = rows.toString()
        assertEquals(1, rows.size)
        pass(3 * MIN)
        assertEquals(before, rows.toString())
        leaves()
        pass(20 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals(2, rows.size)
    }

    @Test fun whatThePageHasGoesAndTheRestStays() = bard {
        plays(20 * SECOND)
        session.pause()
        pass(SECOND)
        val upTo = heardLog.all().second
        session.play()
        pass(20 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals(2, rows.size)
        heardLog.drop(upTo)
        assertEquals(1, rows.size)
        heardLog.drop(upTo) // a page that asks twice
        assertEquals(1, rows.size)
        heardLog.drop(heardLog.all().second)
        assertEquals(0, rows.size)
        assertFalse(heardFile.exists())
    }

    /** Android ends the process in the middle of a line. */
    @Test fun aLineThatWasCutOffSpoilsOnlyItself() = bard {
        heardFile.writeText(JSONObject().put("book", "b1").put("id", 1).toString() + "\n{\"book\":\"b")
        plays(20 * SECOND)
        session.pause()
        pass(SECOND)
        assertEquals(2, rows.size)
    }
}
