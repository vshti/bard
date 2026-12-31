package io.github.vshti.bard.drive

import android.content.Context
import android.os.SystemClock
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

/** Google's authorization client. It works without a screen, so only the app context is used. */
class PlayServices(context: Context) : Google {
    private val client = Identity.getAuthorizationClient(context.applicationContext)

    /** The full answer, which holds Google's screen when that is needed. */
    suspend fun request(adds: Boolean): AuthorizationResult = safely {
        val scopes = if (adds) SCOPES + ADD_SCOPE else SCOPES
        client.authorize(AuthorizationRequest.builder().setRequestedScopes(scopes.map(::Scope)).build()).await()
    }

    override suspend fun authorize(adds: Boolean): Grant = request(adds).toGrant()

    override suspend fun clear(token: String) {
        safely { client.clearToken(ClearTokenRequest.builder().setToken(token).build()).await() }
    }
}

fun AuthorizationResult.toGrant() = Grant(accessToken, grantedScopes.toSet(), hasResolution())

/** The status code only: the text of an [ApiException] is not ours to show or log. */
fun ApiException.toFailure() = GoogleFailure(
    if (statusCode == CommonStatusCodes.NETWORK_ERROR) "network" else "api $statusCode",
)

private inline fun <R> safely(call: () -> R): R = try {
    call()
} catch (e: ApiException) {
    throw e.toFailure()
}

private class SavedSignOutMark(context: Context) : SignOutMark {
    private val saved = context.getSharedPreferences("sign-in", Context.MODE_PRIVATE)

    override var signedOut: Boolean
        get() = saved.getBoolean("signedOut", true)
        set(value) = saved.edit().putBoolean("signedOut", value).apply()

    override var adds: Boolean
        get() = saved.getBoolean("adds", false)
        set(value) = saved.edit().putBoolean("adds", value).apply()

    /** The setter writes later. This writes what is not there yet, and returns when it is; false if it can't. */
    suspend fun isOnDisk(): Boolean =
        withContext(Dispatchers.IO) { saved.edit().putBoolean("signedOut", signedOut).commit() }
}

private var shared: Tokens? = null

/** One [Tokens] for the whole process, so that the screens and the player share its queue. */
@Synchronized
fun sharedTokens(context: Context): Tokens = shared ?: context.applicationContext.let { app ->
    Tokens(googleOf(app), SavedSignOutMark(app), SystemClock::elapsedRealtime).also { shared = it }
}

/** Whether the listener has signed out of Bard, or never signed in. Reads the disk the first time. */
fun isSignedOut(context: Context): Boolean = SavedSignOutMark(context.applicationContext).signedOut

/** Waits until what [isSignedOut] says is on disk; false when that failed. */
suspend fun signOutIsOnDisk(context: Context): Boolean = SavedSignOutMark(context.applicationContext).isOnDisk()
