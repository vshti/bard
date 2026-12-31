package io.github.vshti.bard.drive

import android.content.Context
import com.google.android.gms.auth.api.identity.AuthorizationResult

/**
 * The fake Drive on the PC that runs the emulator (`pnpm -C apps/web fake-drive`), and the only address a
 * token goes to.
 */
const val DRIVE_BASE = "http://10.0.2.2:5190"

/** `emulator-check.mjs` has some new versions there. */
const val UPDATES = "http://10.0.2.2:5191"

/** A made-up token: the demo app never asks Google for one. */
@Suppress("UNUSED_PARAMETER")
fun googleOf(app: Context): Google = object : Google {
    override suspend fun authorize(adds: Boolean) = Grant("demo-token", if (adds) SCOPES + ADD_SCOPE else SCOPES, needsUi = false)

    override suspend fun clear(token: String) = Unit
}

/** Null: the sign-in is granted without asking anybody. */
@Suppress("UNUSED_PARAMETER")
suspend fun askForAccess(context: Context, adds: Boolean): AuthorizationResult? = null
