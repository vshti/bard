package io.github.vshti.bard.drive

import java.net.HttpURLConnection
import java.net.Socket
import java.net.URI
import java.net.URLDecoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SignInTest {
    private val desk = FakeDesk { Answer("a", "r", 3_600_000, SCOPES) }
    private val key = Key("me", "s&cret")
    private val way = BrowserSignIn(key, adds = false, desk, "https://google.test/auth")
    private val query = way.url.substringAfter('?').split('&').associate {
        it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8")
    }
    private val address = query.getValue("redirect_uri")

    private fun visit(path: String): Pair<Int, String> {
        val line = URI("$address$path").toURL().openConnection() as HttpURLConnection
        val status = line.responseCode
        return status to (if (status < 400) line.inputStream else line.errorStream).use { String(it.readBytes()) }
    }
    private fun isOpen() = runCatching { Socket("127.0.0.1", URI(address).port).close() }.isSuccess

    @Test fun theChallengeIsTheOneOfRfc7636() =
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))

    @Test fun signsInAndIsNotLedAstray() = runBlocking {
        assertEquals(SCOPES.joinToString(" "), query["scope"])
        assertEquals(listOf("me", "code", "offline", "consent", "S256"), listOf("client_id", "response_type", "access_type", "prompt", "code_challenge_method").map(query::get))
        var took: Answer? = null
        val waits = async(Dispatchers.IO) { way.finish { took = it } }
        Socket("127.0.0.1", URI(address).port).use { // says nothing
            assertEquals(404, visit("/favicon.ico").first)
            for (path in listOf("/?code=evil&state=guessed", "/?code=evil", "/?error=evil&state=")) assertEquals(400, visit(path).first)
            val (status, text) = visit("/?state=${query["state"]}&code=4%2Fgood")
            assertEquals(200, status)
            assertTrue("Bard is connected" in text && "good" !in text)
            withTimeout(3_000) { waits.await() }
        }
        assertEquals("r", took!!.refresh)
        val form = desk.asked.single()
        assertEquals(listOf("4/good", "s&cret", address), listOf("code", "client_secret", "redirect_uri").map(form::get))
        assertEquals(query["code_challenge"], challengeOf(form.getValue("code_verifier")))
        assertFalse(isOpen())
    }

    private fun endsWith(path: String, answer: () -> Answer = desk.answer): Exception = runBlocking {
        desk.answer = answer
        val end = async(Dispatchers.IO) { runCatching { way.finish {} } }
        assertTrue("finish" in visit("/?state=${query["state"]}&$path").second)
        end.await().exceptionOrNull() as Exception
    }

    @Test fun saysThatTheListenerSaidNo() = assertEquals("access_denied", endsWith("error=access_denied").message)
    @Test fun saysThatGoogleDoesNotTakeTheKey() =
        assertEquals("token exchange failed (401): invalid_client", endsWith("code=x") { throw Denied("invalid_client", 401) }.message)
    @Test fun saysThatAPermissionIsMissing() =
        assertEquals("missing_permission", endsWith("code=x") { Answer("a", "r", 1, setOf(SCOPES.first())) }.message)
    @Test fun withoutAConnectionItIsNoRefusal() = assertTrue(endsWith("code=x") { throw GoogleFailure("network") } is GoogleFailure)

    @Test fun givenUpItClosesTheAddress() = runBlocking {
        val waits = async(Dispatchers.IO) { way.finish {} }
        delay(100)
        assertTrue(isOpen())
        withTimeout(3_000) { waits.cancelAndJoin() }
        assertFalse(isOpen())
    }

    @Test fun addingBooksIsAskedForApart() {
        BrowserSignIn(key, adds = true, desk).use { assertTrue(URLDecoder.decode(it.url, "UTF-8").contains("drive.appdata $ADD_SCOPE")) }
    }

    /** Drive as the two tokens see it. */
    private fun same(list: HttpAnswer, file: Int, old: String? = "old") = runBlocking {
        val http = object : Http {
            override suspend fun ask(request: HttpRequest): HttpAnswer = if (request.token == "old") list else {
                assertTrue(request.url.contains("/files/f1?") && request.token == "new")
                HttpAnswer(file, "")
            }
        }
        runCatching { reachesSameFolder(http, old, "new") }
    }

    @Test fun knowsTheKeyOfAnotherProjectByItsFolder() {
        val one = HttpAnswer(200, """{"files":[{"id":"f1"}]}""")
        assertEquals(listOf(true, false), listOf(200, 404).map { same(one, it).getOrThrow() })
        assertTrue(same(one, 500).exceptionOrNull() is GoogleFailure)
        assertEquals(listOf(true, true, true), listOf(same(one, 404, old = null), same(HttpAnswer(401, ""), 404), same(HttpAnswer(200, """{"files":[]}"""), 404)).map { it.getOrThrow() })
    }
}
