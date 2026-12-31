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
    private var boost = false
    private val calm = CalmProcessor()

    override var uneven = emptyMap<String, Uneven>()

    /** In the file [aheadIn] a place is so much ahead of ExoPlayer's time. Only in an uneven one it isn't 0. */
    private var aheadMs = 0L
    private var aheadIn = 0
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
        player = ExoPlayer.Builder(context, CalmRenderers(context, calm))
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
        get() = if (loaded) Spot(player.currentMediaItemIndex, placeMs()) else null

    private fun placeMs() = player.currentPosition + if (player.currentMediaItemIndex == aheadIn) aheadMs else 0

    /** Not one that ExoPlayer reads from its start instead: there it finds every time. */
    private fun unevenAt(partIndex: Int) = uneven[files[partIndex]]?.takeUnless { lengths.isWrong(files[partIndex]) }

    private fun doubts(at: Spot) = unevenAt(at.partIndex) == null && lengths.doubts(files[at.partIndex], at.offsetMs)
    override val received get() = bytes.get()

    override fun lengthOf(partIndex: Int): Long? =
        lengthToldOf(partIndex)?.takeUnless { partIndex == player.currentMediaItemIndex && isPastGuess() }

    /** The audio is already where the file should have ended. */
    private fun isPastGuess() = sounded && doubts(Spot(player.currentMediaItemIndex, player.currentPosition))

    private fun lengthToldOf(partIndex: Int): Long? {
        val files = player.currentTimeline
        if (partIndex >= files.windowCount) return null
        val told = lengths.lengthOf(this.files[partIndex], files.getWindow(partIndex, Timeline.Window()).durationMs)
        return told?.let { unevenAt(partIndex)?.durationMs ?: it }
    }

    override fun load(fileIds: List<String>, at: Spot, play: Boolean) {
        files = fileIds
        start(at, play)
    }

    private fun start(at: Spot, play: Boolean) {
        goesTo(at)
        player.setMediaItems(files.map { MediaItem.fromUri(addressOf(it)) }, at.partIndex, at.offsetMs - aheadMs)
        player.playWhenReady = play
        player.prepare()
        boostOrNot()
    }

    override fun play() = player.play()
    override fun pause() = player.pause()

    private fun leavesPastGuess(to: Spot) =
        to.partIndex == player.currentMediaItemIndex && lengthToldOf(to.partIndex) != null && isPastGuess()

    override fun canSeek(to: Spot) =
        !leavesPastGuess(to) || lengths.canReadUpTo(files[to.partIndex]) || !doubts(to)

    override fun seek(to: Spot) {
        if (!canSeek(to)) return cantFind(to)
        if (leavesPastGuess(to) && lengths.canReadUpTo(files[to.partIndex])) return readUpTo(to)
        unevenAt(to.partIndex)?.let { return seekIn(it, to) }
        goesTo(to)
        player.seekTo(to.partIndex, to.offsetMs - aheadMs)
    }

    /**
     * What ExoPlayer has read ahead goes by the times since the last seek. So a place in that is exactly there, and
     * another one would only seem to be in it: then the file is opened anew.
     */
    private fun seekIn(uneven: Uneven, to: Spot) {
        val isHere = to.partIndex == player.currentMediaItemIndex
        val readAhead = player.currentPosition..player.bufferedPosition
        val exact = to.offsetMs - (placeMs() - player.currentPosition)
        when {
            isHere && exact in readAhead -> {
                target = to
                sounded = false
                player.seekTo(to.partIndex, exact)
            }
            isHere && uneven.timeOf(to.offsetMs) !in readAhead -> {
                goesTo(to)
                player.seekTo(to.partIndex, to.offsetMs - aheadMs)
            }
            else -> start(to, player.playWhenReady)
        }
    }

    private fun goesTo(to: Spot) {
        target = to
        sounded = false
        aheadIn = to.partIndex
        aheadMs = unevenAt(to.partIndex)?.let { to.offsetMs - it.timeOf(to.offsetMs) } ?: 0
    }

    // ---- places past a guessed length

    private fun readUpTo(to: Spot) {
        lengths.wrong(files[to.partIndex])
        start(to, player.playWhenReady)
    }

    /** To [Playback] it is a file without seeking: it stops, and the place stays. */
    private fun cantFind(place: Spot) {
        listener?.opened(place.partIndex, null, canSeek = false)
    }

    /** True when the file ended without a sound, as [target] isn't in it. That is not an end that was heard. */
    private fun wasNotThere(): Boolean {
        val file = files[target.partIndex]
        if (sounded) return false
        val instead = lengths.insteadOf(file, target.offsetMs)
        when {
            instead != null -> start(Spot(target.partIndex, instead), player.playWhenReady)
            lengths.isWrong(file) && lengths.realOf(file) == null -> cantFind(target)
            else -> return false
        }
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

    override fun setEffects(skipSilence: Boolean, volumeBoost: Boolean, calmLoud: Boolean) {
        calm.on = calmLoud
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
        if (!sounded && at == target.partIndex && length != null && doubts(target)) {
            return if (lengths.canReadUpTo(files[at])) readUpTo(target) else cantFind(target)
        }
        listener?.opened(at, length, player.isCurrentMediaItemSeekable)
    }

    override fun onTimelineChanged(timeline: Timeline, reason: Int) = maybeOpened()

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) aheadMs = 0 // from its start
        if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO && !wasNotThere()) listener?.passedInto(player.currentMediaItemIndex)
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        maybeOpened()
        // What was just opened may have sent it elsewhere.
        if (player.playbackState == Player.STATE_ENDED && player.mediaItemCount > 0 && !wasNotThere()) listener?.ended()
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
