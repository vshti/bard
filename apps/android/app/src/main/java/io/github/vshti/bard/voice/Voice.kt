package io.github.vshti.bard.voice

import android.Manifest.permission.RECORD_AUDIO
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.SystemClock
import android.speech.ModelDownloadListener
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.SpeechRecognizer
import android.view.KeyEvent
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.keep.PhoneClock
import io.github.vshti.bard.play.MarkLog
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.sharedPlayback
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import org.json.JSONObject

// Commands by voice, from glasses or headphones. A press that the listener has shown Bard, such as three taps on the
// glasses, which reach the phone as "previous", lets it listen for one sentence. All of it stays on the phone.

private const val NOTES = "bard-voice"
private const val ON = "on"
private const val KEY = "key"
private const val DEVICE = "device"
private const val LENDS = "lends"
private const val CHANNEL = "voice"
private const val NOTICE_ID = 4004

/** So long Bard waits for the press that it should learn. */
private const val LEARNS_MS = 90_000L

/** Play and pause stay what they are. */
private val KEYS = mapOf(
    KeyEvent.KEYCODE_MEDIA_PREVIOUS to "previous", KeyEvent.KEYCODE_MEDIA_NEXT to "next",
    KeyEvent.KEYCODE_MEDIA_REWIND to "rewind", KeyEvent.KEYCODE_MEDIA_FAST_FORWARD to "forward",
)

private val BLUETOOTH = setOf(
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER,
)

private fun notes(app: Context) = app.getSharedPreferences(NOTES, Context.MODE_PRIVATE)
private fun isOn(app: Context) = notes(app).getBoolean(ON, false)
private fun mayRecord(app: Context) = app.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

/** On the emulator there are no glasses, so its loudspeaker and its microphone will do. */
private fun isDemo(app: Context) = app.packageName.endsWith(".demo")

/** For the checks on the emulator, which has no speech recognition: gives the words in place of it. */
var standIn: Recogniser? = null

private var talk: Talk? = null
private var last: Last? = null
private var learnsUntilMs = 0L
private val learns get() = SystemClock.elapsedRealtime() < learnsUntilMs

/** What Android's own speech recognition can do here. The names are those of `Voice` in `platform/types.ts`. */
private enum class Speech { Unknown, Ready, Loads, Missing }
private var speech = Speech.Unknown

/** For as long as the process of Bard lives. On the player's thread, as all of this. */
fun hostVoice(app: Context, playback: Playback, marks: MarkLog, scope: CoroutineScope) {
    if (Build.VERSION.SDK_INT < 33) return
    val own = AndroidRecogniser(app)
    val ear = PhoneEar(
        app, { sound, language, likely -> (standIn ?: own).hear(sound, language, likely) }, { notes(app).getString(DEVICE, null) },
        { notes(app).getBoolean(LENDS, false) }, isDemo(app), { waiting?.listens == true && mayRecord(app) },
    )
    val books = object : Books {
        private var ids = emptyList<String>()
        override suspend fun titles() = playback.books.also { all -> ids = all.map { it.id } }.map { it.title }
        override suspend fun start(index: Int) = playback.session.start(ids[index])
    }
    talk = Talk(playback, marks, PhoneClock, scope, ear, SpokenAnswers(app), books) { heardNow(app, it) }.also(playback::add)
}

private fun heardNow(app: Context, now: Last) {
    last = now
    // Somebody spoke, and this phone made no words of the sound it was handed: next time it takes the microphone itself.
    if (now.heard.deaf == Deaf.NoWords) notes(app).edit { putBoolean(LENDS, !notes(app).getBoolean(LENDS, false)) }
}

private class SpokenAnswers(private val app: Context) : Answers {
    override fun marked() = app.getString(R.string.voice_marked)
    override fun notMarked() = app.getString(R.string.voice_not_marked)
    override fun sleeps(minutes: Int) = app.resources.getQuantityString(R.plurals.voice_sleeps, minutes, minutes)
    override fun sleepsAtChapter() = app.getString(R.string.voice_sleeps_at_chapter)
    override fun noSleep() = app.getString(R.string.voice_no_sleep)
    override fun sleepHowLong() = app.getString(R.string.voice_sleep_how_long)
    override fun noBook(said: String) = app.getString(R.string.voice_no_book)
    override fun unknown(said: String) = app.getString(R.string.voice_unknown, said)
    override fun deaf(why: Deaf) = app.getString(
        when (why) {
            Deaf.Closed -> R.string.voice_closed
            Deaf.NoMicrophone -> R.string.voice_no_microphone
            Deaf.Quiet -> R.string.voice_quiet
            Deaf.NoWords -> R.string.voice_no_words
            Deaf.NoSpeech -> R.string.voice_no_speech
        },
    )
}

/** True when the press was meant for this, and nothing else may come of it. */
fun takesPress(app: Context, press: KeyEvent): Boolean {
    if (Build.VERSION.SDK_INT < 33 || isSignedOut(app)) return false
    val talk = talk ?: return false
    val key = KEYS[press.keyCode] ?: return false
    if (!isOn(app)) return false
    val audio = app.getSystemService(AudioManager::class.java)
    // While it listens the book plays nowhere, and the press can only be for this.
    val on = if (talk.isOn) notes(app).getString(DEVICE, null) else earOf(audio)?.takeIf { it.type in BLUETOOTH || isDemo(app) }?.productName?.toString()
    on ?: return false
    if (learns) {
        if (press.action != KeyEvent.ACTION_DOWN) return true
        learnsUntilMs = 0
        notes(app).edit { putString(KEY, key).putString(DEVICE, on).putBoolean(LENDS, false) }
    } else if (notes(app).getString(KEY, null) != key || notes(app).getString(DEVICE, null) != on) {
        return false
    }
    // A call of this phone, or of another app, has the microphone.
    if (!talk.isOn && audio.mode != AudioManager.MODE_NORMAL) return false
    if (press.action == KeyEvent.ACTION_DOWN && press.repeatCount == 0) talk.pressed()
    return true
}

/** What the page shows of it: `Voice` in `platform/types.ts`. */
fun voiceOf(app: Context): JSONObject = JSONObject()
    .put("can", Build.VERSION.SDK_INT >= 33).put("on", isOn(app)).put("allowed", mayRecord(app)).put("learns", learns)
    .put("speech", speech.name.lowercase())
    .put("key", notes(app).getString(KEY, null) ?: JSONObject.NULL).put("device", notes(app).getString(DEVICE, null) ?: JSONObject.NULL)
    .put("listens", talk?.isOn == true)
    .put(
        "last",
        last?.run {
            JSONObject().put("atMs", atMs).put("words", heard.words.firstOrNull() ?: JSONObject.NULL).put("understood", understood)
                .put("did", did ?: JSONObject.NULL).put("trouble", heard.deaf?.name?.replaceFirstChar(Char::lowercase) ?: JSONObject.NULL)
                .put("microphone", heard.microphone ?: JSONObject.NULL).put("loudest", heard.loudest)
        } ?: JSONObject.NULL,
    )

/** While Bard is on the screen, and Android lets it record. */
fun setVoice(app: Context, on: Boolean) {
    notes(app).edit(commit = true) { putBoolean(ON, on) }
    if (on) {
        stayForVoice(app)
        prepareSpeech(app)
        if (notes(app).getString(KEY, null) == null) learnPress()
    } else {
        learnsUntilMs = 0
        last = null
        talk?.end()
        waiting?.end()
    }
}

/** The next press on a headset is the one. */
fun learnPress() {
    last = null
    learnsUntilMs = SystemClock.elapsedRealtime() + LEARNS_MS
}

/** Whether the phone knows English by itself. If not it loads that, which Android does at a time of its own. */
@Suppress("DEPRECATION") // As in [AndroidRecogniser].
fun prepareSpeech(app: Context) {
    if (Build.VERSION.SDK_INT < 33 || !isOn(app) || speech == Speech.Ready) return
    if (standIn != null) return run { speech = Speech.Ready }
    if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(app)) return run { speech = Speech.Missing }
    val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(app)
    val language = languageOf(Locale.getDefault())
    recognizer.checkRecognitionSupport(listening(language), app.mainExecutor, object : RecognitionSupportCallback {
        override fun onSupportResult(support: RecognitionSupport) {
            speech = when (language) {
                in support.installedOnDeviceLanguages -> Speech.Ready
                in support.pendingOnDeviceLanguages -> Speech.Loads
                in support.supportedOnDeviceLanguages -> Speech.Loads.also { loadSpeech(app, recognizer, language) }
                else -> Speech.Unknown // it may still understand it, as another English
            }
            if (speech != Speech.Loads) recognizer.destroy()
        }

        /** Some can't say. Then the first try shows it. */
        override fun onError(error: Int) {
            speech = Speech.Unknown
            recognizer.destroy()
        }
    })
}

@RequiresApi(33)
private fun loadSpeech(app: Context, recognizer: SpeechRecognizer, language: String) {
    if (Build.VERSION.SDK_INT < 34) {
        recognizer.triggerModelDownload(listening(language))
        return
    }
    recognizer.triggerModelDownload(listening(language), app.mainExecutor, object : ModelDownloadListener {
        override fun onProgress(completedPercent: Int) = Unit
        override fun onScheduled() = recognizer.destroy()
        override fun onSuccess() {
            speech = Speech.Ready
            recognizer.destroy()
        }
        override fun onError(error: Int) {
            speech = Speech.Unknown
            recognizer.destroy()
        }
    })
}

/** Each time that Bard comes to the screen: only what starts then may use the microphone later, without the screen. */
fun stayForVoice(app: Context) {
    if (Build.VERSION.SDK_INT < 33 || !isOn(app) || !mayRecord(app)) return
    try {
        ContextCompat.startForegroundService(app, Intent(app, VoiceWait::class.java))
    } catch (_: IllegalStateException) {
        // Bard has left the screen already.
    }
}

private var waiting: VoiceWait? = null

/**
 * Keeps Bard able to hear a command: Android gives the microphone to an app without a screen only for such a service.
 * It records nothing by itself, and Android's green dot shows when Bard does.
 */
class VoiceWait : Service() {
    var listens = false
        private set

    override fun onCreate() {
        waiting = this
    }

    override fun onDestroy() {
        waiting = null
    }

    fun end() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel_voice), NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) },
        )
        val open = PendingIntent.getActivity(this, NOTICE_ID, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notice = NotificationCompat.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_lyre)
            .setContentTitle(getString(R.string.voice_waits)).setContentIntent(open).setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_MIN).build()
        try {
            ServiceCompat.startForeground(this, NOTICE_ID, notice, if (Build.VERSION.SDK_INT >= 30) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)
            listens = true
        } catch (_: IllegalStateException) {
            // Bard has left the screen meanwhile.
            stopSelf()
        } catch (_: SecurityException) {
            stopSelf()
        }
        if (!isOn(this)) end()
        // Started again by Android it could not listen.
        return START_NOT_STICKY
    }
}
