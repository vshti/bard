package io.github.vshti.bard.play

import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/**
 * What the session sees of [Playback]: the chapter that plays, as if it were the only file there is. Next
 * and previous, which is what most headsets have, skip by the amounts the listener has set.
 */
@OptIn(UnstableApi::class)
class ChapterPlayer(
    private val playback: Playback,
    private val coverOf: (bookId: String) -> ByteArray?,
    private val textOf: (Trouble) -> String,
    /** The title while the book can't be read from the phone, and only the trouble can be shown. */
    private val appName: String,
) : SimpleBasePlayer(Looper.getMainLooper()), PlaybackListener {
    init {
        playback.add(this)
    }

    private companion object {
        val COMMANDS = Player.Commands.Builder().addAll(
            Player.COMMAND_PLAY_PAUSE, Player.COMMAND_STOP, Player.COMMAND_RELEASE,
            Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM, Player.COMMAND_SEEK_BACK, Player.COMMAND_SEEK_FORWARD,
            Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
            Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
            Player.COMMAND_GET_CURRENT_MEDIA_ITEM, Player.COMMAND_GET_TIMELINE, Player.COMMAND_GET_METADATA,
        ).build()
    }

    override fun changed() = invalidateState()

    override fun getState(): State {
        val state = State.Builder()
            .setAvailableCommands(COMMANDS)
            .setPlayWhenReady(playback.wantsSound, PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
            .setPlaybackParameters(PlaybackParameters(playback.rate.toFloat()))
        playback.settings?.run { state.setSeekBackIncrementMs(maxOf(1, skipBackMs)).setSeekForwardIncrementMs(maxOf(1, skipForwardMs)) }
        val (book, spot) = playback.shown ?: return playback.problem?.let { state.showing(it) }
            ?: state.setPlaybackState(STATE_IDLE).build()

        val chapter = book.shownAt(spot)
        val line = playback.problem?.let(textOf) ?: book.title
        // No id in it: it is handed to other apps.
        val about = MediaMetadata.Builder()
            .setTitle(chapter.title).setArtist(line).setSubtitle(line).setAlbumTitle(book.title)
            .setArtworkData(coverOf(book.id), MediaMetadata.PICTURE_TYPE_FRONT_COVER)
            .setMediaType(MediaMetadata.MEDIA_TYPE_AUDIO_BOOK_CHAPTER)
            .setIsBrowsable(false).setIsPlayable(true)
            .build()
        val item = MediaItemData.Builder(Triple(chapter.book, chapter.title, chapter.startMs))
            .setMediaItem(MediaItem.Builder().setMediaId("chapter").setMediaMetadata(about).build())
            .setMediaMetadata(about)
            .setIsSeekable(true)
            .setDurationUs(if (chapter.lengthMs > 0) chapter.lengthMs * 1_000 else C.TIME_UNSET)
            .build()
        return state
            .setPlaylist(listOf(item))
            .setPlaybackState(
                when {
                    playback.wantsSound -> if (playback.hasSound || playback.isSuspended) STATE_READY else STATE_BUFFERING
                    playback.state == PlayState.Idle -> STATE_IDLE
                    else -> STATE_READY
                },
            )
            .setPlaybackSuppressionReason(
                if (playback.isSuspended) PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS else PLAYBACK_SUPPRESSION_REASON_NONE,
            )
            .setContentPositionMs(
                if (playback.hasSound) PositionSupplier.getExtrapolating(chapter.positionMs, playback.rate.toFloat())
                else PositionSupplier.getConstant(chapter.positionMs),
            )
            .build()
    }

    private fun State.Builder.showing(trouble: Trouble): State {
        val about = MediaMetadata.Builder().setTitle(appName).setArtist(textOf(trouble)).setIsBrowsable(false).setIsPlayable(true).build()
        val item = MediaItemData.Builder("trouble")
            .setMediaItem(MediaItem.Builder().setMediaId("trouble").setMediaMetadata(about).build()).setMediaMetadata(about).build()
        return setPlaylist(listOf(item)).setPlaybackState(STATE_READY).build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> =
        done { if (playWhenReady) playback.session.play() else playback.session.pause() }

    override fun handleStop(): ListenableFuture<*> = done { playback.session.pause() }

    override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> = done {
        when (seekCommand) {
            Player.COMMAND_SEEK_BACK, Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM ->
                playback.session.back()
            Player.COMMAND_SEEK_FORWARD, Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM ->
                playback.session.forward()
            else -> if (positionMs != C.TIME_UNSET) playback.session.seekInChapter(positionMs)
        }
    }

    override fun handleRelease(): ListenableFuture<*> = done { playback.remove(this) }

    private inline fun done(work: () -> Unit): ListenableFuture<*> {
        work()
        return Futures.immediateVoidFuture()
    }
}
