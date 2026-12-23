package io.github.vshti.bard.place

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MIN = 60_000L
private const val HOUR = 60 * MIN

private fun files(vararg minutes: Pair<String, Int>) = minutes.map { (id, m) -> Part(id, m * MIN) }

private val HOURS = files("f1" to 60, "f2" to 60, "f3" to 60)

private fun read(parts: List<Part> = HOURS) = BookParts(parts, read = true)

private fun guessed(parts: List<Part> = HOURS) = BookParts(parts, read = false)

private data class At(
    override val bookPositionMs: Long,
    override val partFileId: String? = null,
    override val partOffsetMs: Long? = null,
) : Place

/** The time in the book is on purpose any time: it must not matter while the file is known. */
private fun at(file: String, min: Double, book: Double = 0.0) =
    At((book * MIN).toLong(), file, (min * MIN).toLong())

private fun ms(file: String, offsetMs: Long) = At(0, file, offsetMs)

class PlaceTest {
    @Test fun theFileDecidesWhereverItIsInTheBook() {
        assertEquals(Found(2, 10 * MIN, gone = false), findPlace(at("f3", 10.0, 70.0), HOURS))
        assertEquals(Found(1, 10 * MIN, gone = false), findPlace(at("f3", 10.0, 70.0), HOURS.drop(1)))
    }

    @Test fun anOffsetPastTheStoredLengthIsKept() {
        assertEquals(Found(0, 75 * MIN, gone = false), findPlace(at("f1", 75.0), HOURS))
    }

    @Test fun aNegativeOffsetIsTheStartOfTheFile() {
        assertEquals(Found(1, 0, gone = false), findPlace(ms("f2", -5), HOURS))
    }

    @Test fun aGoneOrUnknownFileIsFoundByTheTimeInTheBook() {
        // A border belongs to the later file, the end to the last one.
        val expected = mapOf(
            0 to Found(0, 0, gone = true),
            59 to Found(0, 59 * MIN, gone = true),
            60 to Found(1, 0, gone = true),
            61 to Found(1, MIN, gone = true),
            130 to Found(2, 10 * MIN, gone = true),
            180 to Found(2, HOUR, gone = true),
            500 to Found(2, HOUR, gone = true),
        )
        for ((min, found) in expected) {
            assertEquals("$min", found, findPlace(at("old", 5.0, min.toDouble()), HOURS))
            assertEquals("$min", found, findPlace(At(min * MIN), HOURS))
        }
        assertEquals(Found(0, 0, gone = true), findPlace(At(-5, "old", 0), HOURS))
    }

    @Test fun anEmptyListOfFilesHasOnlyItsStart() {
        assertEquals(Found(0, 0, gone = true), findPlace(at("old", 5.0, 10.0), emptyList()))
        assertEquals(Found(0, 0, gone = true), findPlace(at("", 0.0), emptyList()))
        assertEquals(0L, bookMsAt(0, 5 * MIN, emptyList()))
        assertTrue(samePlace(at("f1", 1.0), at("f1", 1.5), read(emptyList())))
        assertFalse(samePlace(at("f1", 59.8), at("f2", 0.2), read(emptyList())))
        assertFalse(samePlace(at("", 0.0), at("f1", 0.0), read(emptyList())))
    }

    @Test fun lengthsUnknownOrZero() {
        val unknown = files("f1" to 0, "f2" to 0)
        assertEquals(Found(1, 5 * MIN, gone = false), findPlace(at("f2", 5.0, 5.0), unknown))
        assertEquals(Found(1, 0, gone = true), findPlace(at("old", 5.0, 5.0), unknown))
        assertEquals(0L, bookMsAt(1, 5 * MIN, unknown))
        assertFalse(samePlace(ms("f1", 0), ms("f2", 0), guessed(unknown)))
        // Lengths of 0 that count as read: an offset well past them shows they are wrong.
        assertFalse(samePlace(ms("f1", 30_001), ms("f2", 0), read(unknown)))
    }

    @Test fun aBookThatWasOnlyMarkedIsAtItsStart() {
        assertEquals(Found(0, 0, gone = false), findPlace(at("", 0.0), HOURS))
    }

    @Test fun anEmptyFileWithATimeInTheBookIsNotTheStart() {
        assertEquals(Found(1, 10 * MIN, gone = true), findPlace(at("", 0.0, 70.0), HOURS))
    }

    @Test fun aFileThatIsThereTwiceIsTheOneNearestToTheTimeInTheBook() {
        val twice = files("f1" to 60, "f2" to 60, "f1" to 60)
        assertEquals(0, findPlace(at("f1", 10.0, 10.0), twice).partIndex)
        assertEquals(2, findPlace(at("f1", 10.0, 130.0), twice).partIndex)
        // As far from both: the first.
        assertEquals(0, findPlace(at("f1", 10.0, 70.0), twice).partIndex)
    }

    @Test fun theTimeInTheBookStaysInsideTheFile() {
        assertEquals(70 * MIN, bookMsAt(1, 10 * MIN, HOURS))
        assertEquals(HOUR - 1, bookMsAt(0, 75 * MIN, HOURS))
        // The last file may be at its end.
        assertEquals(180 * MIN, bookMsAt(2, 75 * MIN, HOURS))
        assertEquals(HOUR, bookMsAt(1, -5, HOURS))
        assertEquals(0L, bookMsAt(3, MIN, HOURS))
        assertEquals(0L, bookMsAt(-1, MIN, HOURS))
    }

    // The comparison table of the place-by-file design.

    @Test fun sameFileThirtySecondsOrLessApartIsTheSamePlace() {
        assertTrue(samePlace(ms("f2", 600_000), ms("f2", 630_000)))
        assertTrue(samePlace(ms("f2", 630_000), ms("f2", 600_000), read()))
        assertTrue(samePlace(at("f2", 10.0, 70.0), at("f2", 10.5, 130.0)))
        assertTrue(samePlace(at("gone", 10.0), at("gone", 10.5), read()))
    }

    @Test fun sameFileFurtherApartIsNot() {
        assertFalse(samePlace(ms("f2", 600_000), ms("f2", 630_001)))
        assertFalse(samePlace(ms("f2", 600_000), ms("f2", 630_001), read()))
    }

    @Test fun differentFilesAreTheSamePlaceOnlyAtTheirBorderWithReadLengths() {
        val (end, start) = ms("f1", HOUR - 15_000) to ms("f2", 15_000)
        assertTrue(samePlace(end, start, read()))
        assertTrue(samePlace(start, end, read()))
        assertFalse(samePlace(end, ms("f2", 15_001), read()))
        assertFalse(samePlace(at("f1", 59.0), at("f2", 0.2), read()))
    }

    @Test fun differentFilesWithAGuessedUnknownOrGoneFileAreNot() {
        val (end, start) = at("f1", 59.8) to at("f2", 0.2)
        assertFalse(samePlace(end, start, guessed()))
        assertFalse(samePlace(end, start))
        assertFalse(samePlace(end, at("gone", 0.2), read()))
        assertFalse(samePlace(at("gone", 59.8), start, read()))
    }

    @Test fun twoFilesAtOneTimeInTheBookAreTwoPlaces() {
        assertFalse(samePlace(at("f2", 10.0, 130.0), at("f3", 10.0, 130.0), read()))
    }

    @Test fun anOffsetWellPastItsFileMeansThatLengthIsWrong() {
        assertTrue(samePlace(at("f1", 60.4), at("f2", 0.2), read()))
        assertTrue(samePlace(ms("f1", HOUR + 30_000), ms("f2", 30_000), read()))
        assertFalse(samePlace(ms("f1", HOUR + 30_001), ms("f2", 0), read()))
        assertFalse(samePlace(at("f1", 75.0), at("f2", 15.0), read()))
    }

    @Test fun timePastTheEndOfAFileIsNotTimeInTheNext() {
        assertFalse(samePlace(ms("f1", HOUR + 30_000), ms("f2", 30_001), read()))
    }

    @Test fun aFileThatIsInTheBookTwiceMakesTwoPlaces() {
        val twice = read(files("f1" to 60, "f2" to 60, "f1" to 60))
        val (first, second) = at("f1", 10.0, 10.0) to at("f1", 10.0, 130.0)
        assertFalse(samePlace(first, second, twice))
        assertTrue(samePlace(second, second.copy(), twice))
    }

    @Test fun theStartOfABookThatWasOnlyMarkedIsTheStartOfItsFirstFile() {
        assertTrue(samePlace(at("", 0.0), at("f1", 0.5), read()))
        assertFalse(samePlace(at("", 0.0), at("f2", 0.5), read()))
        assertTrue(samePlace(at("", 0.0), at("", 0.0)))
        // First file not known.
        assertFalse(samePlace(at("", 0.0), at("f1", 0.0)))
    }

    @Test fun anIncompletePlaceIsNeverTheSame() {
        assertFalse(samePlace(at("", 0.0, 10.0), at("", 0.0, 100.0), read()))
        assertFalse(samePlace(At(5), at("f1", 0.0), read()))
        assertFalse(samePlace(At(10 * MIN, "f1"), At(20 * MIN, "f1"), read()))
        assertFalse(samePlace(At(5, partOffsetMs = 0), At(5, partOffsetMs = 0), read()))
    }
}
