package io.github.vshti.bard.play

import io.github.vshti.bard.drive.OutOfRange
import io.github.vshti.bard.drive.SignInNeeded
import java.io.EOFException
import java.io.FileNotFoundException
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TroubleTest {
    /** As ExoPlayer hands it on. */
    private fun wrapped(cause: Throwable) = Exception("Source error", RuntimeException(cause))

    @Test fun theCauseSaysWhatIsWrong() {
        assertEquals(Trouble.SignInNeeded, troubleOf(wrapped(SignInNeeded())))
        assertEquals(Trouble.FileChanged, troubleOf(wrapped(IOException("Drive answered with another range"))))
        assertEquals(Trouble.NoConnection, troubleOf(wrapped(IOException("no answer from Drive"))))
        assertEquals(Trouble.NoConnection, troubleOf(wrapped(EOFException())))
        assertEquals(Trouble.CantPlay, troubleOf(wrapped(FileNotFoundException())))
        assertEquals(Trouble.CantPlay, troubleOf(wrapped(OutOfRange())))
        assertEquals(Trouble.CantPlay, troubleOf(wrapped(IllegalStateException())))
    }

    @Test fun causesInACircleEnd() {
        val a = Exception()
        a.initCause(Exception(a))
        assertEquals(Trouble.CantPlay, troubleOf(a))
    }

    @Test fun aMissingConnectionIsTriedForEverWithGrowingPauses() {
        val waits = (1..6).map { waitBeforeRetry(IOException("no answer from Drive"), it) }
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 10_000L, 10_000L), waits)
        assertEquals(10_000L, waitBeforeRetry(IOException(), Int.MAX_VALUE))
    }

    @Test fun whatWaitingCannotMendIsNotTriedAgain() {
        for (error in listOf(SignInNeeded(), IOException("Drive answered with another range"), FileNotFoundException(), OutOfRange())) {
            assertNull(waitBeforeRetry(wrapped(error), 1))
        }
    }
}
