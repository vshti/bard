package io.github.vshti.bard.listen

import android.app.Service
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.RemoteException
import androidx.core.os.BundleCompat
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineTransducerModelConfig
import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private const val SOUND = "sound"
private const val HEARD = "heard"
private const val MODEL = "model"
private const val THREADS = "threads"
private const val READY = 1
private const val START_MS = 60_000L

/** More threads hardly make it faster, and the phone is needed for other things. */
private const val MOST_THREADS = 4

/** Longer pieces never come. */
private const val MOST_SAMPLES = 192_000 * 60

/** In: the rate, the number of samples and the samples, over and over. Out: [READY], then the words of each. It ends with its input. */
fun answer(sound: InputStream, heard: OutputStream, listen: (samples: FloatArray, rate: Int) -> List<Word>) {
    val from = DataInputStream(sound.buffered())
    val to = DataOutputStream(heard.buffered())
    to.writeInt(READY)
    to.flush()
    while (true) {
        val rate = try { from.readInt() } catch (_: EOFException) { return }
        val count = from.readInt()
        if (count !in 0..MOST_SAMPLES) throw IOException("too much at once")
        val bytes = ByteArray(count * 4).also(from::readFully)
        val samples = FloatArray(count).also { ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(it) }
        val words = withoutHoles(samples, rate) { listen(it, rate) }
        to.writeInt(words.size)
        for ((ms, text) in words) {
            to.writeInt(ms)
            to.writeUTF(text)
        }
        to.flush()
    }
}

/** The other end of [answer]. */
class Line(sound: OutputStream, heard: InputStream) : Closeable {
    private val to = DataOutputStream(sound.buffered())
    private val from = DataInputStream(heard.buffered())

    /** Once the model is read. */
    fun isReady() = from.readInt() == READY

    fun hear(piece: Piece): List<Word> {
        to.writeInt(piece.rate)
        to.writeInt(piece.samples.size)
        val bytes = ByteBuffer.allocate(piece.samples.size * 4).order(ByteOrder.LITTLE_ENDIAN)
        bytes.asFloatBuffer().put(piece.samples)
        to.write(bytes.array())
        to.flush()
        return List(from.readInt()) { Word(from.readInt(), from.readUTF()) }
    }

    override fun close() {
        try {
            to.close()
        } catch (_: IOException) {
            // The other end is gone.
        }
        from.close()
    }
}

/**
 * Hears with the model, in a process of its own: it takes about a gigabyte, which comes back when that ends, and when
 * Android needs the memory it ends this one, and not the book that plays.
 */
class EarService : Service() {
    private val calls = Messenger(Handler(Looper.getMainLooper()) { begin(it.data); true })
    override fun onBind(intent: Intent?): IBinder = calls.binder

    private fun begin(data: Bundle) {
        val sound = BundleCompat.getParcelable(data, SOUND, ParcelFileDescriptor::class.java) ?: return
        val heard = BundleCompat.getParcelable(data, HEARD, ParcelFileDescriptor::class.java) ?: return
        val model = File(data.getString(MODEL).orEmpty())
        thread(name = "ear") {
            // What plays and what shows come first. Its own threads take this over.
            Process.setThreadPriority(Process.THREAD_PRIORITY_LESS_FAVORABLE)
            try {
                ParcelFileDescriptor.AutoCloseInputStream(sound).use { from ->
                    ParcelFileDescriptor.AutoCloseOutputStream(heard).use { to ->
                        val ear = recognizer(model, data.getInt(THREADS))
                        answer(from, to) { samples, rate ->
                            val stream = ear.createStream()
                            try {
                                stream.acceptWaveform(samples, rate)
                                ear.decode(stream)
                                ear.getResult(stream).let { wordsOf(it.tokens, it.timestamps) }
                            } finally {
                                stream.release()
                            }
                        }
                    }
                }
            } catch (_: IOException) {
                // Nobody listens any more.
            }
            Process.killProcess(Process.myPid())
        }
    }

    private fun recognizer(model: File, threads: Int): OfflineRecognizer {
        fun file(name: String) = File(model, name).path
        val parts = OfflineTransducerModelConfig(encoder = file(ENCODER), decoder = file(DECODER), joiner = file(JOINER))
        return OfflineRecognizer(config = OfflineRecognizerConfig(
            modelConfig = OfflineModelConfig(transducer = parts, tokens = file(TOKENS), modelType = "nemo_transducer", numThreads = threads),
        ))
    }
}

/** [EarService], from Bard's own process. */
class Ear private constructor(private val app: Context, private val tie: ServiceConnection, private val line: Line) : Closeable {
    /** Blocks. An [IOException] says that it is gone. */
    fun hear(piece: Piece): List<Word> = line.hear(piece)

    override fun close() {
        app.unbindService(tie)
        line.close()
    }

    companion object {
        suspend fun start(app: Context, model: File): Ear {
            val there = CompletableDeferred<IBinder>()
            val tie = object : ServiceConnection {
                override fun onServiceConnected(name: ComponentName, service: IBinder) { there.complete(service) }
                override fun onServiceDisconnected(name: ComponentName) = Unit // its line ends
            }
            if (!app.bindService(Intent(app, EarService::class.java), tie, Context.BIND_AUTO_CREATE or Context.BIND_IMPORTANT)) throw IOException("no ear")
            var line: Line? = null
            try {
                val (soundOut, soundIn) = ParcelFileDescriptor.createPipe()
                val (heardOut, heardIn) = ParcelFileDescriptor.createPipe()
                val mine = Line(ParcelFileDescriptor.AutoCloseOutputStream(soundIn), ParcelFileDescriptor.AutoCloseInputStream(heardOut)).also { line = it }
                soundOut.use { heardIn.use {
                    val service = withTimeoutOrNull(START_MS) { there.await() } ?: throw IOException("no ear")
                    val threads = (Runtime.getRuntime().availableProcessors() / 2).coerceIn(1, MOST_THREADS)
                    Messenger(service).send(Message.obtain().apply {
                        data = Bundle().apply {
                            putParcelable(SOUND, soundOut)
                            putParcelable(HEARD, heardIn)
                            putString(MODEL, model.path)
                            putInt(THREADS, threads)
                        }
                    })
                } }
                if (!withContext(Dispatchers.IO) { mine.isReady() }) throw IOException("no ear")
                return Ear(app, tie, mine)
            } catch (e: Throwable) {
                app.unbindService(tie)
                line?.close()
                throw if (e is RemoteException) IOException("no ear") else e
            }
        }
    }
}
