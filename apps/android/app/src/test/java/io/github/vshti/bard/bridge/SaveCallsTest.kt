package io.github.vshti.bard.bridge

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.Base64

class SaveCallsTest {
    @get:Rule val folder = TemporaryFolder()
    private val file by lazy { File(folder.root, "save/file") }
    private val calls by lazy { SaveCalls(file) }

    private fun put(text: String, first: Boolean) =
        runBlocking { calls.put(JSONObject(mapOf("first" to first, "base64" to Base64.getEncoder().encodeToString(text.toByteArray())))) }
    private fun codeOfFailure(work: () -> Unit): String = try { work(); "ok" } catch (e: Exception) { codeOf(e) }

    @Test fun `it comes in pieces, goes where it is wanted, and leaves nothing here`() {
        put("old", first = true)
        put("ab", first = true)
        put("cé", first = false)
        val to = ByteArrayOutputStream()
        assertTrue(runBlocking { calls.moveTo { to } })
        assertEquals("abcé", to.toString("UTF-8"))
        assertFalse(file.exists())
    }

    @Test fun `without a place it goes nowhere`() {
        put("ab", first = true)
        assertFalse(runBlocking { calls.moveTo(null) })
        assertFalse(file.exists())
        assertEquals("bad-call", codeOfFailure { put("c", first = false) })
    }

    @Test fun `a full disk is told`() {
        put("ab", first = true)
        assertEquals("disk", codeOfFailure { runBlocking { calls.moveTo { throw IOException("full") } } })
        assertFalse(file.exists())
    }
}
