package io.github.vshti.bard.bridge

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.Base64

class PdfCallsTest {
    @get:Rule val folder = TemporaryFolder()
    private val file by lazy { File(folder.root, "pdf/open.pdf") }
    private val log = mutableListOf<String>()
    private val calls by lazy {
        PdfCalls(file) { f ->
            val text = f.readText()
            if (text == "bad") throw SecurityException("password")
            object : Pages {
                override val count = text.length
                override fun draw(page: Int, width: Int) = if (text[page] == '!') throw OutOfMemoryError() else "${text[page]}$width".toByteArray()
                override fun close() { log += "closed $text" }
            }
        }
    }

    private fun of(doc: Int, vararg more: Pair<String, Any>) = JSONObject(mapOf("doc" to doc, *more))
    private fun put(doc: Int, text: String, first: Boolean = true) =
        runBlocking { calls.put(of(doc, "first" to first, "base64" to Base64.getEncoder().encodeToString(text.toByteArray()))) }
    private fun open(doc: Int) = runBlocking { calls.open(of(doc)).getInt("pages") }
    private fun page(doc: Int, page: Int) = runBlocking {
        String(Base64.getDecoder().decode(calls.page(of(doc, "page" to page, "width" to 9)).getString("base64")))
    }
    private fun codeOfFailure(work: () -> Unit): String = try { work(); "ok" } catch (e: Exception) { codeOf(e) }

    @Test fun `it comes in pieces, and its pages are drawn`() {
        put(1, "ab")
        put(1, "c", first = false)
        assertEquals(3, open(1))
        assertEquals("c9", page(1, 2))
        assertEquals("bad-call", codeOfFailure { page(1, 3) })
        runBlocking { calls.close(of(1)) }
        assertFalse(file.exists())
        assertEquals(listOf("closed abc"), log)
        assertEquals("bad-call", codeOfFailure { page(1, 0) })
    }

    @Test fun `a page too large for the memory fails alone`() {
        put(1, "a!")
        open(1)
        assertEquals("failed", codeOfFailure { page(1, 1) })
        assertEquals("a9", page(1, 0))
    }

    @Test fun `another one takes its place, and the earlier one can do it no harm`() {
        put(1, "ab")
        open(1)
        put(2, "xyz")
        assertEquals("bad-call", codeOfFailure { put(1, "c", first = false) })
        assertEquals("bad-call", codeOfFailure { open(1) })
        runBlocking { calls.close(of(1)) }
        assertEquals(3, open(2))
        assertEquals("x9", page(2, 0))
    }

    @Test fun `one that can't be read is an error, and leaves nothing once it is closed`() {
        put(1, "bad")
        assertEquals("failed", codeOfFailure { open(1) })
        runBlocking { calls.close(of(1)) }
        assertFalse(file.exists())
    }

    @Test fun `what an earlier process left goes`() {
        file.parentFile!!.mkdirs()
        file.writeText("old")
        runBlocking { calls.clear() }
        assertFalse(file.exists())
    }

    @Test fun `a page is as wide as asked, but never too large for the memory`() {
        assertEquals(2000 to 2828, sizeOf(1000, 1414, 2000))
        val (wide, high) = sizeOf(100, 5000, 2000)
        assert(wide.toLong() * high <= 12_000_000) { "$wide x $high" }
        assert(wide in 480..490)
    }
}
