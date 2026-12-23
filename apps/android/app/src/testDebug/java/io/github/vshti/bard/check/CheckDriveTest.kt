package io.github.vshti.bard.check

import io.github.vshti.bard.drive.FakeDrive
import io.github.vshti.bard.drive.Reply
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Test

private const val TOKEN = "fake-token-123"

class CheckDriveTest {
    private fun largest() = runBlocking { largestAudio(TOKEN) }

    private fun failure() = assertThrows(CheckFailure::class.java) { largest() }.message

    @Test fun findsTheLargestAudioFileOverAllPages() {
        FakeDrive.start {
            if (it.target.contains("pageToken=")) {
                Reply(200, """{"files":[{"id":"big","name":"Big.M4B","size":"2200000000"},{"id":"c","name":"c.mp3","size":"5"}]}""")
            } else {
                Reply(200, """{"nextPageToken":"a+b","files":[{"id":"a","name":"a.mp3","size":"9"},{"id":"film","name":"film.mp4","size":"9000000000"},{"id":"x","name":"no size.mp3"}]}""")
            }
        }
        val file = largest()
        assertEquals("https://www.googleapis.com/drive/v3/files/big?alt=media", file.url)
        assertEquals(2_200_000_000, file.bytes)
    }

    @Test fun onlyReadsAndKeepsTheTokenInTheHeader() {
        FakeDrive.start { Reply(200, """{"files":[{"id":"a","name":"a.mp3","size":"9"}]}""") }
        largest()
        val request = FakeDrive.requests.single()
        assertEquals("GET", request.method)
        assertEquals("www.googleapis.com", request.host)
        assertEquals("Bearer $TOKEN", request.header("Authorization"))
        assertFalse(request.target.contains(TOKEN))
    }

    @Test fun saysWhichStepFailedAndTheStatus() {
        FakeDrive.start { Reply(403, "owner@example.com") }
        assertEquals("audio list: http 403", failure())
        FakeDrive.start { Reply(200, """{"files":[]}""") }
        assertEquals("audio list: no audio file in this Drive", failure())
        FakeDrive.dropConnections = true
        try {
            assertEquals("audio list: no answer from Drive", failure())
        } finally {
            FakeDrive.dropConnections = false
        }
    }
}
