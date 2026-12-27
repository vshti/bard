package io.github.vshti.bard.play

import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.NOON
import io.github.vshti.bard.keep.Sleep
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val G = 9.81

class ShakeTest {
    /** How often [Shakes] says so in [ms] of what [at] gives, in g by the seconds, 50 times a second as from the sensor. */
    private fun shakes(ms: Long, everyMs: Int = 20, at: (Double) -> Triple<Double, Double, Double>): Int {
        val shakes = Shakes()
        return (0L..ms step everyMs.toLong()).count { t ->
            val (x, y, z) = at(t / 1000.0)
            shakes.feel((x * G).toFloat(), (y * G).toFloat(), (z * G).toFloat(), t)
        }
    }
    private fun wave(hz: Double, t: Double) = sin(2 * PI * hz * t)

    @Test fun aPhoneAtRestIsNotShaken() {
        assertEquals(0, shakes(10_000) { Triple(0.0, 0.0, 1.0) })
    }

    @Test fun norInAPocketThatWalksOrRuns() {
        assertEquals(0, shakes(60_000) { t -> Triple(0.0, 1 + 0.8 * max(0.0, wave(2.0, t)), 0.0) })
        for (everyMs in listOf(5, 20)) {
            assertEquals(0, shakes(60_000, everyMs) { t -> Triple(0.0, 1 + 2 * max(0.0, wave(3.0, t)), 0.0) })
        }
    }

    @Test fun norWhenItFallsOnTheBed() {
        assertEquals(0, shakes(3_000) { t -> Triple(0.0, 0.0, if (t in 1.0..1.05 || t in 1.2..1.24) 6.0 else 1.0) })
    }

    @Test fun aShakeIsOne() {
        for (everyMs in listOf(5, 20)) {
            assertEquals(1, shakes(1_800, everyMs) { t -> Triple(3.2 * wave(5.0, t), 0.0, 1.0) })
        }
    }

    @Test fun anotherOneAfterTwoSecondsCounts() {
        val twice = { t: Double -> Triple(if (t < 1 || t in 3.0..4.0) 3.2 * wave(5.0, t) else 0.0, 0.0, 1.0) }
        assertEquals(2, shakes(5_000, at = twice))
    }

    @Test fun tenMinutesMore() {
        assertNull(extended(null, NOON, 3 * MIN))
        assertEquals(Sleep.Minutes(NOON + 15 * MIN), extended(Sleep.Minutes(NOON + 5 * MIN), NOON, null))
        assertEquals(Sleep.Minutes(NOON + 13 * MIN), extended(Sleep.EndOfChapter, NOON, 3 * MIN))
        assertEquals(Sleep.Minutes(NOON + 10 * MIN), extended(Sleep.EndOfChapter, NOON, null))
    }
}
