package io.github.vshti.bard.play

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val RATE = 44_100

/** The numbers are those of `calm.test.ts`. */
class CalmTest {
    private fun noise(db: Int, seconds: Int): ShortArray {
        var s = 7L
        val peak = 10.0.pow(db / 20.0) * sqrt(3.0)
        return ShortArray(RATE * seconds) {
            s = (s * 1_103_515_245 + 12_345) % (1L shl 31)
            ((s.toDouble() / (1L shl 30) - 1) * peak * 32_768).roundToInt().coerceIn(-32_768, 32_767).toShort()
        }
    }

    private fun loudness(x: List<Short>) = 10 * log10(x.sumOf { (it / 32_768.0).pow(2) } / x.size)

    /** In both channels, and in pieces, as they come. */
    private fun played(x: ShortArray, on: Boolean = true, calm: Calm = Calm(RATE, 2)): ShortArray {
        val out = ShortArray(x.size)
        for (from in x.indices step 1000) {
            val piece = x.copyOfRange(from, minOf(from + 1000, x.size))
            val input = buffer(piece.size)
            piece.forEach { input.putShort(it).putShort(it) }
            input.flip()
            val got = buffer(piece.size)
            calm.process(input, got, on)
            got.flip()
            assertEquals(4 * piece.size, got.remaining())
            for (i in piece.indices) {
                out[from + i] = got.short
                assertEquals(out[from + i], got.short)
            }
        }
        return out
    }

    private fun buffer(frames: Int) = ByteBuffer.allocateDirect(4 * frames).order(ByteOrder.nativeOrder())

    @Test fun soundAsLoudAsSpeechIsLeftAsItIs() {
        for (db in listOf(-40, -23, -20)) noise(db, 2).let { assertArrayEquals(it, played(it)) }
    }

    @Test fun aLoudSceneComesDown() {
        for ((from, to) in listOf(-12 to -15.3, -8 to -14.7, -5 to -14.2)) {
            assertEquals("$from", to, loudness(played(noise(from, 3)).drop(RATE)), 0.5)
        }
    }

    @Test fun afterItTheSpeechIsItselfAgain() {
        val calm = Calm(RATE, 2)
        played(noise(-8, 2), calm = calm)
        val speech = noise(-22, 8)
        val out = played(speech, calm = calm)
        assertTrue(abs(out[100].toDouble() / speech[100]) < 0.6)
        assertArrayEquals(speech.copyOfRange(7 * RATE, 8 * RATE), out.copyOfRange(7 * RATE, 8 * RATE))
    }

    @Test fun switchedOffItChangesNothing() {
        noise(-6, 1).let { assertArrayEquals(it, played(it, on = false)) }
    }

    @Test fun switchedOffInALoudSceneItGoesBackSoon() {
        val calm = Calm(RATE, 2)
        val loud = noise(-8, 2)
        played(loud, calm = calm)
        val out = played(loud, on = false, calm = calm)
        assertTrue(abs(out[100].toDouble() / loud[100]) < 0.6)
        assertArrayEquals(loud.copyOfRange(RATE, 2 * RATE), out.copyOfRange(RATE, 2 * RATE))
    }
}
