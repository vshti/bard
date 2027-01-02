package io.github.vshti.bard.listen

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.Base64
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** A tar.bz2 with a README.md and the five files of the model, tiny, and with runs of every kind in them. */
private val PACKED: ByteArray = Base64.getDecoder().decode(
    "QlpoOTFBWSZTWfO1PrgABDn/////////////////////////////////////////////0APhLAAAz3rwyk1BQ0ZPU9QeoADR5TE0A0DZQAAaGh" +
    "po0xqYj0mhoDQNAAAAZDQGgGmjQaGmIwTQBpoA0AaZAAADQ0GkjQmkymgzUAAAyAaNAAPU0xM1B6JkMhpoZAyNMnpNGgAA0NNGgDTQNMmmQGTI" +
    "aZGQGTQAGRkNAAAAAlPSklPSgAAAAAAAAAAAAAAAaAAANAAAAAAAAAAAAAAAAAAAAAASYACYAAmAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" +
    "AAByNAaAmm0AAAEwAAAAACZGmAAAAARgAAGkwBMAJgABMAACYAmBMAAAAACga0OQyhhmzsCxBohBXrMekNwJIFHQzaNGijurSCvALNUGCxWoCs" +
    "cAUAFsATTAAYNvVAAr0KyFZAUcEkpBWgGnICSUhvUChYKkinqECoUiorqkwqdUqtWq9YrNaca3XGLKuuTm6V51r7oDDA2FxBhEKrHZLK7Waz2i" +
    "02p3ZtLWuAvdwNsRbscCvBsAIJF/eXx7w56sQInU1tDFiGKNyXr0bmgCUF3TSRMRzHWHvioK/KX0EgggkdcqYEZRM5kjmTdQFWDs7sr/gMDgmd" +
    "ceHnBoPmIwlUUr+FRGGNXrA+LH1uwi19QyYsqS/P7XCwEDBYbDtoPEQi4FrAAEABBIgUJRBJUBSglKVgz9ZnRdGmMRQKiYNAwAVWi66WaVRvyo" +
    "ijSqgtXNVKWpKJgmooFpBVRpGmm5CLVpRGMFVFskFMCRQG5iIoLGopQiK0tCtSKSlvtzYEUpWlEFFW9Iql6VBhKCCjS0IjUhBBqzBEaaS5itKg" +
    "qtN+RBb0JSueyU0orS0iJehEFRbSo1cwL0slkkINKIlKqtNKqKoRgO3ZsVarBRSC0X5UBFaVaRRWhVVRBRjEpEWlRvLItKxkkBEjBBRKiyCSEF" +
    "FVGhFEIkTAYjckUFaFRW5ohWFMS0iqoqLJGMppFaFpRBFURQaFEaEkLrQFpVVFVEUKKukaFpBRq6EWlpukVoWlFAvNmw1SlKDSNItIqKKXMBFu" +
    "aloSqCrSiyKYDVF5qqiEas1JdYqlCJgkI0L3l+bZUN3ZmaQRLK6pBkBCpDMmBJCHQCplsM0bGgOtancBNqRh0wS5NlU2VZdq02qheuI7A5wGwB" +
    "EEwJrqTWSSuXqoJaBEKJ5gEziEQHgFCD5ACFyoABBgwT4JgQgeTCr6/P8BAwUHLwoSGh4iJiouMjY4LH/mQkZKTlJWW3JgdmZqbnJ2en6ChoqO" +
    "kpaanqKmqq6ytrq+wsbKztLW2t7i5uk27YLy9vr/AwcLDxMXGx8jFxsfIycrLzM3/Z2foaOlp//U1dbX2Nna227cVN3e3+Dh4uPk5ebn6Onq6+" +
    "wKAA9o33fn9fugWkAW0I/mw/v+of+LuSKcKEh52p9cAA=="
)
private const val UNPACKED = "ce2e968a7fe2d7a4db78b3fc047e51d1acd1df56f0f6cd41cc0a239e10d7737d"

private fun sumOf(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

class ModelTest {
    @get:Rule val folder = TemporaryFolder()
    private var free = 1_000_000_000L
    private val asked = mutableListOf<Long>()
    private var answer: (from: Long) -> Pair<InputStream, Boolean> = { PACKED.inputStream(it.toInt(), PACKED.size - it.toInt()) to true }
    private fun model(sum: String = sumOf(PACKED)) =
        Model(folder.root, Parcel("https://example.org/model", PACKED.size.toLong(), sum, 5_000), { free }) { _, from -> asked += from; answer(from) }
    private suspend fun why(model: Model): Trouble? = try { model.load {}; null } catch (e: NotHeard) { e.why }

    @Test fun `unpacks bzip2`() = assertEquals(UNPACKED, sumOf(Bz2(PACKED.inputStream()).readBytes()))

    @Test fun `what is cut off or no bzip2 is said so`() {
        for (bad in listOf(PACKED.copyOf(PACKED.size / 2), "BZh9 no, this is not".encodeToByteArray())) {
            assertTrue(runCatching { Bz2(bad.inputStream()).readBytes() }.exceptionOrNull() is IOException)
        }
    }

    @Test fun `has the files that are needed, and only those`() = runTest {
        val model = model()
        assertFalse(model.isHere)
        val parts = mutableListOf<Double>()
        model.load { parts += it }
        assertTrue(model.isHere)
        assertEquals(1.0, parts.last(), 0.0)
        assertFalse(File(model.folder, "README.md").exists())
        assertArrayEquals("x".encodeToByteArray(), File(model.folder, JOINER).readBytes())
        assertEquals(listOf(model.folder), folder.root.listFiles()!!.toList())
        model.load {}
        assertEquals(1, asked.size)
        model.remove()
        assertFalse(model.isHere)
    }

    @Test fun `goes on where it was cut off`() = runTest {
        answer = { PACKED.inputStream(it.toInt(), 200) to true }
        assertEquals(Trouble.Offline, why(model()))
        answer = { PACKED.inputStream(it.toInt(), PACKED.size - it.toInt()) to true }
        assertEquals(null, why(model()))
        assertEquals(listOf(0L, 200L), asked)
    }

    @Test fun `what came of it goes once nobody wants it`() = runTest {
        val model = model()
        answer = { PACKED.inputStream(it.toInt(), 200) to true }
        why(model)
        model.giveUp()
        assertEquals(0, folder.root.listFiles()!!.size)
    }

    @Test fun `begins again where all of it comes`() = runTest {
        answer = { PACKED.inputStream(0, 200) to true }
        why(model())
        answer = { PACKED.inputStream() to false }
        assertEquals(null, why(model()))
    }

    @Test fun `another file is not taken`() = runTest {
        assertEquals(Trouble.Failed, why(model(sum = "0".repeat(64))))
        assertEquals(0, folder.root.listFiles()!!.size)
        answer = { throw IOException() }
        assertEquals(Trouble.Offline, why(model()))
        free = 1_000
        assertEquals(Trouble.Full, why(model()))
    }

    /** By hand, with the real one: -Pbard.model=<the .tar.bz2> */
    @Test fun `unpacks the real one`() = runTest {
        val real = System.getProperty("bard.model")?.let(::File) ?: return@runTest
        free = Long.MAX_VALUE
        val began = System.nanoTime()
        val model = Model(folder.root, PARAKEET, { free }) { _, _ -> real.inputStream() to true }
        model.load {}
        println("unpacked in ${(System.nanoTime() - began) / 1_000_000} ms, ${model.folder.walk().filter { it.isFile }.map { it.name + " " + it.length() }.toList()}")
        val sum = MessageDigest.getInstance("SHA-256")
        File(model.folder, "encoder.int8.weights").inputStream().use { from -> val b = ByteArray(1 shl 20); while (true) { val n = from.read(b); if (n < 0) break; sum.update(b, 0, n) } }
        assertEquals("20ae5418d9d0a91e0ebe711d1c308dc01b63995aa7e46da42ab2b4e53106e98f", sum.digest().joinToString("") { "%02x".format(it) })
    }
}
