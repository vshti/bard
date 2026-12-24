package io.github.vshti.bard.drive

import android.content.Context

/** Where Drive is, and the only address a token goes to. */
const val DRIVE_BASE = "https://www.googleapis.com"

/** Who gives out the tokens. */
fun googleOf(app: Context): Google = PlayServices(app)
