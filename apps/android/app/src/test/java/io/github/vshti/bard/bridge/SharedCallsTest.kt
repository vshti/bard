package io.github.vshti.bard.bridge

import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.util.Base64

private class Text(override val name: String, private val text: String, private val saysSize: Boolean = true) : SharedFile {
    var opened = 0
    var closed = 0
    override val size: Long? get() = if (saysSize) text.length.toLong() else null
    override fun open(): InputStream {
        opened++
        return object : ByteArrayInputStream(text.toByteArray()) {
            override fun close() { closed++ }
        }
    }
}

class SharedCallsTest {
    private val calls = SharedCalls()

    private fun take(vararg files: SharedFile) = runBlocking { calls.take(files.toList()) }
    private fun last() = runBlocking { calls.last() }
    private fun read(id: Long, file: Int, at: Int, length: Int): String = runBlocking {
        val data = JSONObject(mapOf("id" to id, "file" to file, "at" to at, "length" to length))
        String(Base64.getDecoder().decode(calls.read(data).getString("base64")))
    }
    private fun codeOfFailure(work: () -> Unit): String = try { work(); "ok" } catch (e: Exception) { codeOf(e) }

    @Test fun `pieces that follow each other come from one opening, and an earlier one from another`() {
        val book = Text("Dune.m4b", "0123456789")
        take(book)
        assertEquals("0123", read(1, 0, 0, 4))
        assertEquals("4567", read(1, 0, 4, 4))
        assertEquals(1, book.opened)
        assertEquals("2345", read(1, 0, 2, 4))
        assertEquals("89", read(1, 0, 8, 4))
        assertEquals("disk", codeOfFailure { read(1, 0, 11, 4) })
        assertEquals(book.opened, book.closed)
    }

    @Test fun `a file that doesn't say its size is counted once, and one that can't be read is empty`() {
        val book = Text("Dune.m4b", "0123456789", saysSize = false)
        val gone = object : SharedFile {
            override val name = "gone.mp3"
            override val size: Long? = null
            override fun open(): InputStream = throw IOException("gone")
        }
        take(book, gone)
        last()
        assertEquals("[10,0]", last().getJSONArray("files").let { all -> (0..1).map { all.getJSONObject(it).getLong("size") } }.toString().replace(" ", ""))
        assertEquals(1, book.opened)
    }

    @Test fun `the last ones show, and those before can be read until they are dropped`() {
        take(Text("a.mp3", "aaa"))
        take(Text("b.mp3", "bbb"))
        assertEquals(2, last().getLong("id"))
        assertEquals("aaa", read(1, 0, 0, 3))
        runBlocking { calls.drop(JSONObject().put("id", 2)) }
        assertEquals("a.mp3", last().getJSONArray("files").getJSONObject(0).getString("name"))
        runBlocking { calls.drop(JSONObject().put("id", 1)) }
        assertEquals(0, last().getJSONArray("files").length())
        assertEquals("bad-call", codeOfFailure { read(1, 0, 0, 3) })
    }

    @Test fun `nothing of Bard's own can be shared with it, and no path`() {
        val own = "io.github.vshti.bard"
        assertTrue(mayBeShared("content", "media", own))
        assertTrue(mayBeShared("content", "10@com.android.providers.media.documents", own))
        assertFalse(mayBeShared("file", "", own))
        assertFalse(mayBeShared("content", own, own))
        assertFalse(mayBeShared("content", "0@$own.files", own))
        assertFalse(mayBeShared("content", null, own))
    }

    @Test fun `only a whole code of Bard's own opens Setup`() {
        val view = "android.intent.action.VIEW"
        assertEquals("a.12-ab.GOCSPX-x", setupCodeOf(view, "bard", "setup", "a.12-ab.GOCSPX-x"))
        assertEquals(null, setupCodeOf(view, "bard", "setup", null))
        assertEquals(null, setupCodeOf(view, "bard", "setup", "a/b'"))
        assertEquals(null, setupCodeOf(view, "https", "setup", "a.b.c"))
        assertEquals(null, setupCodeOf(view, "bard", "other", "a.b.c"))
        assertEquals(null, setupCodeOf("android.intent.action.MAIN", "bard", "setup", "a.b.c"))
    }

    @Test fun `a name without an ending gets that of its type`() {
        assertEquals("Dune.m4b", namedLike("Dune.m4b", "m4a"))
        assertEquals("Vol. 1 Dune.mp3", namedLike("Vol. 1 Dune", "mp3"))
        assertEquals("Dune", namedLike("Dune", null))
    }
}
