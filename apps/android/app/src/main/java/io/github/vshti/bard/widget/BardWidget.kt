package io.github.vshti.bard.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import io.github.vshti.bard.drive.isSignedOut
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.play.sharedPainter
import io.github.vshti.bard.play.sharedPlayback
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Android may end the process as soon as [work] is done, and not before that. It must end within ten seconds. */
private fun BroadcastReceiver.whileAwake(work: suspend () -> Unit) {
    val pending: BroadcastReceiver.PendingResult? = goAsync()
    MainScope().launch {
        try {
            work()
        } finally {
            pending?.finish()
        }
    }
}

/** The home screen widget, as Android sees it. It is drawn by [WidgetPainter]. */
class BardWidget : AppWidgetProvider() {
    /** A new one, a phone that has started, or a new version of Bard. */
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = draw(context)

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) = draw(context)

    private fun draw(context: Context) = whileAwake {
        withTimeoutOrNull(WORK_MS) {
            sharedKeep(context).read().await()
            sharedPainter(context).redrawn()
        }
    }

    override fun onDeleted(context: Context, ids: IntArray) = stylesOf(context).forget(ids)
}

/**
 * The buttons of the widget that need no sound to start, so also no service: with Bard closed they move the place, or
 * find that nothing plays. Play itself goes to `PlayKeys`.
 */
class WidgetKeys : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = whileAwake {
        pressed(
            sharedKeep(context), sharedPlayback(context), { isSignedOut(context) },
            act = {
                when (intent.action) {
                    BACK -> it.back()
                    FORWARD -> it.forward()
                    PAUSE -> it.pause()
                }
            },
            redraw = sharedPainter(context)::redrawn,
        )
    }

    companion object {
        const val BACK = "io.github.vshti.bard.widget.BACK"
        const val FORWARD = "io.github.vshti.bard.widget.FORWARD"
        const val PAUSE = "io.github.vshti.bard.widget.PAUSE"
    }
}
