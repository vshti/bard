package io.github.vshti.bard.voice

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.ToneGenerator
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.annotation.RequiresApi
import java.io.IOException
import java.util.Locale
import kotlin.math.log10
import kotlin.math.sqrt
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val RATE = 16_000
private const val CHUNK = RATE / 20 // 50 ms
private const val CHUNK_MS = 50

/** So long the glasses take at most to let the phone have their microphone. */
private const val ROUTE_MS = 4_000L
/** Of the sound before that, and of the short tone, nothing may be taken for speech. */
private const val SETTLES_MS = 250L
private const val TONE_MS = 120
private const val TONE_LOUD = 70

private const val WORDS_MS = 5_000L
private const val SAYS_MS = 10_000L
private const val READY_MS = 3_000L
/** So long it takes at most until the sound is back to how it was. */
private const val BACK_MS = 2_500L

private val HANDS_FREE = setOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET)

/** 0 to 100, of 16-bit sound. */
internal fun loudnessOf(sound: ShortArray, count: Int): Int {
    if (count <= 0) return 0
    var sum = 0.0
    for (i in 0 until count) sum += sound[i].toDouble() * sound[i]
    val db = 20 * log10(maxOf(1.0, sqrt(sum / count)) / 32_768)
    return ((db + 70) / 60 * 100).toInt().coerceIn(0, 100)
}

/** When a sentence is over, by the loudness of each piece of [CHUNK_MS]. */
internal class Sentence {
    private var floor = 100
    private var spokenMs = 0
    private var quietMs = 0
    private var passedMs = 0
    var loudest = 0
        private set
    val hasSpeech get() = spokenMs >= MIN_SPOKEN_MS

    /** True when nothing more is to come. */
    fun isOver(loudness: Int): Boolean {
        passedMs += CHUNK_MS
        loudest = maxOf(loudest, loudness)
        // What is always there is not the voice. It may grow, as a bus does.
        floor = minOf(floor + if (passedMs % 1_000 == 0) 1 else 0, loudness)
        if (loudness >= maxOf(floor + OVER_FLOOR, LEAST)) {
            spokenMs += CHUNK_MS
            quietMs = 0
        } else {
            quietMs += CHUNK_MS
        }
        return passedMs >= MOST_MS || if (hasSpeech) quietMs >= END_MS else passedMs >= NOTHING_MS
    }

    private companion object {
        const val OVER_FLOOR = 15
        const val LEAST = 15
        const val MIN_SPOKEN_MS = 150
        const val END_MS = 1_100
        const val NOTHING_MS = 5_000
        const val MOST_MS = 9_000
    }
}

/** What Android's own speech recognition needs to hear: English, as the commands are. */
internal fun languageOf(phone: Locale): String = if (phone.language == "en" && phone.country.isNotEmpty()) phone.toLanguageTag() else "en-US"

@SuppressLint("InlinedApi")
internal fun listening(language: String): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
    .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)

/** What the phone made of the sound. [error]: a number of [SpeechRecognizer]; null without one. */
class Recognised(val words: List<String>, val error: Int?)

/** Turns speech into words, on the phone. */
fun interface Recogniser {
    /** [sound]: 16-bit mono at [RATE], until its end. Null: it opens the microphone itself. */
    suspend fun hear(sound: ParcelFileDescriptor?, language: String, likely: List<String>): Recognised
}

/**
 * Android's own. Only the one that works on the phone itself: `createOnDeviceSpeechRecognizer` never sends what it
 * hears anywhere. On the main thread, as Android wants.
 */
@RequiresApi(33)
class AndroidRecogniser(private val app: Context) : Recogniser {
    @Suppress("DEPRECATION") // The newer way may use the network, whatever one asks for.
    override suspend fun hear(sound: ParcelFileDescriptor?, language: String, likely: List<String>): Recognised {
        if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(app)) return Recognised(emptyList(), SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED)
        val own = SpeechRecognizer.createOnDeviceSpeechRecognizer(app)
        val answer = CompletableDeferred<Recognised>()
        var partly = emptyList<String>()
        own.setRecognitionListener(object : RecognitionListener {
            private fun of(results: Bundle?) = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty().filter { it.isNotBlank() }
            override fun onResults(results: Bundle?) { answer.complete(Recognised(of(results).ifEmpty { partly }, null)) }
            override fun onPartialResults(results: Bundle?) { of(results).ifEmpty { null }?.let { partly = it } }
            override fun onError(error: Int) { answer.complete(Recognised(partly, error.takeIf { partly.isEmpty() })) }
            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        try {
            val ask = listening(language).putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(likely))
            if (sound != null) {
                ask.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, sound)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
                    .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE)
            }
            own.startListening(ask)
            return withTimeoutOrNull(SAYS_MS + WORDS_MS) { answer.await() } ?: Recognised(partly, null)
        } finally {
            own.destroy()
        }
    }
}

/** The output that the book plays on now. */
@RequiresApi(33)
fun earOf(audio: AudioManager): AudioDeviceInfo? {
    val media = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build()
    return audio.getAudioDevicesForAttributes(media).firstOrNull()
}

/** The glasses or headphones by the microphone they have for calls. All on the main thread, but for the sound itself. */
@RequiresApi(33)
class PhoneEar(
    private val app: Context,
    private val recogniser: Recogniser,
    /** The name of the glasses, as the listener showed them. */
    private val device: () -> String?,
    /** The recogniser takes the microphone itself, as this phone's gives no words for a sound that it is handed. */
    private val givesMicrophone: () -> Boolean,
    /** Whether the phone's own microphone will do: on the emulator, which has no other. */
    private val anyMicrophone: Boolean,
    /** What Android allows now: see [VoiceWait]. */
    private val mayListen: () -> Boolean,
) : Ear {
    private val audio = app.getSystemService(AudioManager::class.java)
    private var mouth: Mouth? = null
    private var isOpen = false
    /** Where the book was heard before. */
    private var wasOn: Int? = null

    override suspend fun hear(titles: List<String>): Heard {
        if (!mayListen()) return Heard(emptyList(), Deaf.Closed, null, 0)
        // Ready by the time there is something to say.
        mouth = mouth ?: Mouth(app)
        wasOn = earOf(audio)?.type
        val all = audio.availableCommunicationDevices
        val mine = all.filter { it.type in HANDS_FREE }.let { found -> found.find { it.productName.toString() == device() } ?: found.firstOrNull() }
            ?: all.find { anyMicrophone && it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            ?: return Heard(emptyList(), Deaf.NoMicrophone, null, 0)
        isOpen = true
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        if (!audio.setCommunicationDevice(mine)) return Heard(emptyList(), Deaf.NoMicrophone, null, 0)
        val name = mine.productName.toString()
        val likely = EXPECTED + titles.flatMap { listOf(it, "continue $it") }.take(40)
        return if (givesMicrophone()) lent(name, likely) else taken(mine, name, likely)
    }

    private suspend fun tone() {
        val tone = try {
            ToneGenerator(AudioManager.STREAM_VOICE_CALL, TONE_LOUD)
        } catch (_: RuntimeException) {
            return // Android has no room for it. Then it listens without.
        }
        try {
            tone.startTone(ToneGenerator.TONE_PROP_BEEP, TONE_MS)
            delay(TONE_MS + SETTLES_MS)
        } finally {
            tone.release()
        }
    }

    /** The recogniser's own way to the microphone. It says nothing of how loud it was. */
    private suspend fun lent(name: String, likely: List<String>): Heard {
        withTimeoutOrNull(ROUTE_MS) { while (audio.communicationDevice?.productName.toString() != name) delay(50) }
        delay(SETTLES_MS)
        tone()
        val found = recogniser.hear(null, languageOf(Locale.getDefault()), likely)
        return Heard(found.words, whyNot(found, hasSpeech = true), name, 0)
    }

    private fun whyNot(found: Recognised, hasSpeech: Boolean): Deaf? = when {
        found.words.isNotEmpty() -> null
        found.error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || found.error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> Deaf.NoSpeech
        found.error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> Deaf.Closed
        found.error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || !hasSpeech -> Deaf.Quiet
        else -> Deaf.NoWords
    }

    @SuppressLint("MissingPermission") // `mayListen` has asked.
    private suspend fun taken(mine: AudioDeviceInfo, name: String, likely: List<String>): Heard {
        val format = AudioFormat.Builder().setSampleRate(RATE).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
        val room = maxOf(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), RATE * 2)
        val record = try {
            AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION).setAudioFormat(format).setBufferSizeInBytes(room).build()
        } catch (_: UnsupportedOperationException) {
            return Heard(emptyList(), Deaf.NoMicrophone, name, 0)
        }
        try {
            audio.getDevices(AudioManager.GET_DEVICES_INPUTS).find { it.type == mine.type && it.productName.toString() == name }?.let { record.preferredDevice = it }
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) return Heard(emptyList(), Deaf.NoMicrophone, name, 0)
            return coroutineScope {
                // All that comes before the tone is thrown away, and read all the same: else it would come after it.
                val onTheWay = async(Dispatchers.IO) { ShortArray(CHUNK).let { while (isActive) if (record.read(it, 0, CHUNK) < 0) break } }
                val needsGlasses = mine.type in HANDS_FREE
                val isThere = withTimeoutOrNull(ROUTE_MS) { while (needsGlasses && record.routedDevice?.type !in HANDS_FREE) delay(50) } != null
                if (isThere) {
                    delay(SETTLES_MS)
                    tone()
                }
                onTheWay.cancel()
                onTheWay.join()
                when {
                    !isThere -> Heard(emptyList(), Deaf.NoMicrophone, name, 0)
                    // Android gives an app that it doesn't let listen nothing but silence.
                    record.activeRecordingConfiguration?.isClientSilenced == true -> Heard(emptyList(), Deaf.Closed, name, 0)
                    else -> sentence(record, name, likely)
                }
            }
        } finally {
            record.release()
        }
    }

    private suspend fun sentence(record: AudioRecord, name: String, likely: List<String>): Heard = coroutineScope {
        val (from, to) = ParcelFileDescriptor.createPipe()
        val heard = Sentence()
        try {
            val sound = async(Dispatchers.IO) {
                val piece = ShortArray(CHUNK)
                val bytes = ByteArray(CHUNK * 2)
                // Closed by whichever of the two ends first. The recogniser may have heard enough before.
                ParcelFileDescriptor.AutoCloseOutputStream(to).use { out ->
                    while (true) {
                        ensureActive()
                        val n = record.read(piece, 0, CHUNK)
                        if (n < 0) break
                        for (i in 0 until n) {
                            bytes[2 * i] = piece[i].toByte()
                            bytes[2 * i + 1] = (piece[i].toInt() shr 8).toByte()
                        }
                        try {
                            out.write(bytes, 0, 2 * n)
                        } catch (_: IOException) {
                            break
                        }
                        if (n > 0 && heard.isOver(loudnessOf(piece, n))) break
                    }
                }
            }
            val words = async { recogniser.hear(from, languageOf(Locale.getDefault()), likely) }
            // It has heard enough, or can't. Without this the writing would wait for room in the pipe for ever.
            words.invokeOnCompletion { from.close() }
            sound.join()
            // Nobody spoke: no need to wait for what the recogniser makes of it.
            val found = if (words.isCompleted || heard.hasSpeech) withTimeoutOrNull(WORDS_MS) { words.await() } else null
            words.cancel()
            Heard(found?.words.orEmpty(), whyNot(found ?: Recognised(emptyList(), null), heard.hasSpeech), name, heard.loudest)
        } finally {
            from.close()
        }
    }

    override suspend fun say(text: String) {
        (mouth ?: Mouth(app).also { mouth = it }).say(text, isOpen)
    }

    override suspend fun close() = withContext(NonCancellable) {
        mouth?.close()
        mouth = null
        if (!isOpen) return@withContext
        isOpen = false
        audio.clearCommunicationDevice()
        audio.mode = AudioManager.MODE_NORMAL
        // The good sound takes a moment to come back, and the first words would be lost in it.
        withTimeoutOrNull(BACK_MS) { while (earOf(audio)?.type != wasOn) delay(50) }
        delay(SETTLES_MS)
    }
}

/** Android's own voice. */
private class Mouth(app: Context) {
    private val ready = CompletableDeferred<Boolean>()
    private var done: CompletableDeferred<Unit>? = null
    private val voice = TextToSpeech(app) { ready.complete(it == TextToSpeech.SUCCESS) }

    /** [onCall]: the way that is open now is that of a call. */
    suspend fun say(text: String, onCall: Boolean) {
        if (withTimeoutOrNull(READY_MS) { ready.await() } != true) return
        val said = CompletableDeferred<Unit>().also { done = it }
        voice.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) = Unit
            override fun onDone(id: String?) { said.complete(Unit) }
            @Deprecated("Android still wants it") override fun onError(id: String?) { said.complete(Unit) }
        })
        voice.language = Locale.forLanguageTag(languageOf(Locale.getDefault()))
        voice.setAudioAttributes(
            AudioAttributes.Builder().setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .setUsage(if (onCall) AudioAttributes.USAGE_VOICE_COMMUNICATION else AudioAttributes.USAGE_MEDIA).build(),
        )
        if (voice.speak(text, TextToSpeech.QUEUE_FLUSH, null, "bard") != TextToSpeech.SUCCESS) return
        withTimeoutOrNull(SAYS_MS) { said.await() }
    }

    fun close() {
        done?.complete(Unit)
        voice.stop()
        voice.shutdown()
    }
}
