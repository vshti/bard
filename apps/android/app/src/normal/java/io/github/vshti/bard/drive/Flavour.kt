package io.github.vshti.bard.drive

import android.content.Context

/** Where Drive is, and the only address a token goes to. */
const val DRIVE_BASE = "https://www.googleapis.com"

/** Where new versions of Bard are. */
const val UPDATES = "https://github.com/vshti/bard/releases"

/** Google's page for the sign-in, which the browser opens. */
const val GOOGLE_SIGN_IN = "https://accounts.google.com/o/oauth2/v2/auth"

/** The only address that the listener's own key goes to. */
const val GOOGLE_TOKEN = "https://oauth2.googleapis.com/token"

/** Who gives tokens to those who signed in before Bard took keys of their own. */
fun oldGoogleOf(app: Context): Google = PlayServices(app)
