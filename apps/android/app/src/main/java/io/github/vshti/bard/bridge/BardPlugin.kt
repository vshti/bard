package io.github.vshti.bard.bridge

import android.content.Intent
import android.content.res.Resources
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import io.github.vshti.bard.books.DownloadListener
import io.github.vshti.bard.books.Downloads
import io.github.vshti.bard.books.sharedDownloads
import io.github.vshti.bard.books.sharedShelf
import io.github.vshti.bard.drive.SCOPES
import io.github.vshti.bard.drive.TokenResult
import io.github.vshti.bard.drive.Tokens
import io.github.vshti.bard.drive.askForAccess
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.drive.reasonOf
import io.github.vshti.bard.drive.sharedTokens
import io.github.vshti.bard.drive.signOutIsOnDisk
import io.github.vshti.bard.drive.toFailure
import io.github.vshti.bard.drive.toGrant
import io.github.vshti.bard.keep.PhoneClock
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.play.ExoClips
import io.github.vshti.bard.play.putCover
import io.github.vshti.bard.play.sharedHeardLog
import io.github.vshti.bard.play.sharedPlayback
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException

private var shared: Stage? = null
private var sharedPdf: PdfCalls? = null
private var sharedSaves: SaveCalls? = null

/**
 * What the screens may ask of the native part; the types are in `bridge.ts`, and what it does in [Calls] and
 * [Stage].
 *
 * Capacitor brings the calls of a page in their order on a thread of its own, and each is handed on to the
 * main thread in that order. Every event and every answer goes out from the main thread, and the page gets
 * them in the order in which they were sent. Only [mayWrite] is answered at once: it tells what is, and
 * waits for nothing.
 */
@CapacitorPlugin(name = "Bard")
class BardPlugin : Plugin() {
    private val scope = MainScope()
    private lateinit var tokens: Tokens
    private lateinit var googleScreen: ActivityResultLauncher<IntentSenderRequest>
    private lateinit var webPanel: ActivityResultLauncher<Intent>
    private lateinit var screen: Stage.Screen
    private lateinit var calls: Calls
    private lateinit var downloads: Downloads
    private lateinit var downloadCalls: DownloadCalls

    /** Hears of the downloads in their order, on whatever thread, and hands it on in that order. */
    private val hearDownload: DownloadListener = { id, state ->
        val event = downloadCalls.told(id, state)
        scope.launch { screen.download(event) }
    }
    private lateinit var notifications: AskOnce
    private lateinit var pdf: PdfCalls
    private lateinit var saves: SaveCalls
    private lateinit var placeForFile: ActivityResultLauncher<Intent>

    /** The file that waits for the listener to say where it goes. */
    private var saving: PluginCall? = null
    private lateinit var gemini: LockedText
    private lateinit var clips: ExoClips
    private lateinit var clipCalls: ClipCalls

    /** The sign-in that waits for Google's screen. */
    private var signingIn: PluginCall? = null

    override fun load() {
        val app = context.applicationContext
        tokens = sharedTokens(app)
        googleScreen = bridge.registerForActivityResult(StartIntentSenderForResult(), ::onGoogleScreenClosed)
        webPanel = bridge.registerForActivityResult(StartActivityForResult()) {}
        saves = sharedSaves ?: SaveCalls(File(app.cacheDir, "save/file")).also { sharedSaves = it }
        placeForFile = bridge.registerForActivityResult(StartActivityForResult(), ::onPlaceForFile)
        val playback = sharedPlayback(app)
        screen = (shared ?: Stage(playback, PhoneClock, MainScope()).also { shared = it }).Screen()
        calls = Calls(
            screen, playback, { isSignedOut(app) }, { id, image, tint -> putCover(app, id, image, tint) }, tokens::signOut,
            { signOutIsOnDisk(app) }, { downloads.forgetQueue() }, sharedHeardLog(app),
        )
        downloads = sharedDownloads(app)
        downloadCalls = DownloadCalls(downloads, sharedShelf(app), app.noBackupFilesDir::getUsableSpace) { isSignedOut(app) }
        downloads.add(hearDownload)
        notifications = notificationsOnce(activity)
        pdf = sharedPdf ?: PdfCalls(File(app.cacheDir, "pdf/open.pdf"), ::AndroidPages).also { sharedPdf = it }
        scope.launch(Dispatchers.IO) { pdf.clear() }
        gemini = LockedText(File(app.noBackupFilesDir, "gemini-key"), KeystoreLock("bard-gemini"))
        clips = ExoClips(app)
        clipCalls = ClipCalls({ screen.isFront }, { isSignedOut(app) }, clips)
        pageKeys.turn = { by, hold -> screen.pageKey(by, hold) }
        activity.onBackPressedDispatcher.addCallback(activity) { screen.back(::toBackground) }
        val listener = object : WebViewListener() {
            override fun onPageStarted(webView: WebView) {
                pageKeys.on = false // until the new page asks
                clips.stop()
                light(-1f)
                screen.pageStarted()
            }

            /** Without this Android would end the process, and the sound with it. */
            override fun onRenderProcessGone(webView: WebView, detail: RenderProcessGoneDetail): Boolean {
                screen.end()
                activity.recreate()
                return true
            }
        }
        // Not now: once its plugins are loaded, Capacitor puts its own list of listeners in place of this one.
        bridge.executeOnMainThread { bridge.addWebViewListener(listener) }
        if (isSignedOut(app)) {
            scope.launch {
                try {
                    calls.forget()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // The next start tries it again.
                }
            }
        }
    }

    /** Also the one that started Bard. The book is not in it: that is nobody else's to know. */
    override fun handleOnNewIntent(intent: Intent) {
        if (intent.action == OPEN_DOWNLOADS) scope.launch { screen.openDownloads() }
        if (intent.action != OPEN_PLAYER) return
        scope.launch {
            val keep = sharedKeep(context)
            keep.read().await()
            bookToOpen(keep.state, isSignedOut(context))?.let(screen::openPlayer)
        }
    }

    override fun handleOnStart() {
        screen.start()
        scope.launch(Dispatchers.IO) { downloads.resume() }
    }

    override fun handleOnStop() = screen.stop(SystemClock.elapsedRealtime())

    override fun handleOnDestroy() {
        downloads.remove(hearDownload)
        pageKeys.on = false
        pageKeys.turn = null
        screen.end()
        scope.cancel()
        clips.release()
        CoroutineScope(Dispatchers.IO).launch { pdf.clear() }
    }

    private fun answer(call: PluginCall, work: suspend (data: JSONObject) -> JSONObject?) {
        scope.launch {
            try {
                val result = work(call.data)
                if (result == null) call.resolve() else call.resolve(JSObject.fromJSONObject(result))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                codeOf(e).let { call.reject(it, it) }
            }
        }
    }

    /** With nothing to say but that it is done. */
    private fun carryOut(call: PluginCall, work: suspend (data: JSONObject) -> Unit) = answer(call) { work(it); null }

    // ---- events

    @PluginMethod(returnType = PluginMethod.RETURN_CALLBACK)
    fun listen(call: PluginCall) {
        call.setKeepAlive(true)
        scope.launch { screen.listen { call.resolve(JSObject.fromJSONObject(it)) } }
    }

    // ---- Back

    /** As Home does: the page and the sound go on. */
    private fun toBackground() {
        activity.moveTaskToBack(true)
    }

    @PluginMethod fun actOnBack(call: PluginCall) = answer(call) { calls.actOnBack(it) }
    @PluginMethod fun leaveScreen(call: PluginCall) = carryOut(call) { toBackground() }

    // ---- the device

    @PluginMethod fun geminiKey(call: PluginCall) = answerOnDisk(call) { JSONObject().put("key", gemini.read() ?: JSONObject.NULL) }
    @PluginMethod fun setGeminiKey(call: PluginCall) = carryOutOnDisk(call) { gemini.write(if (it.isNull("key")) null else it.getString("key")) }
    @PluginMethod fun device(call: PluginCall) = answer(call) { JSONObject().put("maker", Build.MANUFACTURER) }
    @PluginMethod fun openPanel(call: PluginCall) = carryOut(call) {
        webPanel.launch(panelFor(activity, it.getString("url"), it.getBoolean("dark")))
    }
    @PluginMethod fun screenLight(call: PluginCall) = answer(call) {
        val own = activity.window.attributes.screenBrightness
        val system = Settings.System.getInt(activity.contentResolver, Settings.System.SCREEN_BRIGHTNESS, -1)
        // Some makers count further than 255.
        val name = Resources.getSystem().getIdentifier("config_screenBrightnessSettingMaximum", "integer", "android")
        val most = if (name != 0) Resources.getSystem().getInteger(name) else 255
        val usual = if (system in 0..most) system.toDouble() / most else 0.2
        JSONObject().put("light", if (own >= 0) own.toDouble() else usual)
    }
    /** Of Bard's window alone: Android's own setting stays, and shows again wherever Bard isn't. */
    @PluginMethod fun setScreenLight(call: PluginCall) = carryOut(call) { light(it.getDouble("light").toFloat()) }
    private fun light(light: Float) {
        activity.window.attributes = activity.window.attributes.apply {
            screenBrightness = if (light < 0) BRIGHTNESS_OVERRIDE_NONE else light.coerceIn(0.01f, 1f)
        }
    }
    @PluginMethod fun setPageKeys(call: PluginCall) = carryOut(call) { pageKeys.on = it.getBoolean("on") }

    // ---- the player

    @PluginMethod fun load(call: PluginCall) = carryOut(call, calls::load)
    @PluginMethod fun play(call: PluginCall) = carryOut(call) { calls.play(); notifications.onUse() }
    @PluginMethod fun pause(call: PluginCall) = carryOut(call) { calls.pause() }
    @PluginMethod fun seek(call: PluginCall) = carryOut(call, calls::seek)
    @PluginMethod fun setRate(call: PluginCall) = carryOut(call, calls::setRate)
    @PluginMethod fun setVolume(call: PluginCall) = carryOut(call, calls::setVolume)
    @PluginMethod fun setEffects(call: PluginCall) = carryOut(call, calls::setEffects)
    @PluginMethod fun setSleep(call: PluginCall) = carryOut(call, calls::setSleep)
    @PluginMethod fun takeNap(call: PluginCall) = answer(call) { calls.takeNap() }
    @PluginMethod fun heard(call: PluginCall) = answer(call) { calls.heard() }
    @PluginMethod fun dropHeard(call: PluginCall) = carryOut(call, calls::dropHeard)

    @PluginMethod fun playClip(call: PluginCall) = carryOut(call, clipCalls::play)
    @PluginMethod fun stopClip(call: PluginCall) = carryOut(call) { clipCalls.stop() }

    // ---- the place

    @PluginMethod fun mayWrite(call: PluginCall) = call.resolve(JSObject().put("ours", calls.mayWrite()))
    @PluginMethod fun putHandoff(call: PluginCall) = carryOut(call, calls::putHandoff)
    @PluginMethod fun putNarration(call: PluginCall) = carryOut(call, calls::putNarration)
    @PluginMethod fun putProgress(call: PluginCall) = carryOut(call, calls::putProgress)
    @PluginMethod fun setPhone(call: PluginCall) = carryOut(call, calls::setPhone)
    @PluginMethod fun letGo(call: PluginCall) = carryOut(call) { calls.letGo() }
    @PluginMethod fun leave(call: PluginCall) = carryOut(call) { calls.leave() }
    @PluginMethod fun takeBack(call: PluginCall) = answer(call) { calls.takeBack() }
    @PluginMethod fun returned(call: PluginCall) = answer(call, calls::returned)
    @PluginMethod fun putCover(call: PluginCall) = carryOut(call, calls::putCover)

    // ---- a PDF

    private fun answerOnDisk(call: PluginCall, work: suspend (data: JSONObject) -> JSONObject?) =
        answer(call) { withContext(Dispatchers.IO) { work(it) } }

    @PluginMethod fun putPdf(call: PluginCall) = carryOutOnDisk(call, pdf::put)
    @PluginMethod fun openPdf(call: PluginCall) = answerOnDisk(call, pdf::open)
    @PluginMethod fun pdfPage(call: PluginCall) = answerOnDisk(call, pdf::page)
    @PluginMethod fun closePdf(call: PluginCall) = carryOutOnDisk(call, pdf::close)

    // ---- a file to keep

    @PluginMethod fun putFile(call: PluginCall) = carryOutOnDisk(call, saves::put)

    @PluginMethod
    fun saveFile(call: PluginCall) {
        scope.launch {
            try {
                val wanted = Intent(Intent.ACTION_CREATE_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(call.data.getString("type"))
                    .putExtra(Intent.EXTRA_TITLE, call.data.getString("name"))
                placeForFile.launch(wanted)
                saving?.resolve(JSObject().put("saved", false))
                saving = call
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                codeOf(e).let { call.reject(it, it) }
            }
        }
    }

    /** Without a call when Android made the activity anew behind its screen: the file is written all the same. */
    private fun onPlaceForFile(closed: ActivityResult) {
        val call = saving
        saving = null
        val place = closed.data?.data
        val open = place?.let { { context.contentResolver.openOutputStream(it, "wt") ?: throw IOException("no way to write there") } }
        // Not in the plugin's own scope: it goes on when the activity ends.
        CoroutineScope(Dispatchers.Main).launch {
            try {
                val saved = withContext(Dispatchers.IO) { saves.moveTo(open) }
                call?.resolve(JSObject().put("saved", saved))
            } catch (e: Exception) {
                codeOf(e).let { call?.reject(it, it) }
            }
        }
    }

    // ---- downloads

    /** They use the disk. */
    private fun carryOutOnDisk(call: PluginCall, work: suspend (data: JSONObject) -> Unit) =
        carryOut(call) { withContext(Dispatchers.IO) { work(it) } }

    @PluginMethod fun download(call: PluginCall) = carryOut(call) {
        withContext(Dispatchers.IO) { downloadCalls.download(it) }
        notifications.onUse()
    }
    @PluginMethod fun cancelDownload(call: PluginCall) = carryOutOnDisk(call, downloadCalls::cancel)
    @PluginMethod fun removeDownload(call: PluginCall) = carryOutOnDisk(call, downloadCalls::remove)
    @PluginMethod fun setDownloads(call: PluginCall) = carryOutOnDisk(call, downloadCalls::setWifiOnly)

    /** Answered from inside, so that no event which is newer goes out before it. */
    @PluginMethod
    fun downloads(call: PluginCall) {
        scope.launch(Dispatchers.IO) {
            downloads.inOrder {
                val all = JSObject.fromJSONObject(downloadCalls.all())
                scope.launch { call.resolve(all) }
            }
        }
    }

    // ---- the account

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

    @PluginMethod fun isSignedIn(call: PluginCall) = answer(call) { JSONObject().put("signedIn", !isSignedOut(context)) }

    @PluginMethod
    fun signIn(call: PluginCall) {
        scope.launch {
            try {
                val result = askForAccess(context) ?: return@launch call.finish(granted = true)
                val asks = result.pendingIntent
                if (result.hasResolution() && asks != null) {
                    googleScreen.launch(IntentSenderRequest.Builder(asks.intentSender).build())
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

    @PluginMethod fun signOut(call: PluginCall) = carryOut(call) { clips.stop(); calls.signOut() }

    /**
     * Without a call when Android made the activity anew behind Google's screen, and the page with it. The access
     * counts all the same: the new page asks [isSignedIn].
     */
    private fun onGoogleScreenClosed(closed: ActivityResult) {
        val call = signingIn
        signingIn = null
        val data = closed.data ?: return call.finish(granted = false)
        try {
            call.finish(Identity.getAuthorizationClient(context).getAuthorizationResultFromIntent(data))
        } catch (e: ApiException) {
            if (e.statusCode == CommonStatusCodes.CANCELED) call.finish(granted = false)
            else call?.reject(e.toFailure().reason, "network")
        } catch (e: Exception) {
            call?.reject(reasonOf(e), "network")
        }
    }

    private fun PluginCall?.finish(result: AuthorizationResult) =
        finish(granted = result.toGrant().scopes.containsAll(SCOPES))

    private fun PluginCall?.finish(granted: Boolean) {
        if (granted) {
            tokens.signedIn()
            sharedPlayback(context.applicationContext).signedIn()
            scope.launch(Dispatchers.IO) { downloads.signedIn() }
        }
        this?.resolve(JSObject().put("granted", granted))
    }
}
