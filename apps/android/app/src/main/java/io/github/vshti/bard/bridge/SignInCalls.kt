package io.github.vshti.bard.bridge

import android.content.ActivityNotFoundException
import io.github.vshti.bard.drive.ADD_SCOPE
import io.github.vshti.bard.drive.BrowserSignIn
import io.github.vshti.bard.drive.GoogleFailure
import io.github.vshti.bard.drive.Http
import io.github.vshti.bard.drive.Key
import io.github.vshti.bard.drive.OwnKey
import io.github.vshti.bard.drive.SignInFailed
import io.github.vshti.bard.drive.reachesSameFolder
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What signing in does to the rest of Bard. Called on the main thread. */
interface SignInEffects {
    /** A token of Bard's old sign-in, while that is the one there is. */
    suspend fun oldToken(): String?

    /** The listener is off to the browser, or ([on] false) that is over. */
    fun wait(on: Boolean)
    fun signedIn(adds: Boolean)

    /** Bard comes back over the browser. */
    fun comeBack()
}

/**
 * Signing in with the listener's own key, one at a time. It is the process's, as Android can make the screen anew while
 * the browser lies over it. Called on the main thread.
 */
class SignInCalls(
    private val own: OwnKey, private val http: Http, private val scope: CoroutineScope, private val effects: SignInEffects,
    private val begin: (Key, Boolean) -> BrowserSignIn,
) {
    private class Now(val job: Job, val url: String, val open: (String) -> Unit)

    private var now: Now? = null

    suspend fun setKey(key: Key) {
        giveUp()
        withContext(Dispatchers.IO) { own.set(key) }
    }

    /** Null: the listener is signed in. Else why not, for `signInErrors.ts`. [open] shows a page in the browser. */
    suspend fun signIn(adds: Boolean, open: (String) -> Unit): String? {
        giveUp() // a second tap takes over
        val key = withContext(Dispatchers.IO) { own.now() }?.key ?: return "no_key"
        val way = try {
            withContext(Dispatchers.IO) { begin(key, adds) }
        } catch (_: IOException) {
            return "no_address"
        }
        giveUp() // two taps can both have got here
        val end = CompletableDeferred<String?>()
        effects.wait(true)
        val job = scope.launch {
            val why = try {
                way.finish { answer ->
                    if (!reachesSameFolder(http, effects.oldToken(), answer.token)) throw SignInFailed("other_project")
                    withContext(Dispatchers.IO) { own.signedIn(key, answer.refresh!!, answer.scopes!!) }
                    effects.signedIn(ADD_SCOPE in answer.scopes!!)
                }
                null
            } catch (e: CancellationException) {
                end.complete("given_up")
                throw e
            } catch (e: SignInFailed) {
                e.why
            } catch (_: GoogleFailure) {
                "Network request failed"
            } catch (_: IOException) {
                "disk"
            }
            now = null
            effects.wait(false)
            if (why != "timed_out") effects.comeBack()
            end.complete(why)
        }
        now = Now(job, way.url, open)
        try {
            open(way.url)
        } catch (_: ActivityNotFoundException) {
            giveUp()
            return "no_browser"
        }
        return end.await()
    }

    fun openAgain() {
        now?.run { open(url) }
    }

    fun giveUp() {
        now?.job?.cancel()
        if (now != null) effects.wait(false)
        now = null
    }
}
