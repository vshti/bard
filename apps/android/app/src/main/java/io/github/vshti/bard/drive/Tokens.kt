package io.github.vshti.bard.drive

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

val SCOPES = setOf(
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/drive.appdata",
)

/** New files in Drive, and nothing of the others. Asked for only when the listener wants to add books. */
const val ADD_SCOPE = "https://www.googleapis.com/auth/drive.file"

// Not data classes: those would print the token.
sealed interface TokenResult {
    class Ok(val token: String) : TokenResult

    /** Only Google's own screen can help: sign in (again). */
    data object NeedsUi : TokenResult

    /** Try again later. [reason] is safe to show. */
    class Failed(val reason: String) : TokenResult
}

/** Google's answer to a request for [SCOPES], perhaps with [ADD_SCOPE]. */
class Grant(val token: String?, val scopes: Set<String>, val needsUi: Boolean)

class GoogleFailure(val reason: String) : Exception(reason)

/** Safe to show and log. The text of an exception that is not ours may name the account. */
fun reasonOf(e: Exception): String = if (e is GoogleFailure) e.reason else e.javaClass.simpleName

/** One call to Google that hangs must not block everything after it. */
suspend fun <R : Any> withLimit(call: suspend () -> R): R =
    withTimeoutOrNull(TIMEOUT_MS) { call() } ?: throw GoogleFailure("timeout")

/** The calls to Google; a failed one throws, [GoogleFailure] when the reason is known. */
interface Google {
    /** [adds]: with [ADD_SCOPE]. */
    suspend fun authorize(adds: Boolean): Grant

    /** Makes Google forget [token], so that the next [authorize] brings a new one. */
    suspend fun clear(token: String)

    /** The listener signs out: drops what this device has of the sign-in. */
    suspend fun forget() {}
}

/** Remembers across restarts that the listener signed out. True as well before the first sign-in. */
interface SignOutMark {
    var signedOut: Boolean

    /** The listener has given [ADD_SCOPE] too. */
    var adds: Boolean
}

private const val TIMEOUT_MS = 30_000L

/** A refusal this soon after a refresh is about the old token, not the new one. */
private const val FRESH_MS = 10_000L

/** The only source of access tokens, one request at a time. Tokens stay in memory. */
class Tokens(
    private val google: Google,
    private val mark: SignOutMark,
    private val nowMs: () -> Long,
) {
    private val oneAtATime = Mutex()
    private var current: String? = null
    private var refreshedAtMs: Long? = null

    /** [force] when Drive refused the last token. */
    suspend fun get(force: Boolean): TokenResult = oneAtATime.withLock {
        val result = when {
            mark.signedOut -> TokenResult.NeedsUi
            force -> freshToken()?.let(TokenResult::Ok) ?: attempt { refresh() }
            else -> attempt { ask() }
        }
        // Signing out does not wait for a request on its way; that request then has nothing to give.
        if (mark.signedOut) TokenResult.NeedsUi else result
    }

    val mayAdd: Boolean get() = mark.adds && !mark.signedOut

    /** Call when the listener has given access on Google's page; [adds] when [ADD_SCOPE] is part of it. */
    fun signedIn(adds: Boolean) {
        mark.adds = adds
        mark.signedOut = false
    }

    /**
     * Keeps Google's own record of the access: taking it back would sign out
     * the listener's other devices, which use the same Google project.
     */
    suspend fun signOut() {
        mark.signedOut = true
        mark.adds = false
        oneAtATime.withLock {
            current?.let { attempt { google.clear(it); TokenResult.NeedsUi } }
            attempt { google.forget(); TokenResult.NeedsUi }
            current = null
            refreshedAtMs = null
        }
    }

    private fun freshToken(): String? =
        current.takeIf { refreshedAtMs?.let { nowMs() - it < FRESH_MS } == true }

    private suspend fun refresh(): TokenResult {
        // After a restart the refused token is still in Google's memory, but not in Bard's.
        val refused = current ?: when (val cached = ask()) {
            is TokenResult.Ok -> cached.token
            else -> return cached
        }
        google.clear(refused)
        current = null
        return ask().also { if (it is TokenResult.Ok) refreshedAtMs = nowMs() }
    }

    private suspend fun ask(): TokenResult {
        var grant = google.authorize(mark.adds)
        if (mark.adds && (grant.needsUi || ADD_SCOPE !in grant.scopes)) {
            // Taken back: the books are there all the same, and adding one asks for it again.
            grant = google.authorize(false)
            if (!grant.needsUi && grant.scopes.containsAll(SCOPES)) mark.adds = false
        }
        return when {
            grant.needsUi || !grant.scopes.containsAll(SCOPES) -> TokenResult.NeedsUi
            grant.token == null -> TokenResult.Failed("no token")
            else -> TokenResult.Ok(grant.token).also { current = it.token }
        }
    }

    private suspend fun attempt(work: suspend () -> TokenResult): TokenResult = try {
        withLimit(work)
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        TokenResult.Failed(reasonOf(e))
    }
}
