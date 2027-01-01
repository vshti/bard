package io.github.vshti.bard.bridge

import android.content.ActivityNotFoundException
import io.github.vshti.bard.drive.Answer
import io.github.vshti.bard.drive.BrowserSignIn
import io.github.vshti.bard.drive.Http
import io.github.vshti.bard.drive.HttpAnswer
import io.github.vshti.bard.drive.HttpRequest
import io.github.vshti.bard.drive.Key
import io.github.vshti.bard.drive.OwnKey
import io.github.vshti.bard.drive.SCOPES
import io.github.vshti.bard.drive.TokenDesk
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLDecoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SignInCallsTest {
    private var kept: String? = null
    private var isFull = false
    private val own = OwnKey({ kept }, { if (isFull) throw IOException("full") else kept = it })
    private val log = mutableListOf<String>()
    private var old: String? = null
    private var reached = 200
    private val desk = object : TokenDesk {
        override suspend fun ask(form: Map<String, String>) = Answer("a", "r", 3_600_000, SCOPES)
    }
    private val drive = object : Http {
        override suspend fun ask(request: HttpRequest) =
            if (request.token == old) HttpAnswer(200, """{"files":[{"id":"f"}]}""") else HttpAnswer(reached, "")
    }

    private fun run(work: suspend (SignInCalls) -> Unit) = runBlocking {
        val effects = object : SignInEffects {
            override suspend fun oldToken() = old
            override fun wait(on: Boolean) { log += if (on) "waits" else "waits no more" }
            override fun signedIn(adds: Boolean) { log += "signed in" }
            override fun comeBack() { log += "back" }
        }
        withTimeout(10_000) { work(SignInCalls(own, drive, this@runBlocking, effects) { key, adds -> BrowserSignIn(key, adds, desk) }) }
    }

    /** The browser, which says yes at once. */
    private fun allow(url: String) {
        val query = url.substringAfter('?').split('&').associate { it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8") }
        Thread { (URI("${query["redirect_uri"]}/?code=c&state=${query["state"]}").toURL().openConnection() as HttpURLConnection).responseCode }.start()
    }

    @Test fun signsIn() = run {
        assertEquals("no_key", it.signIn(false) {})
        it.setKey(Key("id", "s"))
        assertEquals(null, it.signIn(false, ::allow))
        assertTrue(own.isSignedIn)
        assertEquals(listOf("waits", "signed in", "waits no more", "back"), log)
    }

    @Test fun aKeyOfAnotherProjectChangesNothing() = run {
        old = "old"
        reached = 404
        it.setKey(Key("id", "s"))
        assertEquals("other_project", it.signIn(false, ::allow))
        assertFalse(own.isSignedIn || "signed in" in log)
        assertEquals("back", log.last())
        reached = 200
        assertEquals(null, it.signIn(false, ::allow))
    }

    @Test fun aFullDeviceStaysAsItWas() = run {
        it.setKey(Key("id", "s"))
        isFull = true
        assertEquals("disk", it.signIn(false, ::allow))
        assertFalse(own.isSignedIn || "signed in" in log)
    }

    @Test fun aSecondOneTakesOverAndItCanBeGivenUp() = run { calls ->
        calls.setKey(Key("id", "s"))
        withContext(Dispatchers.Default) { } // the two below begin in their order
        runBlocking {
            val opened = mutableListOf<String>()
            val first = async { calls.signIn(false) { opened += it } }
            while (opened.isEmpty()) delay(10)
            calls.openAgain()
            assertEquals(opened[0], opened[1])
            val second = async { calls.signIn(false) { opened += it } }
            while (opened.size < 3) delay(10)
            assertEquals("given_up", first.await())
            calls.giveUp()
            assertEquals("given_up", second.await())
            assertFalse("back" in log)
            assertEquals("waits no more", log.last())
        }
    }

    @Test fun withoutABrowserItSaysSo() = run {
        it.setKey(Key("id", "s"))
        assertEquals("no_browser", it.signIn(false) { throw ActivityNotFoundException() })
        assertEquals(listOf("waits", "waits no more"), log)
    }
}
