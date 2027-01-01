package io.github.vshti.bard.bridge

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.core.net.toUri

/*
 * A web page in the lower part of the screen, over the book: a "partial custom tab". The browser draws it, and Bard sees
 * nothing of it. The names are those of androidx.browser, which Bard doesn't need for these few.
 */
private const val SERVICE = "android.support.customtabs.action.CustomTabsService"
private const val CHROME = "com.android.chrome"
private const val EXTRA = "androidx.browser.customtabs.extra"
private const val LIGHT = 1
private const val DARK = 2

/** Chrome is sure to have such panels; of the others the listener's own, which may fill the screen. */
internal fun browserFor(able: List<String>, own: String?): String? = when {
    CHROME in able -> CHROME
    own in able -> own
    else -> able.firstOrNull()
}

/** The one the listener has chosen. */
private fun ownBrowser(packages: PackageManager): String? {
    val web = Intent(Intent.ACTION_VIEW, "https://".toUri()).addCategory(Intent.CATEGORY_BROWSABLE)
    return packages.resolveActivity(web, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
}

/** To be started for a result, or the browser fills the screen. */
fun panelFor(activity: Activity, url: String, dark: Boolean): Intent {
    require(url.startsWith("https://"))
    val packages = activity.packageManager
    val able = packages.queryIntentServices(Intent(SERVICE), 0).map { it.serviceInfo.packageName }
    return Intent(Intent.ACTION_VIEW, url.toUri())
        .setPackage(browserFor(able, ownBrowser(packages)))
        .putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
        .putExtra("$EXTRA.INITIAL_ACTIVITY_HEIGHT_PX", activity.window.decorView.height * 6 / 10)
        .putExtra("$EXTRA.TOOLBAR_CORNER_RADIUS_DP", 16)
        .putExtra("$EXTRA.COLOR_SCHEME", if (dark) DARK else LIGHT)
}

/** A page over all of Bard, in Bard's own task: coming back to Bard closes it. Without a browser that can, in the browser itself. */
fun tabFor(activity: Activity, url: String): Intent {
    val packages = activity.packageManager
    val able = packages.queryIntentServices(Intent(SERVICE), 0).map { it.serviceInfo.packageName }
    return Intent(Intent.ACTION_VIEW, url.toUri())
        .setPackage(browserFor(able, ownBrowser(packages)))
        .putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
}
