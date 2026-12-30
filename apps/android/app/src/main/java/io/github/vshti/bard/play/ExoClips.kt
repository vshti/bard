package io.github.vshti.bard.play

import android.content.Context
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import io.github.vshti.bard.bridge.Clip
import io.github.vshti.bard.bridge.ClipSound
import kotlinx.coroutines.CompletableDeferred

/** Plan 6.3: plays one sentence beside [Playback], which stays where it is. On the main thread. */
@OptIn(UnstableApi::class)
class ExoClips(private val context: Context) : ClipSound, Player.Listener {
    private val slices = Slices()
    private var player: ExoPlayer? = null
    private var over: CompletableDeferred<Unit>? = null

    private fun made(): ExoPlayer {
        val files = filesOf(context, slices)
        val speech = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build()
        return ExoPlayer.Builder(context)
            .setMediaSourceFactory(DefaultMediaSourceFactory(files, DefaultExtractorsFactory().setConstantBitrateSeekingEnabled(true)))
            // The book, should it still play, loses the sound to this one, and this one to the book.
            .setAudioAttributes(speech, /* handleAudioFocus= */ true)
            .setHandleAudioBecomingNoisy(true)
            .build().also { it.addListener(this) }
    }

    override suspend fun play(clip: Clip) {
        stop()
        val mine = CompletableDeferred<Unit>().also { over = it }
        slices.put(mapOf(clip.soundId to clip.slice))
        val player = player ?: made().also { player = it }
        val piece = MediaItem.ClippingConfiguration.Builder().setStartPositionMs(clip.beginMs).setEndPositionMs(clip.endMs).build()
        player.setMediaItem(MediaItem.Builder().setUri(addressOf(clip.soundId)).setClippingConfiguration(piece).build())
        player.playbackParameters = PlaybackParameters(clip.rate)
        player.volume = clip.volume
        player.playWhenReady = true
        player.prepare()
        mine.await()
    }

    override fun stop() {
        val was = over ?: return
        over = null
        player?.run {
            playWhenReady = false
            stop()
            clearMediaItems()
        }
        was.complete(Unit)
    }

    fun release() {
        stop()
        player?.release()
        player = null
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_ENDED) stop()
    }

    /** Another sound took over, or the headphones are gone. */
    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (!playWhenReady && reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) stop()
    }

    override fun onPlayerError(error: PlaybackException) {
        val was = over
        over = null
        player?.clearMediaItems()
        was?.completeExceptionally(IllegalStateException("not played"))
    }
}
