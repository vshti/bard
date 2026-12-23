package io.github.vshti.bard.bridge

import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import io.github.vshti.bard.drive.PlayServices
import io.github.vshti.bard.drive.SCOPES
import io.github.vshti.bard.drive.TokenResult
import io.github.vshti.bard.drive.Tokens
import io.github.vshti.bard.drive.reasonOf
import io.github.vshti.bard.drive.sharedTokens
import io.github.vshti.bard.drive.toFailure
import io.github.vshti.bard.drive.toGrant
import io.github.vshti.bard.drive.withLimit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** What the screens may ask of the native part; the types are in `bridge.ts`. */
@CapacitorPlugin(name = "Bard")
class BardPlugin : Plugin() {
    private val scope = MainScope()
    private lateinit var tokens: Tokens
    private lateinit var googleScreen: ActivityResultLauncher<IntentSenderRequest>

    /** The sign-in that waits for Google's screen. */
    private var signingIn: PluginCall? = null

    override fun load() {
        tokens = sharedTokens(context)
        googleScreen = bridge.registerForActivityResult(StartIntentSenderForResult(), ::onGoogleScreenClosed)
    }

    override fun handleOnDestroy() = scope.cancel()

    @PluginMethod
    fun getToken(call: PluginCall) {
        scope.launch {
            when (val result = tokens.get(call.getBoolean("force", false) == true)) {
                is TokenResult.Ok -> call.resolve(JSObject().put("token", result.token))
                TokenResult.NeedsUi -> call.reject("needs-ui", "needs-ui")
                is TokenResult.Failed -> call.reject(result.reason, "network")
            }
        }
    }

    @PluginMethod
    fun signIn(call: PluginCall) {
        scope.launch {
            try {
                val result = withLimit { PlayServices(context).request() }
                val screen = result.pendingIntent
                if (result.hasResolution() && screen != null) {
                    googleScreen.launch(IntentSenderRequest.Builder(screen.intentSender).build())
                    // A second tap takes over; the first one ends without access.
                    signingIn?.finish(granted = false)
                    signingIn = call
                } else {
                    call.finish(result)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                call.reject(reasonOf(e), "network")
            }
        }
    }

    @PluginMethod
    fun signOut(call: PluginCall) {
        scope.launch {
            tokens.signOut()
            call.resolve()
        }
    }

    private fun onGoogleScreenClosed(closed: ActivityResult) {
        val call = signingIn ?: return
        signingIn = null
        val data = closed.data ?: return call.finish(granted = false)
        try {
            call.finish(Identity.getAuthorizationClient(context).getAuthorizationResultFromIntent(data))
        } catch (e: ApiException) {
            if (e.statusCode == CommonStatusCodes.CANCELED) call.finish(granted = false)
            else call.reject(e.toFailure().reason, "network")
        } catch (e: Exception) {
            call.reject(reasonOf(e), "network")
        }
    }

    private fun PluginCall.finish(result: AuthorizationResult) =
        finish(granted = result.toGrant().scopes.containsAll(SCOPES))

    private fun PluginCall.finish(granted: Boolean) {
        if (granted) tokens.signedIn()
        resolve(JSObject().put("granted", granted))
    }
}
