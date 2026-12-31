package io.github.vshti.bard.drive

import android.content.Context
import com.google.android.gms.auth.api.identity.AuthorizationResult

/** Where Drive is, and the only address a token goes to. */
const val DRIVE_BASE = "https://www.googleapis.com"

/** Where new versions of Bard are. */
const val UPDATES = "https://github.com/vshti/bard/releases"

/** Who gives out the tokens. */
fun googleOf(app: Context): Google = PlayServices(app)

/** Asks Google for access, for the sign-in. The answer holds Google's own screen when that is needed. */
suspend fun askForAccess(context: Context, adds: Boolean): AuthorizationResult? =
    withLimit { PlayServices(context).request(adds) }
