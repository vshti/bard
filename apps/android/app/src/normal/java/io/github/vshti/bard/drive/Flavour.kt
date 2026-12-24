package io.github.vshti.bard.drive

import android.content.Context
import com.google.android.gms.auth.api.identity.AuthorizationResult

/** Where Drive is, and the only address a token goes to. */
const val DRIVE_BASE = "https://www.googleapis.com"

/** Who gives out the tokens. */
fun googleOf(app: Context): Google = PlayServices(app)

/** Asks Google for access, for the sign-in. The answer holds Google's own screen when that is needed. */
suspend fun askForAccess(context: Context): AuthorizationResult? =
    withLimit { PlayServices(context).request() }
