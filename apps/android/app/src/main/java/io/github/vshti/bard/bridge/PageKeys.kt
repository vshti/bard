package io.github.vshti.bard.bridge

import android.view.KeyEvent

/**
 * The volume keys while the page takes them: e-readers send their page buttons as such. One press is one page,
 * however long it is held, as an e-ink screen can't follow more.
 */
class PageKeys {
    /** The page wants them. */
    @Volatile var on = false
    var turn: ((by: Int) -> Unit)? = null

    /** Went down while [on]: the rest of the press is taken as well, or it would end as one for the volume. */
    private val held = mutableSetOf<Int>()

    /** True when the key is not to do anything else. */
    fun take(code: Int, action: Int, repeat: Int): Boolean {
        val by = when (code) {
            KeyEvent.KEYCODE_VOLUME_DOWN -> 1
            KeyEvent.KEYCODE_VOLUME_UP -> -1
            else -> return false
        }
        if (action == KeyEvent.ACTION_UP) return held.remove(code)
        if (action != KeyEvent.ACTION_DOWN) return false
        if (repeat > 0) return code in held
        if (!on) return false.also { held -= code }
        held += code
        turn?.invoke(by)
        return true
    }
}

/** Of the one screen that Bard has. */
val pageKeys = PageKeys()
