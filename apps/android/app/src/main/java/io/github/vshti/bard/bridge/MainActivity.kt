package io.github.vshti.bard.bridge

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import androidx.core.view.WindowCompat
import com.getcapacitor.BridgeActivity

/** A tap on the widget: Bard opens with its book in the player. */
const val OPEN_PLAYER = "io.github.vshti.bard.OPEN_PLAYER"

/** A tap on the notification of a download: Bard opens with its Downloads screen. */
const val OPEN_DOWNLOADS = "io.github.vshti.bard.OPEN_DOWNLOADS"

/**
 * A Google key that was scanned with the camera, which opens Bard's website, and came from there. Any page can send one:
 * the page shows it, and nothing is kept before the listener says so.
 */
fun setupCodeOf(action: String?, scheme: String?, host: String?, code: String?): String? =
    code?.takeIf { action == Intent.ACTION_VIEW && scheme == "bard" && host == "setup" && Regex("[\\w.-]{1,260}").matches(it) }

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(BardPlugin::class.java)
        // Android brings the screen back, or its task from the list of recent ones: that tap was acted on long ago.
        val again = savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (again) intent.action = Intent.ACTION_MAIN
        // Bard's own colours to the edges of the screen, also before Android 15, and no strip of Android's behind its buttons.
        WindowCompat.enableEdgeToEdge(window)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
        super.onCreate(savedInstanceState)
        // A Boox keeps the colour of the clock and battery that a window starts with, or sets them dark. So they are
        // dark there from the start, after what Capacitor posts for its own setting; the rest is in `barsOver.ts`.
        if (Build.MANUFACTURER.equals("onyx", ignoreCase = true)) {
            Handler(Looper.getMainLooper()).post {
                WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars = true
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean =
        pageKeys.take(event.keyCode, event.action, event.repeatCount) || super.dispatchKeyEvent(event)
}
