package io.github.vshti.bard.update

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val BASE = "https://example.test/releases"
private const val INSTALLED = 100L

class UpdatesTest {
    @get:Rule val folder = TemporaryFolder()

    private val apk = ByteArray(300_000) { (it * 7).toByte() }
    private fun sum(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private fun told(change: JSONObject.() -> Unit = {}) =
        JSONObject().put("version", "26.1231.525").put("code", 101).put("size", apk.size).put("sha256", sum(apk)).apply(change).toString()

    private var text = told()
    private var file: () -> InputStream = { ByteArrayInputStream(apk) }
    private var free = Long.MAX_VALUE / 4
    private val asked = mutableListOf<String>()
    private val updates by lazy {
        Updates(File(folder.root, "update"), INSTALLED, BASE, { url ->
            asked += url
            if (url.endsWith(".json")) text.byteInputStream() else file()
        }, { free })
    }
    private val left get() = File(folder.root, "update").list().orEmpty().toList()

    private fun why(work: suspend () -> Unit): UpdateTrouble? = runBlocking {
        try {
            work()
            null
        } catch (e: UpdateFailed) {
            e.why
        }
    }

    @Test fun onlyALaterOneIsNew() {
        assertEquals("26.1231.525", newerThan(100, told())!!.name)
        assertNull(newerThan(101, told()))
        assertNull(newerThan(102, told()))
    }

    @Test fun whatCanBeNoVersionIsRefused() {
        val bad = listOf(
            "", "<html>", "{}", told { put("version", "../../other") }, told { put("version", "1.2.3/x") }, told { put("sha256", "abc") },
            told { put("size", 0) }, told { put("size", 1_000_000_000_000) }, told { remove("code") },
        )
        for (one in bad) assertEquals(one, UpdateTrouble.Failed, why { newerThan(1, one) })
    }

    @Test fun itIsLoadedWhole() = runBlocking {
        val heard = mutableListOf<Double>()
        assertEquals("26.1231.525", updates.check()!!.name)
        assertArrayEquals(apk, updates.load { heard += it }.readBytes())
        assertEquals(listOf("$BASE/latest/download/android.json", "$BASE/download/v26.1231.525/Bard.apk"), asked)
        assertEquals(1.0, heard.last(), 0.0)
        assertEquals(heard.distinct().sorted(), heard)
    }

    @Test fun nothingIsLoadedBeforeOneIsFound() {
        assertEquals(UpdateTrouble.Failed, why { updates.load {} })
        text = told { put("code", INSTALLED) }
        assertNull(runBlocking { updates.check() })
        assertEquals(UpdateTrouble.Failed, why { updates.load {} })
    }

    @Test fun aFileThatIsNotTheOnePromisedLeavesNothing() {
        val wrong = mapOf(
            UpdateTrouble.Failed to apk.copyOf().also { it[5]++ },
            UpdateTrouble.Offline to apk.copyOf(1_000),
        )
        for ((trouble, bytes) in wrong) {
            file = { ByteArrayInputStream(bytes) }
            assertEquals(trouble, why { updates.check(); updates.load {} })
            assertEquals(emptyList<String>(), left)
        }
        file = { ByteArrayInputStream(apk + 1) }
        assertEquals(UpdateTrouble.Failed, why { updates.check(); updates.load {} })
        assertEquals(emptyList<String>(), left)
    }

    @Test fun offline() {
        file = { throw IOException("no") }
        assertEquals(UpdateTrouble.Offline, why { updates.check(); updates.load {} })
        file = { ByteArrayInputStream(apk) }
        assertNull(why { updates.load {} }) // the same one again
        assertTrue(left.isNotEmpty())
    }

    @Test fun aFullPhoneIsToldBeforehand() {
        free = apk.size.toLong()
        assertEquals(UpdateTrouble.Full, why { updates.check(); updates.load {} })
        assertEquals(1, asked.size)
    }
}
