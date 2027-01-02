package io.github.vshti.bard.bridge

import android.Manifest.permission.BLUETOOTH_CONNECT
import android.Manifest.permission.RECORD_AUDIO
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Resources
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.vshti.bard.along.Caller
import io.github.vshti.bard.along.Teller
import io.github.vshti.bard.along.alongOf
import io.github.vshti.bard.along.mayUsePaired
import io.github.vshti.bard.along.reach
import io.github.vshti.bard.along.setTells
import io.github.vshti.bard.along.sharedTeller
import io.github.vshti.bard.books.DownloadListener
import io.github.vshti.bard.books.Downloads
import io.github.vshti.bard.books.sharedDownloads
import io.github.vshti.bard.books.sharedShelf
import io.github.vshti.bard.drive.BrowserSignIn
import io.github.vshti.bard.drive.DriveHttp
import io.github.vshti.bard.drive.Key
import io.github.vshti.bard.drive.TokenResult
import io.github.vshti.bard.drive.Tokens
import io.github.vshti.bard.drive.WebDesk
import io.github.vshti.bard.drive.isOldSignIn
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.drive.ownsSignIn
import io.github.vshti.bard.drive.sharedOwnKey
import io.github.vshti.bard.drive.sharedTokens
import io.github.vshti.bard.drive.signOutIsOnDisk
import io.github.vshti.bard.drive.startSignInWait
import io.github.vshti.bard.drive.stopSignInWait
import io.github.vshti.bard.keep.PhoneClock
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.listen.NotHeard
import io.github.vshti.bard.listen.Trouble
import io.github.vshti.bard.listen.sharedScribe
import io.github.vshti.bard.play.ExoClips
import io.github.vshti.bard.play.putCover
import io.github.vshti.bard.play.sharedHeardLog
import io.github.vshti.bard.play.sharedMarkLog
import io.github.vshti.bard.play.sharedPlayback
import io.github.vshti.bard.quick.OPEN_BOOK
import io.github.vshti.bard.quick.askForTile
import io.github.vshti.bard.quick.bookOf
import io.github.vshti.bard.quick.forgetLastBooks
import io.github.vshti.bard.quick.lastBooksOf
import io.github.vshti.bard.quick.putLastBooks
import io.github.vshti.bard.update.UpdateFailed
import io.github.vshti.bard.update.UpdateTrouble
import io.github.vshti.bard.update.Updates
import io.github.vshti.bard.update.hideUpdated
import io.github.vshti.bard.update.install
import io.github.vshti.bard.update.installSwitch
import io.github.vshti.bard.update.mayInstall
import io.github.vshti.bard.update.sharedUpdates
import io.github.vshti.bard.update.versionName
import io.github.vshti.bard.voice.learnPress
import io.github.vshti.bard.voice.prepareSpeech
import io.github.vshti.bard.voice.setVoice
import io.github.vshti.bard.voice.stayForVoice
import io.github.vshti.bard.voice.voiceOf
import io.github.vshti.bard.watch.allowWatch
import io.github.vshti.bard.watch.forgetWatches
import io.github.vshti.bard.watch.setWatch
import io.github.vshti.bard.watch.stayForWatch
import io.github.vshti.bard.watch.watchOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import kotlin.concurrent.thread

private const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

private var shared: Stage? = null
private var sharedPdf: PdfCalls? = null
private var sharedSaves: SaveCalls? = null
private val sharedWithBard = SharedCalls()
private var sharedSignIns: SignInCalls? = null

private fun sharedSignInCalls(app: Context): SignInCalls = sharedSignIns ?: MainScope().let { scope ->
    val effects = object : SignInEffects {
        override suspend fun oldToken(): String? =
            if (withContext(Dispatchers.IO) { isOldSignIn(app) }) (sharedTokens(app).get(false) as? TokenResult.Ok)?.token else null

        override fun wait(on: Boolean) = if (on) startSignInWait(app) else stopSignInWait(app)

        override fun signedIn(adds: Boolean) {
            ownsSignIn(app)
            sharedTokens(app).signedIn(adds)
            sharedPlayback(app).signedIn()
            scope.launch(Dispatchers.IO) { sharedDownloads(app).signedIn() }
        }

        /** Bard's screen lies under the browser's in the same task, and what is over it goes. */
        override fun comeBack() = app.startActivity(
            Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
        )
    }
    SignInCalls(sharedOwnKey(app), DriveHttp(), scope, effects) { key, adds -> BrowserSignIn(key, adds, WebDesk()) }.also { sharedSignIns = it }
}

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

    private lateinit var updates: Updates
    private lateinit var installScreen: ActivityResultLauncher<Intent>
    private var asked: CompletableDeferred<Unit>? = null
    private var newVersion: File? = null

    private lateinit var signIns: SignInCalls

    private lateinit var caller: Caller
    private lateinit var mayPair: ActivityResultLauncher<String>
    private var allowing: PluginCall? = null
    private lateinit var mayLink: ActivityResultLauncher<String>
    private var linking: PluginCall? = null
    private lateinit var mayHear: ActivityResultLauncher<String>
    private var hearing: PluginCall? = null
    private lateinit var teller: Teller
    private val hearVoice: (String) -> Unit = { screen.voice(JSONObject(it)) }

    override fun load() {
        val app = context.applicationContext
        caller = Caller(scope) { screen.phone(it) }
        mayPair = bridge.registerForActivityResult(RequestPermission()) { allowed ->
            allowing?.resolve(JSObject().put("allowed", allowed))
            allowing = null
        }
        mayLink = bridge.registerForActivityResult(RequestPermission()) { allowed ->
            linking?.resolve(JSObject().put("allowed", allowed))
            linking = null
        }
        mayHear = bridge.registerForActivityResult(RequestPermission()) { allowed ->
            hearing?.resolve(JSObject().put("allowed", allowed))
            hearing = null
        }
        teller = sharedTeller(app)
        tokens = sharedTokens(app)
        signIns = sharedSignInCalls(app)
        webPanel = bridge.registerForActivityResult(StartActivityForResult()) {}
        updates = sharedUpdates(app)
        installScreen = bridge.registerForActivityResult(StartActivityForResult()) { asked?.complete(Unit) }
        hideUpdated(app)
        dropLockLines(app)
        saves = sharedSaves ?: SaveCalls(File(app.cacheDir, "save/file")).also { sharedSaves = it }
        placeForFile = bridge.registerForActivityResult(StartActivityForResult(), ::onPlaceForFile)
        val playback = sharedPlayback(app)
        screen = (shared ?: Stage(playback, PhoneClock, MainScope()).also { shared = it }).Screen()
        calls = Calls(
            screen, playback, { isSignedOut(app) }, { id, image, tint -> putCover(app, id, image, tint) }, tokens::signOut,
            { signOutIsOnDisk(app) }, { downloads.forgetQueue(); forgetLastBooks(app) }, sharedHeardLog(app), sharedMarkLog(app),
        )
        sharedMarkLog(app).onNew = { screen.marks() }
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
                scribe.rest()
                caller.stop()
                teller.remove(hearVoice)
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
        val files = sharedIn(intent, context)
        if (files.isNotEmpty()) scope.launch {
            sharedWithBard.take(files)
            screen.shared()
        }
        if (intent.action == OPEN_DOWNLOADS) scope.launch { screen.openDownloads() }
        if (intent.action == OPEN_BOOK && !isSignedOut(context)) scope.launch { bookOf(context, intent)?.let(screen::openBook) }
        setupCodeOf(intent.action, intent.data?.scheme, intent.data?.host, intent.data?.lastPathSegment)?.let { scope.launch { screen.openSetup(it) } }
        if (intent.action != OPEN_PLAYER) return
        scope.launch {
            val keep = sharedKeep(context)
            keep.read().await()
            bookToOpen(keep.state, isSignedOut(context))?.let(screen::openPlayer)
        }
    }

    override fun handleOnStart() {
        screen.start()
        stayForWatch(context.applicationContext)
        stayForVoice(context.applicationContext)
        scope.launch(Dispatchers.IO) { downloads.resume() }
    }

    override fun handleOnStop() {
        caller.stop() // the page calls again when it is back
        screen.stop(SystemClock.elapsedRealtime())
    }

    override fun handleOnDestroy() {
        downloads.remove(hearDownload)
        teller.remove(hearVoice)
        pageKeys.on = false
        pageKeys.turn = null
        screen.end()
        scope.cancel()
        clips.release()
        scribe.rest()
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

    // ---- reading along with the phone

    @PluginMethod fun along(call: PluginCall) = answer(call) { alongOf(context) }
    @PluginMethod fun setTells(call: PluginCall) = carryOut(call) { setTells(context, it.getBoolean("on")) }
    @PluginMethod fun callPhone(call: PluginCall) = carryOut(call) {
        val address = it.getString("address")
        if (screen.isFront) caller.start { reach(context, address) }
    }
    @PluginMethod fun leavePhone(call: PluginCall) = carryOut(call) { caller.stop() }
    @PluginMethod fun askPhone(call: PluginCall) = answer(call) { JSONObject().put("asked", caller.ask(it)) }

    /** Android asks once or twice, and says no by itself after that. */
    @PluginMethod
    fun allowPaired(call: PluginCall) {
        if (mayUsePaired(context) || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return call.resolve(JSObject().put("allowed", true))
        allowing?.resolve(JSObject().put("allowed", false))
        allowing = call
        mayPair.launch(BLUETOOTH_CONNECT)
    }

    // ---- linked devices, which the page talks to

    /** The player's own word, as it plays on when the page sleeps or has not the place. */
    @PluginMethod fun hearVoice(call: PluginCall) = carryOut(call) {
        teller.remove(hearVoice)
        if (it.getBoolean("on")) teller.add(hearVoice)
    }
    @PluginMethod fun askVoice(call: PluginCall) = carryOut(call) { teller.asked(it.toString()) }

    /** Since Android 17 an app must ask before it talks to others in the same network. */
    @PluginMethod fun nearby(call: PluginCall) = call.resolve(JSObject().put("allowed", mayUseNetwork()))
    @PluginMethod fun allowNearby(call: PluginCall) {
        if (mayUseNetwork()) return call.resolve(JSObject().put("allowed", true))
        linking?.resolve(JSObject().put("allowed", false))
        linking = call
        mayLink.launch(LOCAL_NETWORK)
    }
    private fun mayUseNetwork() = Build.VERSION.SDK_INT < 37 || context.checkSelfPermission(LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

    /** `what`: `bluetooth`, or `app` for what Bard may do. */
    @PluginMethod fun openAndroid(call: PluginCall) = carryOut(call) {
        activity.startActivity(
            if (it.getString("what") == "bluetooth") Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
            else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)),
        )
    }

    // ---- the text of audiobooks

    private val scribe by lazy { sharedScribe(context.applicationContext) }
    @PluginMethod fun scribe(call: PluginCall) = answerOnDisk(call) { scribe.state() }
    @PluginMethod fun lineUp(call: PluginCall) = carryOut(call, scribe::lineUp)
    @PluginMethod fun stopWriting(call: PluginCall) = carryOut(call) { scribe.stop() }
    @PluginMethod fun restScribe(call: PluginCall) = carryOut(call) { scribe.finish() }
    @PluginMethod fun removeModel(call: PluginCall) = carryOut(call) { scribe.remove() }
    @PluginMethod(returnType = PluginMethod.RETURN_CALLBACK)
    fun loadModel(call: PluginCall) = tellOf(call) { tell -> scribe.load { tell(JSONObject().put("part", it)) } }
    @PluginMethod(returnType = PluginMethod.RETURN_CALLBACK)
    fun writeDown(call: PluginCall) = tellOf(call) { tell -> notifications.onUse(); scribe.write(call.data, tell) }

    /** Tells the page one thing after another, and at the end `over`, with what went wrong. */
    private fun tellOf(call: PluginCall, work: suspend (tell: (JSONObject) -> Unit) -> Unit) {
        call.setKeepAlive(true)
        scope.launch {
            val why = try {
                work { scope.launch { call.resolve(JSObject.fromJSONObject(it)) } }
                null
            } catch (e: NotHeard) {
                e.why
            } catch (_: CancellationException) {
                scope.launch { call.end("stopped") }
                return@launch
            } catch (_: Exception) {
                Trouble.Failed
            }
            scope.launch { call.end(why?.name?.lowercase()) }
        }
    }
    private fun PluginCall.end(why: String?) {
        setKeepAlive(false)
        resolve(JSObject().put("over", true).put("why", why ?: JSONObject.NULL))
    }

    // ---- a watch as a remote

    @PluginMethod fun watch(call: PluginCall) = answer(call) { watchOf(context.applicationContext) }
    @PluginMethod fun setWatch(call: PluginCall) = carryOut(call) {
        setWatch(context.applicationContext, it.getBoolean("on"))
        if (it.getBoolean("on")) notifications.onUse()
    }
    @PluginMethod fun allowWatch(call: PluginCall) = answer(call) { JSONObject().put("allowed", allowWatch(context.applicationContext, it.getString("code"))) }
    @PluginMethod fun forgetWatches(call: PluginCall) = carryOut(call) { forgetWatches(context.applicationContext) }
    @PluginMethod fun marks(call: PluginCall) = answer(call) { calls.marks() }
    @PluginMethod fun dropMarks(call: PluginCall) = carryOut(call, calls::dropMarks)

    // ---- commands by voice

    @PluginMethod fun voice(call: PluginCall) = answer(call) { voiceOf(context.applicationContext) }
    @PluginMethod fun setVoice(call: PluginCall) = carryOut(call) { setVoice(context.applicationContext, it.getBoolean("on")) }
    @PluginMethod fun learnPress(call: PluginCall) = carryOut(call) {
        prepareSpeech(context.applicationContext)
        learnPress()
    }
    /** As [allowPaired]. */
    @PluginMethod fun allowMicrophone(call: PluginCall) {
        if (context.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return call.resolve(JSObject().put("allowed", true))
        hearing?.resolve(JSObject().put("allowed", false))
        hearing = call
        mayHear.launch(RECORD_AUDIO)
    }

    // ---- outside of Bard

    @PluginMethod fun putLastBooks(call: PluginCall) = carryOut(call) {
        val books = lastBooksOf(it)
        if (screen.isFront && !isSignedOut(context)) withContext(Dispatchers.IO) { putLastBooks(context.applicationContext, books) }
        // Signed out meanwhile.
        if (isSignedOut(context)) forgetLastBooks(context)
    }

    /** `added` is null where only the listener can put it there: before Android 13. */
    @PluginMethod fun addPlayButton(call: PluginCall) {
        if (Build.VERSION.SDK_INT < 33) return call.resolve(JSObject().put("added", JSONObject.NULL))
        scope.launch { askForTile(activity) { call.resolve(JSObject().put("added", it)) } }
    }

    // ---- new versions of Bard

    @PluginMethod fun version(call: PluginCall) = answer(call) { JSONObject().put("version", versionName(context)) }
    @PluginMethod fun checkUpdate(call: PluginCall) = update(call) { JSONObject().put("version", updates.check()?.name ?: JSONObject.NULL) }
    @PluginMethod fun loadUpdate(call: PluginCall) = update(call) {
        // First, as without it the rest is for nothing.
        if (!mayInstall(context)) askToInstall()
        newVersion = updates.load { part -> scope.launch { screen.update(part) } }
        null
    }
    @PluginMethod fun installUpdate(call: PluginCall) = update(call) {
        install(context.applicationContext, newVersion ?: throw UpdateFailed(UpdateTrouble.Failed))
        null
    }

    /** Shows Android's switch for it, and waits until the listener is back. */
    private suspend fun askToInstall() {
        val back = CompletableDeferred<Unit>().also { asked = it }
        try {
            installScreen.launch(installSwitch(context))
        } catch (_: ActivityNotFoundException) {
            return // Android then asks when it installs
        }
        back.await()
        if (!mayInstall(context)) throw UpdateFailed(UpdateTrouble.NotAllowed)
    }

    private fun update(call: PluginCall, work: suspend () -> JSONObject?) {
        scope.launch {
            try {
                call.resolve(work()?.let(JSObject::fromJSONObject) ?: JSObject())
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val code = ((e as? UpdateFailed)?.why ?: UpdateTrouble.Failed).code
                call.reject(code, code)
            }
        }
    }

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

    // ---- files from other apps

    @PluginMethod fun sharedFiles(call: PluginCall) = answerOnDisk(call) { sharedWithBard.last() }
    @PluginMethod fun readShared(call: PluginCall) = answerOnDisk(call, sharedWithBard::read)
    @PluginMethod fun dropShared(call: PluginCall) = carryOutOnDisk(call, sharedWithBard::drop)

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

    /** `key` is the end of the listener's own Client ID, `old` who signed in before Bard took such keys. */
    @PluginMethod fun isSignedIn(call: PluginCall) = answerOnDisk(call) {
        val own = sharedOwnKey(context).now()
        val isOld = isOldSignIn(context)
        JSONObject().put("signedIn", !isSignedOut(context) && (isOld || own?.refresh != null)).put("adds", tokens.mayAdd)
            .put("key", own?.key?.id?.takeLast(4) ?: JSONObject.NULL).put("old", isOld)
    }
    @PluginMethod fun setGoogleKey(call: PluginCall) = carryOut(call) { signIns.setKey(Key(it.getString("id"), it.getString("secret"))) }

    /** For the listener's other devices, when they ask for it. */
    @PluginMethod fun googleKey(call: PluginCall) = answerOnDisk(call) {
        val key = sharedOwnKey(context).now()?.key
        JSONObject().put("id", key?.id ?: JSONObject.NULL).put("secret", key?.secret ?: JSONObject.NULL)
    }

    @PluginMethod fun signIn(call: PluginCall) = answer(call) {
        // Once given, it is asked for each time: else this sign-in would take it back.
        val why = signIns.signIn(it.optBoolean("add") || tokens.mayAdd) { url -> activity.startActivity(tabFor(activity, url)) }
        JSONObject().put("granted", why == null).put("why", why ?: JSONObject.NULL)
    }
    @PluginMethod fun openSignInAgain(call: PluginCall) = carryOut(call) { signIns.openAgain() }
    @PluginMethod fun giveUpSignIn(call: PluginCall) = carryOut(call) { signIns.giveUp() }

    @PluginMethod fun signOut(call: PluginCall) = carryOut(call) { signIns.giveUp(); clips.stop(); calls.signOut() }
}

/** One version of Bard (27.101.2254) put the spoken lines on the lock screen. What it stored of a book for that goes. */
private fun dropLockLines(app: Context) {
    app.getSystemService(NotificationManager::class.java).deleteNotificationChannel("lines")
    thread { File(app.noBackupFilesDir, "lines").deleteRecursively() }
}
