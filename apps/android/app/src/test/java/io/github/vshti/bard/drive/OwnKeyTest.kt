package io.github.vshti.bard.drive

import java.io.IOException
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

internal class MemoryText(var text: String? = null, var fails: Boolean = false) {
    fun write(next: String) { if (fails) throw IOException("full") else text = next }
    fun key() = OwnKey({ text }, ::write)
}

internal class FakeDesk(var answer: () -> Answer = { Answer("t", null, 3_600_000, null) }) : TokenDesk {
    val asked = mutableListOf<Map<String, String>>()
    override suspend fun ask(form: Map<String, String>): Answer { asked += form; return answer() }
}

private fun why(work: () -> Unit) = assertThrows(Exception::class.java) { work() }

class OwnKeyTest {
    private val disk = MemoryText()
    private val own = disk.key()
    private val key = Key("id", "secret")
    private var now = 0L

    private fun signedIn() = own.apply { set(key); signedIn(key, "r", SCOPES) }

    @Test fun aNewStartFindsTheKeyAndTheSignIn() {
        assertNull(own.now())
        signedIn()
        val later = disk.key()
        assertTrue(later.isSignedIn && later.now()!!.key.isSame(key) && later.now()!!.scopes == SCOPES)
        later.signOut()
        assertFalse(disk.key().isSignedIn)
        assertEquals("id", disk.key().now()!!.key.id)
    }

    @Test fun theSameKeyKeepsTheSignInAndAnotherDoesNot() {
        signedIn().set(Key("id", "secret"))
        assertTrue(own.isSignedIn)
        own.set(Key("id", "new secret"))
        assertFalse(own.isSignedIn)
        assertThrows(IOException::class.java) { own.signedIn(key, "r", SCOPES) }
    }

    @Test fun whatIsNotOnTheDiskIsNotSo() {
        own.set(key)
        disk.fails = true
        assertThrows(IOException::class.java) { own.signedIn(key, "r", SCOPES) }
        assertFalse(own.isSignedIn)
    }

    @Test fun aTextThatNobodyCanReadIsNoKey() {
        for (text in listOf("", "no json", "{}")) assertNull(MemoryText(text).key().now())
    }

    @Test fun aTokenIsUsedUntilShortlyBeforeItsEnd() = runTest {
        signedIn()
        var n = 0
        val desk = FakeDesk { Answer("t${++n}", null, 3_600_000, null) }
        val google = OwnGoogle(own, desk) { now }
        assertEquals("t1", google.authorize(false).token)
        assertEquals(mapOf("grant_type" to "refresh_token", "client_id" to "id", "client_secret" to "secret", "refresh_token" to "r"), desk.asked.single())
        now = 3_400_000
        assertEquals("t1", google.authorize(false).token)
        now = 3_500_000
        assertEquals("t2", google.authorize(false).token)
        google.clear("one from before")
        assertEquals("t3", google.authorize(false).token)
        assertEquals(SCOPES, google.authorize(false).scopes)
    }

    @Test fun anotherSignInDoesNotGetTheTokenOfTheOneBefore() = runTest {
        signedIn()
        val desk = FakeDesk { Answer("first", null, 3_600_000, null) }
        val google = OwnGoogle(own, desk) { now }
        google.authorize(false)
        own.signedIn(key, "r2", SCOPES)
        desk.answer = { Answer("second", null, 3_600_000, null) }
        assertEquals("second", google.authorize(false).token)
        // The same refresh token, but the listener has allowed more.
        own.signedIn(key, "r2", SCOPES + ADD_SCOPE)
        assertEquals(SCOPES + ADD_SCOPE, google.authorize(true).scopes)
    }

    @Test fun onlyWhatIsForGoodNeedsTheListener() = runTest {
        signedIn()
        val desk = FakeDesk()
        val google = OwnGoogle(own, desk) { now }
        for (why in listOf("invalid_grant", "invalid_client", "deleted_client")) {
            desk.answer = { throw Denied(why, 400) }
            assertTrue(google.authorize(false).needsUi)
        }
        desk.answer = { throw Denied("odd", 400) }
        assertEquals("google 400", runCatching { google.authorize(false) }.exceptionOrNull()?.message)
        assertTrue(own.isSignedIn)
    }

    @Test fun signingOutForgetsTheSignInAndKeepsTheKey() = runBlocking {
        signedIn()
        val google = OwnGoogle(own, FakeDesk()) { now }
        val mark = object : SignOutMark { override var signedOut = false; override var adds = false }
        val tokens = Tokens(google, mark) { now }
        assertTrue(tokens.get(false) is TokenResult.Ok)
        tokens.signOut()
        assertFalse(own.isSignedIn)
        assertEquals("id", own.now()!!.key.id)
        assertTrue(google.authorize(false).needsUi)
    }

    @Test fun theOldSignInGoesOnUntilThereIsOneOfTheirOwn() = runTest {
        var isOwn = false
        val old = object : Google {
            var fails: String? = null
            override suspend fun authorize(adds: Boolean) = fails?.let { throw GoogleFailure(it) } ?: Grant("old", SCOPES, false)
            override suspend fun clear(token: String) = Unit
        }
        val google = EitherGoogle(OwnGoogle(own, FakeDesk()) { now }, old) { isOwn || own.isSignedIn }
        own.set(key)
        assertEquals("old", google.authorize(false).token)
        old.fails = "api 7"
        assertThrows(GoogleFailure::class.java) { runBlocking { google.authorize(false) } }
        old.fails = "api 10" // its key was deleted in the Google project
        assertTrue(google.authorize(false).needsUi)
        signedIn()
        assertEquals("t", google.authorize(false).token)
        isOwn = true
        own.signOut() // as when Android has lost what was locked
        old.fails = null
        assertTrue(google.authorize(false).needsUi)
    }

    @Test fun readsGooglesAnswers() {
        val answer = answerOf(200, """{"access_token":"a","refresh_token":"r","expires_in":3599,"scope":"x y"}""")
        assertEquals(listOf("a", "r", 3_599_000L, setOf("x", "y")), listOf(answer.token, answer.refresh, answer.lastsMs, answer.scopes))
        assertNull(answerOf(200, """{"access_token":"a"}""").scopes)
        assertEquals("invalid_client", why { answerOf(401, """{"error":"invalid_client","error_description":"somebody@example.com"}""") }.message)
        for ((status, text) in listOf(200 to "<html>", 502 to "{}", 429 to "{}")) assertTrue(why { answerOf(status, text) } is GoogleFailure)
    }
}
