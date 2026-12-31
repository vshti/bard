package io.github.vshti.bard.quick

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.StatusBarManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.annotation.RequiresApi
import io.github.vshti.bard.R
import io.github.vshti.bard.bridge.MainActivity
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.play.PlaybackListener
import io.github.vshti.bard.play.canStartPlaying
import io.github.vshti.bard.play.sharedPainter
import io.github.vshti.bard.play.sharedPlayback
import io.github.vshti.bard.widget.WidgetState
import io.github.vshti.bard.widget.playKey
import io.github.vshti.bard.widget.pressed
import io.github.vshti.bard.widget.widgetState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** What a press on the tile does. */
enum class Press { Play, Pause, Open }

fun pressOf(state: WidgetState?, canPlay: Boolean): Press = when {
    state?.playing == true -> Press.Pause
    state != null && canPlay -> Press.Play
    else -> Press.Open
}

/** Play and Pause in Android's Quick Settings, also with Bard closed. */
class PlayTile : TileService(), PlaybackListener {
    private var scope: CoroutineScope? = null

    /** Somebody looks at it. */
    override fun onStartListening() {
        scope?.cancel()
        scope = MainScope().also {
            sharedPlayback(this).run { remove(this@PlayTile); add(this@PlayTile) }
            it.launch { sharedKeep(this@PlayTile).read().await(); changed() }
        }
    }

    override fun onStopListening() = stop()

    override fun onDestroy() {
        stop()
        super.onDestroy()
    }

    private fun stop() {
        sharedPlayback(this).remove(this)
        scope?.cancel()
        scope = null
    }

    private fun state(): WidgetState? = sharedPlayback(this).let {
        widgetState(it.lastBook, isSignedOut(this), it.wantsSound, it.problem, it.settings)
    }

    override fun changed() {
        val tile = qsTile ?: return
        val state = state()
        tile.state = if (state?.playing == true) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        tile.icon = Icon.createWithResource(this, if (state?.playing == true) R.drawable.ic_widget_pause else R.drawable.ic_widget_play)
        tile.label = state?.book ?: getString(R.string.app_name)
        val does = getString(
            when (pressOf(state, true)) {
                Press.Pause -> R.string.tile_playing
                Press.Play -> R.string.tile_paused
                Press.Open -> R.string.widget_empty_title
            },
        )
        if (Build.VERSION.SDK_INT >= 29) tile.subtitle = does
        tile.contentDescription = listOf(getString(R.string.app_name), tile.label, does).distinct().joinToString(". ")
        tile.updateTile()
    }

    override fun onClick() {
        // Not in `scope`: that ends when the panel is closed, and a press goes on.
        MainScope().launch {
            val keep = sharedKeep(this@PlayTile)
            keep.read().await()
            when (pressOf(state(), canStartPlaying(keep.state, isSignedOut(this@PlayTile)))) {
                Press.Pause -> pressed(
                    keep, sharedPlayback(this@PlayTile), { isSignedOut(this@PlayTile) },
                    act = { it.pause() }, redraw = sharedPainter(this@PlayTile)::redrawn,
                )
                Press.Play -> playKey(this@PlayTile).send()
                Press.Open -> unlockAndRun(::openBard)
            }
        }
    }

    @SuppressLint("StartActivityAndCollapseDeprecated") // the only way before Android 14
    private fun openBard() {
        val intent = Intent(this, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE))
        else @Suppress("DEPRECATION") startActivityAndCollapse(intent)
    }
}

/** Asks Android to put the tile there, which asks the listener. [done] hears whether it is there. */
@RequiresApi(33)
fun askForTile(context: Context, done: (Boolean) -> Unit) {
    context.getSystemService(StatusBarManager::class.java).requestAddTileService(
        ComponentName(context, PlayTile::class.java), context.getString(R.string.tile_name),
        Icon.createWithResource(context, R.drawable.ic_lyre), context.mainExecutor,
    ) { done(it == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED || it == StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED) }
}
