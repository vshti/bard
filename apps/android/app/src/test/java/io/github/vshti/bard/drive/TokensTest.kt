package io.github.vshti.bard.drive

import java.util.ArrayDeque
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Keeps handing out the same token until it is cleared, as Play services does. */
private class FakeGoogle : Google {
    val calls = mutableListOf<String>()
    var scopes = SCOPES
    var needsUi = false
    var givesAdding = true
    val failures = ArrayDeque<Exception>()
    var takesMs = 100L
    var busy = 0
    var mostAtOnce = 0
    private var issued = 1
    private var cached = "t1"

    override suspend fun authorize(adds: Boolean): Grant = call(if (adds) "authorize adding" else "authorize") {
        val asks = needsUi || adds && !givesAdding
        Grant(if (asks) null else cached, if (asks) emptySet() else if (adds) scopes + ADD_SCOPE else scopes, asks)
    }

    override suspend fun clear(token: String) = call("clear $token") {
        if (token == cached) cached = "t${++issued}"
    }

    private suspend fun <R> call(name: String, answer: () -> R): R {
        calls += name
        mostAtOnce = maxOf(mostAtOnce, ++busy)
        try {
            delay(takesMs)
            failures.poll()?.let { throw it }
            return answer()
        } finally {
            busy--
        }
    }
}

private class FakeMark(override var signedOut: Boolean = false, override var adds: Boolean = false) : SignOutMark

@OptIn(ExperimentalCoroutinesApi::class)
class TokensTest {
    private val google = FakeGoogle()
    private val mark = FakeMark()

    private fun TestScope.tokens() = Tokens(google, mark) { currentTime }

    private fun assertToken(expected: String, result: TokenResult) =
        assertEquals(expected, (result as TokenResult.Ok).token)

    private fun assertFailed(reason: String, result: TokenResult) =
        assertEquals(reason, (result as TokenResult.Failed).reason)

    @Test fun givesTheTokenGoogleHas() = runTest {
        assertToken("t1", tokens().get(false))
        assertEquals(listOf("authorize"), google.calls)
    }

    @Test fun asksGoogleOneRequestAtATime() = runTest {
        val tokens = tokens()
        List(4) { async { tokens.get(it % 2 == 0) } }.awaitAll()
        assertEquals(1, google.mostAtOnce)
    }

    @Test fun forceClearsTheRefusedTokenBeforeAskingAgain() = runTest {
        val tokens = tokens()
        tokens.get(false)
        google.calls.clear()
        assertToken("t2", tokens.get(true))
        assertEquals(listOf("clear t1", "authorize"), google.calls)
    }

    /** After a restart Bard doesn't remember the refused token, but Play services still has it. */
    @Test fun forceAsTheFirstRequestStillClearsTheRefusedToken() = runTest {
        assertToken("t2", tokens().get(true))
        assertEquals(listOf("authorize", "clear t1", "authorize"), google.calls)
    }

    @Test fun twoCallersWithTheSameRefusedTokenCauseOneRefresh() = runTest {
        val tokens = tokens()
        tokens.get(false)
        List(2) { async { tokens.get(true) } }.awaitAll().forEach { assertToken("t2", it) }
        assertEquals(1, google.calls.count { it.startsWith("clear") })
    }

    @Test fun aSlowerRefusalOfTheSameTokenDoesNotThrowTheNewOneAway() = runTest {
        val tokens = tokens()
        tokens.get(false)
        tokens.get(true)
        advanceTimeBy(3_000)
        assertToken("t2", tokens.get(true))
        assertEquals(1, google.calls.count { it.startsWith("clear") })
    }

    @Test fun aLaterRefusalIsAboutTheNewToken() = runTest {
        val tokens = tokens()
        tokens.get(false)
        tokens.get(true)
        advanceTimeBy(11_000)
        assertToken("t3", tokens.get(true))
    }

    @Test fun aFailedRefreshIsNotTakenForANewToken() = runTest {
        val tokens = tokens()
        tokens.get(false)
        google.takesMs = 0
        google.failures += GoogleFailure("network")
        assertFailed("network", tokens.get(true))
        assertToken("t2", tokens.get(true))
    }

    @Test fun aMissingScopeNeedsTheScreen() = runTest {
        for (scope in SCOPES) {
            google.scopes = SCOPES - scope
            assertEquals(TokenResult.NeedsUi, tokens().get(false))
        }
    }

    @Test fun asksForExactlyTheTwoDriveScopes() {
        assertEquals(
            setOf(
                "https://www.googleapis.com/auth/drive.readonly",
                "https://www.googleapis.com/auth/drive.appdata",
            ),
            SCOPES,
        )
    }

    @Test fun consentNeedsTheScreen() = runTest {
        google.needsUi = true
        assertEquals(TokenResult.NeedsUi, tokens().get(false))
        assertEquals(TokenResult.NeedsUi, tokens().get(true))
        assertFalse(google.calls.any { it.startsWith("clear") })
    }

    @Test fun aFailureCarriesItsReasonAndTheNextRequestWorks() = runTest {
        val tokens = tokens()
        google.failures += GoogleFailure("api 10")
        google.failures += IllegalStateException("owner@example.com")
        assertFailed("api 10", tokens.get(false))
        assertFailed("IllegalStateException", tokens.get(false))
        assertToken("t1", tokens.get(false))
    }

    @Test fun anAnswerThatNeverComesDoesNotBlockTheNextRequest() = runTest {
        val tokens = tokens()
        google.takesMs = Long.MAX_VALUE
        assertFailed("timeout", tokens.get(false))
        google.takesMs = 100
        assertToken("t1", tokens.get(false))
    }

    @Test fun aCallerThatGivesUpDoesNotBlockTheNext() = runTest {
        val tokens = tokens()
        val first = launch { tokens.get(false); awaitCancellation() }
        advanceTimeBy(50)
        first.cancel()
        assertToken("t1", tokens.get(false))
    }

    @Test fun signedOutNeedsTheScreenWithoutAskingGoogle() = runTest {
        val tokens = tokens()
        tokens.get(false)
        tokens.signOut()
        assertTrue(mark.signedOut)
        assertEquals("clear t1", google.calls.last())
        google.calls.clear()
        assertEquals(TokenResult.NeedsUi, tokens.get(false))
        assertEquals(TokenResult.NeedsUi, tokens.get(true))
        assertTrue(google.calls.isEmpty())
        tokens.signedIn(adds = false)
        assertToken("t2", tokens.get(false))
    }

    @Test fun signingOutDuringARequestGivesNoToken() = runTest {
        val tokens = tokens()
        val request = async { tokens.get(false) }
        advanceTimeBy(50)
        tokens.signOut()
        assertEquals(TokenResult.NeedsUi, request.await())
        assertEquals("clear t1", google.calls.last())
    }

    @Test fun signOutHoldsEvenWhenGoogleFails() = runTest {
        val tokens = tokens()
        tokens.get(false)
        google.failures += GoogleFailure("network")
        tokens.signOut()
        assertEquals(TokenResult.NeedsUi, tokens.get(false))
    }

    @Test fun aRequestWithoutAnAnswerEndsAfter30Seconds() = runTest {
        val failure = runCatching { withLimit { awaitCancellation() } }.exceptionOrNull()
        assertEquals("timeout", (failure as GoogleFailure).reason)
        assertEquals(30_000, currentTime)
        assertEquals("answer", withLimit { "answer" })
    }

    @Test fun anUnexpectedFailureIsNamedWithoutItsText() {
        assertEquals("api 10", reasonOf(GoogleFailure("api 10")))
        assertEquals("SecurityException", reasonOf(SecurityException("owner@example.com")))
    }

    @Test fun addingBooksIsAskedForOnlyOnceItWasGiven() = runTest {
        val tokens = tokens()
        tokens.get(false)
        tokens.signedIn(adds = true)
        assertTrue(tokens.mayAdd)
        tokens.get(false)
        assertEquals(listOf("authorize", "authorize adding"), google.calls)
        tokens.signOut()
        assertFalse(tokens.mayAdd || mark.adds)
    }

    @Test fun addingBooksTakenBackSignsNobodyOut() = runTest {
        mark.adds = true
        google.givesAdding = false
        val tokens = tokens()
        assertToken("t1", tokens.get(false))
        assertFalse(tokens.mayAdd)
    }

    @Test fun aLostSignInStillKnowsThatBooksWereAdded() = runTest {
        mark.adds = true
        google.needsUi = true
        assertEquals(TokenResult.NeedsUi, tokens().get(false))
        assertTrue(mark.adds)
    }

    @Test fun printingAResultDoesNotShowTheToken() = runTest {
        assertFalse(tokens().get(false).toString().contains("t1"))
        assertFalse(google.authorize(false).toString().contains("t1"))
    }
}
