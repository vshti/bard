package io.github.vshti.bard.bridge

import android.view.KeyEvent

/**
 * The volume keys while the page takes them: e-readers send their page buttons as such. A press is one page.
 * For as long as it is held the page hears of it again and again, and goes on at a pace that its screen can follow.
 */
class PageKeys {
    /** The page wants them. */
    @Volatile var on = false
    /** [hold]: null for the press, [HOLD_ON] while it is held, [HOLD_OVER] when that ends. */
    var turn: ((by: Int, hold: String?) -> Unit)? = null

    /** Went down while [on]: the rest of the press is taken as well, or it would end as one for the volume. */
    private val held = mutableSetOf<Int>()

    /** Of these the page heard that they are held. */
    private val told = mutableSetOf<Int>()

    /** True when the key is not to do anything else. */
    fun take(code: Int, action: Int, repeat: Int): Boolean {
        val by = when (code) {
            KeyEvent.KEYCODE_VOLUME_DOWN -> 1
            KeyEvent.KEYCODE_VOLUME_UP -> -1
            else -> return false
        }
        if (action == KeyEvent.ACTION_UP) {
            if (told.remove(code)) turn?.invoke(by, HOLD_OVER)
            return held.remove(code)
        }
        if (action != KeyEvent.ACTION_DOWN) return false
        if (repeat > 0) {
            if (code !in held) return false
            if (on && repeat % REPEATS == 0) {
                told += code
                turn?.invoke(by, HOLD_ON)
            }
            return true
        }
        if (!on) return false.also { held -= code }
        held += code
        turn?.invoke(by, null)
        return true
    }
}

const val HOLD_ON = "on"
const val HOLD_OVER = "over"

/** Android repeats a held key 20 times a second, after half a second: the page needs no more than some of them. */
private const val REPEATS = 3

/** Of the one screen that Bard has. */
val pageKeys = PageKeys()
