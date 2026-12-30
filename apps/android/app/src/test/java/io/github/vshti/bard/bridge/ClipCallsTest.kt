package io.github.vshti.bard.bridge

import io.github.vshti.bard.keep.Slice
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class ClipCallsTest {
    private val played = mutableListOf<Clip>()
    private var front = true
    private var signedOut = false
    private val calls = ClipCalls({ front }, { signedOut }, object : ClipSound {
        override suspend fun play(clip: Clip) { played += clip }
        override fun stop() = Unit
    })

    private fun play(change: JSONObject.() -> Unit = {}): String {
        val inside = JSONObject().put("fileId", "epub").put("at", 10).put("size", 50).put("packed", JSONObject.NULL).put("of", 100)
        val data = JSONObject().put("fileId", "epub!a.mp3").put("inside", inside)
            .put("beginMs", 1000.4).put("endMs", 2000).put("rate", 1.5).put("volume", 1)
        return try { runBlocking { calls.play(data.apply(change)) }; "ok" } catch (e: Exception) { codeOf(e) }
    }

    @Test fun `a sentence is played from where it lies in the ebook`() {
        assertEquals("ok", play())
        assertEquals(listOf(Clip("epub!a.mp3", Slice("epub", 10, 50, null, 100), 1000, 2000, 1.5f, 1f)), played)
    }

    @Test fun `nothing is played for a call that makes no sense, off the screen, or signed out`() {
        assertEquals("bad-call", play { put("endMs", 1000) })
        assertEquals("bad-call", play { put("beginMs", -1) })
        assertEquals("bad-call", play { put("rate", 0) })
        assertEquals("bad-call", play { put("volume", 2) })
        assertEquals("bad-call", play { remove("inside") })
        front = false
        assertEquals("not-on-screen", play())
        front = true
        signedOut = true
        assertEquals("refused", play())
        assertEquals(emptyList<Clip>(), played)
    }
}
