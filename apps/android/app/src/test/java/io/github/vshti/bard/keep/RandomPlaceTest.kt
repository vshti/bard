package io.github.vshti.bard.keep

import java.io.IOException
import java.util.Random
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Test

private class MemoryDisk(private val fate: Fate) : Phones {
    override var full = false
    override var onWritten: () -> Unit = {}
    override var failed = false
        private set
    private var text: String? = null
    override fun open() = object : Disk {
        override fun read() = text
        override fun setAside() = throw AssertionError("nothing here is unreadable")
        override fun dropAside() = Unit
        override fun write(text: String) {
            fate.step()
            failed = full
            if (full) throw IOException("full")
            this@MemoryDisk.text = text
            onWritten()
            fate.step()
        }
    }
}

/**
 * Random stories of a phone: saves, sends, leaving and coming back, kills, lost answers, a full disk,
 * another device, and a clock that is set. [World] says after each return which place must be there.
 * Another range by hand: -Pbard.seeds=first-last.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RandomPlaceTest {
    @Test fun neverLosesAPlaceOrInventsOne() = runTest(timeout = kotlin.time.Duration.INFINITE) {
        val (first, last) = (System.getProperty("bard.seeds") ?: "1-2000").split("-").map { it.toInt() }
        for (seed in first..last) {
            val story = mutableListOf<String>()
            try {
                story(Random(seed.toLong()), story)
            } catch (e: Throwable) {
                throw AssertionError("seed $seed: ${e.message}\n${story.joinToString("\n")}", e)
            }
        }
    }

    private suspend fun TestScope.story(random: Random, story: MutableList<String>) {
        val fate = Fate()
        val disk = MemoryDisk(fate)
        val clock = TestClock { currentTime }
        val drive = MemoryDrive()
        val world = World(disk, drive, clock, fate)
        fun chance(percent: Int) = random.nextInt(100) < percent

        val diskPercent = if (random.nextBoolean()) 4 else 15
        world.aheadMs = random.nextInt(4) * HOUR
        // So that a look can overtake a send, and what a send has read can be old when it arrives.
        drive.answerTakesMs = { if (chance(15)) random.nextInt(100).toLong() else 0 }
        repeat(50) {
            clock.moreMs += random.nextInt(600_000)
            if (chance(5)) clock.dateMs += random.nextInt(8 * HOUR.toInt()) - 4 * HOUR
            if (chance(diskPercent)) disk.full = !disk.full
            world.loseAnswers = chance(15)
            drive.refuse = if (chance(8)) ({ 503 }) else ({ null })
            if (chance(10)) world.phone.google.cached = "old"
            fate.left = if (chance(12)) 1 + random.nextInt(16) else -1

            val (name, act) = if (world.here) onScreen(random, ::chance) else offScreen(random, ::chance)
            story += "$name${if (fate.left > 0) ", ends at ${fate.left}" else ""}${if (disk.full) ", full" else ""}" +
                if (world.loseAnswers) ", answers lost" else ""
            val killed = world.survives(act)
            fate.left = -1
            story += "   -> ${world.last}, screens ${world.screens.record?.number}, drive ${drive.record?.number}${if (killed) ", ended" else ""}"
        }
        disk.full = false
        drive.refuse = { null }
        world.loseAnswers = false
        world.phone.google.cached = drive.token
        if (random.nextBoolean()) world.comeBack()
        world.allArrives()
    }

    private fun onScreen(random: Random, chance: (Int) -> Boolean): Pair<String, suspend World.() -> Unit> {
        val arrives = chance(80)
        val done = chance(60)
        return when (random.nextInt(11)) {
            0, 1 -> "heard on screen" to { hearHere(); handOver(arrives) }
            2 -> "chosen" to { chooseHere(); handOver(arrives) }
            3 -> "flushed, open $done" to { flushHere(); if (done) handOver(arrives) else tell() }
            4 -> "other device" to { otherDevice() }
            5 -> "service ended" to { throw Killed() }
            10 -> "forgotten, open $done" to { forgetHere(done) }
            6 -> "left without a word" to { leave(done = false) }
            else -> "left, hand-off $arrives, done $done" to { handOver(arrives); leave(done) }
        }
    }

    private fun offScreen(random: Random, chance: (Int) -> Boolean): Pair<String, suspend World.() -> Unit> {
        val afterMs = random.nextInt(60).toLong()
        val rounds = if (chance(25)) 1 + random.nextInt(2) else 100
        var more = random.nextInt(4)
        val hears = { more-- > 0 }
        val elsewhere = chance(15)
        val ends = when (random.nextInt(5)) {
            0, 1 -> Ends.After(random.nextInt(40).toLong())
            2 -> Ends.OnceMoved
            else -> Ends.Never
        }
        return when (random.nextInt(21)) {
            0, 1, 2 -> "heard" to { hear() }
            3, 4 -> "sent" to { send() }
            5 -> "heard while sending" to { during(afterMs) { hear() } }
            6 -> "other device while sending, $elsewhere" to { send(); otherDevice(elsewhere) }
            7 -> "other device, $elsewhere" to { otherDevice(elsewhere) }
            8 -> "looked, $ends" to { look(ends) }
            16 -> "other device $elsewhere, looked $ends" to { otherDevice(elsewhere); look(ends) }
            17 -> "other device, looked while sending $ends" to { otherDevice(); during(afterMs) { look(ends) } }
            18 -> "looked while sending, $ends" to { during(afterMs) { look(ends) } }
            19 -> "other device and look while sending, $ends" to {
                // Two that make the file at once would make two of it, which is not what this is about.
                if (drive.entry == null) otherDevice()
                during(afterMs) { otherDevice(); look(ends) }
            }
            9 -> "ended" to { throw Killed() }
            20 -> "a forgotten place saved late" to { saveStale() }
            14 -> "followed" to { follow() }
            15 -> "skipped" to { hear(sought = true) }
            10 -> "back while sending, $rounds" to { during(afterMs) { comeBack(rounds, hears) }; leaveIfCut() }
            else -> "back, $rounds" to { comeBack(rounds, hears); leaveIfCut() }
        }
    }

    /** The page did not get to the end: Bard left again. */
    private fun World.leaveIfCut() {
        if (!here) leave(done = false)
    }

    private suspend fun World.during(afterMs: Long, act: suspend World.() -> Unit) = coroutineScope {
        val sending = async { send() }
        delay(afterMs)
        act()
        sending.await()
    }
}
