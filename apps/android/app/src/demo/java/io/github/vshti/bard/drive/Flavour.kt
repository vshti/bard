package io.github.vshti.bard.drive

import android.content.Context

/**
 * The fake Drive on the PC that runs the emulator (`pnpm -C apps/web fake-drive`), and the only address a
 * token goes to.
 */
const val DRIVE_BASE = "http://10.0.2.2:5190"

/** `emulator-check.mjs` has some new versions there. */
const val UPDATES = "http://10.0.2.2:5191"

/** The fake Drive allows everything at once, and gives made-up tokens to who comes back from there. */
const val GOOGLE_SIGN_IN = "$DRIVE_BASE/o/oauth2/v2/auth"
const val GOOGLE_TOKEN = "$DRIVE_BASE/token"

/** A made-up token, as if somebody had signed in before Bard took keys of their own. */
@Suppress("UNUSED_PARAMETER")
fun oldGoogleOf(app: Context): Google = object : Google {
    override suspend fun authorize(adds: Boolean) = Grant("demo-token", if (adds) SCOPES + ADD_SCOPE else SCOPES, needsUi = false)

    override suspend fun clear(token: String) = Unit
}
