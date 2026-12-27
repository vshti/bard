package io.github.vshti.bard.books

import org.junit.Assert.assertEquals
import org.junit.Test

class DownloadJobTest {
    @Test fun androidRunsItAsTheListenersOwnTaskWhereItCan() {
        assertEquals(JobRule(userInitiated = false, unmetered = true), jobRule(33, wifiOnly = true))
        assertEquals(JobRule(userInitiated = true, unmetered = false), jobRule(34, wifiOnly = false))
        assertEquals(JobRule(userInitiated = true, unmetered = true), jobRule(37, wifiOnly = true))
        assertEquals(JobRule(userInitiated = false, unmetered = false), jobRule(26, wifiOnly = false))
    }

    /** As the Downloads screen says it, with the same numbers. */
    @Test fun saysHowFarItIs() {
        assertEquals("1.1 GB of 1.2 GB · 91%", progressText(1_100_000_000, 1_200_000_000))
        assertEquals("0 B of 12 MB · 0%", progressText(0, 12_000_000))
        assertEquals("1.5 MB of 800 MB · 0%", progressText(1_500_000, 800_000_000))
        assertEquals("950 B of 950 B · 100%", progressText(950, 950))
        assertEquals("2.5 KB of 2.5 KB · 100%", progressText(2_460, 2_460))
    }

    @Test fun nothingAtAllIsNoReasonToFail() = assertEquals("0 B of 0 B · 0%", progressText(0, 0))
}
