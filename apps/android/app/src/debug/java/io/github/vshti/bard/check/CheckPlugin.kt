package io.github.vshti.bard.check

import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import io.github.vshti.bard.drive.TokenResult
import io.github.vshti.bard.drive.sharedTokens
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val WAIT_MS = 30_000L

/** The position must really move on: a player that is only ready stays at the target. */
private const val HEARD_MS = 200L

/** Check B: plays the largest audio file in Drive and times its jumps. */
@OptIn(UnstableApi::class)
@CapacitorPlugin(name = "BardCheck")
class CheckPlugin : Plugin() {
    private val scope = MainScope()
    private var player: ExoPlayer? = null

    override fun handleOnDestroy() {
        scope.cancel()
        release()
    }

    @PluginMethod
    fun open(call: PluginCall) = answer(call) {
        release()
        val token = when (val result = sharedTokens(context).get(false)) {
            is TokenResult.Ok -> result.token
            TokenResult.NeedsUi -> throw CheckFailure("token: needs-ui. Tap Sign in first.")
            is TokenResult.Failed -> throw CheckFailure("token: ${result.reason}")
        }
        val file = largestAudio(token)
        // Media3 writes its errors to the log, and those can hold the address of the file.
        Log.setLogLevel(Log.LOG_LEVEL_OFF)
        val drive = DefaultHttpDataSource.Factory().setDefaultRequestProperties(mapOf("Authorization" to "Bearer $token"))
        val opened = ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(drive))
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(),
                true,
            )
            .build()
        player = opened
        opened.setMediaItem(MediaItem.fromUri(file.url))
        opened.prepare()
        val seconds = opened.secondsUntil { playbackState == Player.STATE_READY }
            ?: throw CheckFailure("player: not ready after 30 s")
        if (opened.duration == C.TIME_UNSET) throw CheckFailure("player: the length of the file is unknown")
        if (!opened.isCurrentMediaItemSeekable) throw CheckFailure("player: cannot jump in this file")
        JSObject().put("bytes", file.bytes).put("seconds", seconds)
    }

    @PluginMethod
    fun jump(call: PluginCall) = answer(call) {
        val player = player ?: throw CheckFailure("player: not open")
        val target = player.duration * (call.getInt("percent") ?: throw CheckFailure("player: no target")) / 100
        player.seekTo(target)
        player.play()
        val seconds = player.secondsUntil { isPlaying && currentPosition >= target + HEARD_MS }
        JSObject().put("seconds", seconds)
    }

    @PluginMethod
    fun close(call: PluginCall) = answer(call) {
        release()
        JSObject()
    }

    private fun release() {
        player?.release()
        player = null
    }

    /** Null when it did not happen in time. */
    private suspend fun ExoPlayer.secondsUntil(happened: ExoPlayer.() -> Boolean): Double? {
        val start = SystemClock.elapsedRealtime()
        while (true) {
            playerError?.let { throw CheckFailure("player: ${it.reason()}") }
            val waited = SystemClock.elapsedRealtime() - start
            if (happened()) return waited / 1000.0
            if (waited > WAIT_MS) return null
            delay(20)
        }
    }

    private fun PlaybackException.reason(): String =
        (cause as? InvalidResponseCodeException)?.let { "http ${it.responseCode}" } ?: errorCodeName

    private fun answer(call: PluginCall, work: suspend () -> JSObject) {
        scope.launch {
            try {
                call.resolve(work())
            } catch (e: CancellationException) {
                throw e
            } catch (e: CheckFailure) {
                call.reject(e.message)
            } catch (e: Exception) { // its text may name the file
                call.reject(e.javaClass.simpleName)
            }
        }
    }
}
