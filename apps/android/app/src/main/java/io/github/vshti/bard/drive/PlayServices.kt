package io.github.vshti.bard.drive

import android.content.Context
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope
import kotlinx.coroutines.tasks.await

/** Google's own sign-in on Android, for those who used it before Bard took keys of their own. Nobody signs in with it any more. */
class PlayServices(context: Context) : Google {
    private val client by lazy { Identity.getAuthorizationClient(context.applicationContext) }

    override suspend fun authorize(adds: Boolean): Grant = safely {
        val scopes = if (adds) SCOPES + ADD_SCOPE else SCOPES
        client.authorize(AuthorizationRequest.builder().setRequestedScopes(scopes.map(::Scope)).build()).await()
            .run { Grant(accessToken, grantedScopes.toSet(), hasResolution()) }
    }

    override suspend fun clear(token: String) {
        safely { client.clearToken(ClearTokenRequest.builder().setToken(token).build()).await() }
    }
}

/** The status code only: the text of an [ApiException] is not ours to show or log. */
private fun ApiException.toFailure() = GoogleFailure(
    if (statusCode == CommonStatusCodes.NETWORK_ERROR) "network" else "api $statusCode",
)

private inline fun <R> safely(call: () -> R): R = try {
    call()
} catch (e: ApiException) {
    throw e.toFailure()
}
