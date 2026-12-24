package io.github.vshti.bard.play

import android.content.Context
import android.media.audiofx.LoudnessEnhancer
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.ParserException
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.Log
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.TransferListener
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy.LoadErrorInfo
import java.util.concurrent.atomic.AtomicLong

/** The web app's gain of 2. */
private const val BOOST_MB = 600

/** Enough for [MOST_AHEAD_MS] of all but lossless files. */
private const val MOST_BYTES_AHEAD = 32 * 1024 * 1024

/** ExoPlayer, which plays the files of a book one after the other. On the main thread. */
@OptIn(UnstableApi::class)
class ExoEngine(context: Context, drive: DataSource.Factory) : Engine, Player.Listener {
    override var listener: EngineListener? = null
    private val bytes = AtomicLong()
    private val player: ExoPlayer
    private val lengths = GuessedLengths()
    private var files = emptyList<String>()

    /** Where it was told to go last, and whether there was sound since. */
    private var target = Spot(0, 0)
    private var sounded = false

    /** The file is read up to [target], as that lies past its guessed length. It may not get there. */
    private var readsUpTo = false
    private var boost = false
    private var enhancer: LoudnessEnhancer? = null

    init {
        // Media3 writes its errors to the log, and those can hold a file id.
        Log.setLogLevel(Log.LOG_LEVEL_OFF)
        val counted = DataSource.Factory { drive.createDataSource().apply { addTransferListener(Counter(bytes)) } }
        val sources = DefaultMediaSourceFactory(counted, GuessingExtractors(lengths))
            .setLoadErrorHandlingPolicy(KeepsTrying)
        val ahead = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                LEAST_AHEAD_MS, MOST_AHEAD_MS, DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_MS,
                DefaultLoadControl.DEFAULT_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS,
            )
            .setTargetBufferBytes(MOST_BYTES_AHEAD)
            .build()
        val speech = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build()
        player = ExoPlayer.Builder(context)
            .setMediaSourceFactory(sources)
            .setLoadControl(ahead)
            .setAudioAttributes(speech, /* handleAudioFocus= */ true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            // It would end a call that takes longer than ten minutes.
            .setStuckSuppressedDetectionTimeoutMs(Int.MAX_VALUE)
            // It would stop a file that is longer than its guessed length, a minute past that.
            .setStuckPlayingNotEndingTimeoutMs(Int.MAX_VALUE)
            .build()
        player.addListener(this)
    }

    override val loaded get() = player.mediaItemCount > 0 && player.playbackState != Player.STATE_IDLE
    override val spot: Spot?
        get() = if (loaded) Spot(player.currentMediaItemIndex, player.currentPosition) else null
    override val received get() = bytes.get()

    override fun lengthOf(partIndex: Int): Long? =
        lengthToldOf(partIndex)?.takeUnless { partIndex == player.currentMediaItemIndex && isPast(it) }

    /** The audio is already where the file should have ended. */
    private fun isPast(lengthMs: Long) = sounded && lengths.doubts(files[player.currentMediaItemIndex], player.currentPosition, lengthMs)

    private fun lengthToldOf(partIndex: Int): Long? {
        val files = player.currentTimeline
        if (partIndex >= files.windowCount) return null
        return files.getWindow(partIndex, Timeline.Window()).durationMs.takeIf { it != C.TIME_UNSET }
    }

    override fun load(fileIds: List<String>, at: Spot, play: Boolean) {
        files = fileIds
        readsUpTo = false
        start(at, play)
    }

    private fun start(at: Spot, play: Boolean) {
        goesTo(at)
        player.setMediaItems(files.map { MediaItem.fromUri("bard://$it") }, at.partIndex, at.offsetMs)
        player.playWhenReady = play
        player.prepare()
        boostOrNot()
    }

    override fun play() = player.play()
    override fun pause() = player.pause()
    override fun seek(to: Spot) {
        val length = lengthToldOf(to.partIndex)
        if (to.partIndex == player.currentMediaItemIndex && length != null && isPast(length)) return readUpTo(to)
        goesTo(to)
        player.seekTo(to.partIndex, to.offsetMs)
    }

    private fun goesTo(to: Spot) {
        target = to
        sounded = false
    }

    // ---- places past a guessed length

    private fun readUpTo(to: Spot) {
        lengths.wrong(files[to.partIndex])
        readsUpTo = true
        start(to, player.playWhenReady)
    }

    /** True when the whole file was read and [target] isn't in it, so the guess was right. Then it opens as any other. */
    private fun wasNotThere(): Boolean {
        if (!readsUpTo) return false
        readsUpTo = false
        if ((lengthToldOf(target.partIndex) ?: 0) + PAST_END_MS >= target.offsetMs) return false
        lengths.right(files[target.partIndex])
        start(target, player.playWhenReady)
        return true
    }

    override fun unload() {
        player.playWhenReady = false
        player.stop()
        player.clearMediaItems()
        enhancer?.release()
        enhancer = null
    }

    override var rate = 1.0
        set(value) {
            field = value
            player.playbackParameters = PlaybackParameters(value.toFloat())
        }
    override var volume: Float by player::volume
    override var pauseOnUnplug = false
        set(value) {
            field = value
            player.setHandleAudioBecomingNoisy(value)
        }

    override fun setEffects(skipSilence: Boolean, volumeBoost: Boolean) {
        player.skipSilenceEnabled = skipSilence
        boost = volumeBoost
        boostOrNot()
    }

    private fun boostOrNot() {
        // Not every phone has it, and it plays as well without.
        try {
            if (boost && enhancer == null) {
                val made = LoudnessEnhancer(player.audioSessionId)
                enhancer = made
                made.setTargetGain(BOOST_MB)
            }
            enhancer?.enabled = boost
        } catch (_: RuntimeException) {
            enhancer?.release()
            enhancer = null
        }
    }

    // ---- what ExoPlayer says

    private fun maybeOpened() {
        val at = player.currentMediaItemIndex
        val length = lengthOf(at)
        if (!loaded || (length == null && player.playbackState != Player.STATE_READY)) return
        if (!sounded && at == target.partIndex && length != null && lengths.doubts(files[at], target.offsetMs, length)) {
            return readUpTo(target)
        }
        // The length is known once all of it was read.
        if (!sounded && at == target.partIndex && length != null && wasNotThere()) return
        listener?.opened(at, length, player.isCurrentMediaItemSeekable)
    }

    override fun onTimelineChanged(timeline: Timeline, reason: Int) = maybeOpened()

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && !wasNotThere()) listener?.passedInto(player.currentMediaItemIndex)
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        maybeOpened()
        if (playbackState == Player.STATE_ENDED && player.mediaItemCount > 0 && !wasNotThere()) listener?.ended()
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (isPlaying) sounded = true
        listener?.sound(isPlaying)
    }

    override fun onPlaybackSuppressionReasonChanged(playbackSuppressionReason: Int) {
        listener?.suspended(playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE)
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (!playWhenReady && reason != Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST) listener?.halted()
    }

    override fun onPlayerError(error: PlaybackException) {
        listener?.failed(troubleIn(error))
        unload()
    }

    override fun onAudioSessionIdChanged(audioSessionId: Int) {
        enhancer?.release()
        enhancer = null
        boostOrNot()
    }

    private class Counter(private val bytes: AtomicLong) : TransferListener {
        override fun onTransferInitializing(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) = Unit
        override fun onTransferStart(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) = Unit
        override fun onTransferEnd(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) = Unit
        override fun onBytesTransferred(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean, bytesTransferred: Int) {
            bytes.addAndGet(bytesTransferred.toLong())
        }
    }
}

/** Media3's own exceptions for a file it doesn't understand look like a failed connection. */
@OptIn(UnstableApi::class)
private fun troubleIn(error: Throwable): Trouble =
    if (generateSequence(error) { it.cause }.take(20).any { it is ParserException }) Trouble.CantPlay else troubleOf(error)

/** ExoPlayer itself gives up after three failures, and then what is loaded is lost too. */
@OptIn(UnstableApi::class)
private object KeepsTrying : DefaultLoadErrorHandlingPolicy(Int.MAX_VALUE) {
    override fun getRetryDelayMsFor(info: LoadErrorInfo): Long {
        if (troubleIn(info.exception) == Trouble.CantPlay) return C.TIME_UNSET
        return waitBeforeRetry(info.exception, info.errorCount) ?: C.TIME_UNSET
    }
}
