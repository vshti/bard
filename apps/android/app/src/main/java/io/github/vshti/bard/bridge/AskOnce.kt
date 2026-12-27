package io.github.vshti.bard.bridge

import android.Manifest.permission.POST_NOTIFICATIONS
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.edit

/**
 * Whether Bard may show notifications is asked once, at the first Play or download, when it is clear what for. Whatever the
 * answer is, it plays the same, and never asks again.
 */
class AskOnce(
    private val sdk: Int,
    private val isGranted: () -> Boolean,
    private val wasAsked: () -> Boolean,
    private val noteAsked: () -> Unit,
    private val ask: () -> Unit,
) {
    fun onUse() {
        if (sdk < 33 || isGranted() || wasAsked()) return
        noteAsked() // first: rather never than twice
        ask()
    }
}

private const val ASKED = "asked-notifications"

@SuppressLint("InlinedApi") // The permission is of Android 13, and `onUse` does nothing before that.
fun notificationsOnce(activity: Activity): AskOnce {
    val notes = activity.getSharedPreferences("bard-asked", Context.MODE_PRIVATE)
    return AskOnce(
        Build.VERSION.SDK_INT,
        isGranted = { activity.checkSelfPermission(POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED },
        wasAsked = { notes.getBoolean(ASKED, false) },
        noteAsked = { notes.edit(commit = true) { putBoolean(ASKED, true) } },
        ask = { ActivityCompat.requestPermissions(activity, arrayOf(POST_NOTIFICATIONS), 0) },
    )
}
