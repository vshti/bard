package io.github.vshti.bard.listen

import java.io.IOException
import java.io.PipedInputStream
import java.io.PipedOutputStream
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val RATE = 8_000

class PiecesTest {
    private fun loud(seconds: Double) = FloatArray((seconds * RATE).toInt()) { if (it % 2 == 0) 0.5f else -0.5f }
    /** As a decoder gives it, a little at a time. */
    private fun Pieces.hear(sound: FloatArray, fromMs: Double = 0.0) {
        for (at in sound.indices step 1000) {
            val some = sound.copyOfRange(at, minOf(at + 1000, sound.size))
            add(some, some.size, fromMs + at * 1000.0 / RATE)
        }
    }

    @Test fun `ends a piece where it is quiet, and loses nothing`() {
        val sound = loud(40.0)
        sound.fill(0f, 22 * RATE, 22 * RATE + RATE / 2)
        val pieces = Pieces(RATE, 0)
        pieces.hear(sound)
        val first = pieces.next(false)!!
        assertEquals(22_250.0, first.toMs.toDouble(), 200.0)
        assertNull(pieces.next(false))
        val rest = pieces.next(true)!!
        assertEquals(first.toMs, rest.fromMs)
        assertEquals(40_000, rest.toMs)
        assertEquals(sound.size, first.samples.size + rest.samples.size)
        assertNull(pieces.next(true))
    }

    @Test fun `begins at the moment that was asked for, and fills a gap with silence`() {
        val pieces = Pieces(RATE, 5_000)
        pieces.hear(loud(2.0), 4_000.0)
        pieces.hear(loud(1.0), 8_000.0)
        val piece = pieces.next(true)!!
        assertEquals(5_000, piece.fromMs)
        assertEquals(9_000, piece.toMs)
        assertEquals(0f, piece.samples[2 * RATE])
        assertEquals(0.5f, piece.samples[3 * RATE])
    }

    @Test fun `puts the parts of words together`() {
        val words = wordsOf(arrayOf("▁The", " ta", "ble", ",", " "), floatArrayOf(0.08f, 0.4f, 0.56f, 0.6f, 0.9f))
        assertEquals(listOf(Word(80, "The"), Word(400, "table,")), words)
    }

    @Test fun `hears a stretch without words once more`() {
        val heard = mutableListOf<Int>()
        val words = withoutHoles(FloatArray(10 * RATE), RATE) { samples ->
            heard += samples.size
            if (heard.size == 1) listOf(Word(6_000, "late"), Word(7_000, "r"), Word(9_000, "on")) else listOf(Word(1_000, "first"), Word(6_000, "late"))
        }
        assertEquals(listOf("first", "late", "r", "on"), words.map { it.text })
        assertEquals(listOf(10 * RATE, 6 * RATE + RATE / 2), heard)
    }

    @Test fun `the two ends understand each other, until one is gone`() {
        val (sound, heard) = PipedInputStream(1 shl 16) to PipedInputStream(1 shl 16)
        val line = Line(PipedOutputStream(sound), heard)
        val out = PipedOutputStream(heard)
        val other = thread {
            out.use { to -> answer(sound, to) { samples, rate -> if (samples.size == 3) listOf(Word(rate, "é${samples[2]}")) else throw IOException() } }
        }
        assertTrue(line.isReady())
        repeat(2) { assertEquals(listOf(Word(RATE, "é0.25")), line.hear(Piece(0, RATE, floatArrayOf(0f, 1f, 0.25f)))) }
        assertTrue(runCatching { line.hear(Piece(0, RATE, FloatArray(4))) }.exceptionOrNull() is IOException)
        other.join()
    }
}
