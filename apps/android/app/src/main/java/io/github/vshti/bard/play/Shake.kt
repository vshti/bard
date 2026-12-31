package io.github.vshti.bard.play

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.media.AudioAttributes
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import io.github.vshti.bard.keep.Sleep

/** More than a run in a pocket gives often enough, in m/s². */
private const val HARD = 2.3f * 9.81f

/** So many swings, there and back, in [WITHIN_MS] are a shake. */
private const val SWINGS = 4
private const val WITHIN_MS = 800L
private const val APART_MS = 80L

/** One shake of the hand is one, however long it takes. */
private const val QUIET_MS = 2_000L

/** What a shake adds to the sleep timer. */
private const val MORE_MS = 10 * 60_000L

private const val BUZZ_MS = 60L

/** Tells a shake from walking, running and a fall. */
class Shakes {
    private val swings = ArrayDeque<Long>()
    private var hard = false
    private var quietUntilMs = Long.MIN_VALUE

    /** What the phone feels then, in m/s², with gravity. True when that makes it a shake. */
    fun feel(x: Float, y: Float, z: Float, atMs: Long): Boolean {
        val was = hard
        hard = x * x + y * y + z * z > HARD * HARD
        if (!hard || was || atMs < quietUntilMs) return false
        if (swings.isNotEmpty() && atMs - swings.last() < APART_MS) return false
        swings += atMs
        while (atMs - swings.first() > WITHIN_MS) swings.removeFirst()
        if (swings.size < SWINGS) return false
        swings.clear()
        quietUntilMs = atMs + QUIET_MS
        return true
    }
}

/**
 * The timer after a shake. That of the end of a chapter becomes one of minutes, as the listener wants to hear more than
 * the chapter; [leftInChapterMs] is null when nobody knows how long it is.
 */
fun extended(sleep: Sleep?, nowMs: Long, leftInChapterMs: Long?): Sleep? = when (sleep) {
    null -> null
    is Sleep.Minutes -> Sleep.Minutes(maxOf(sleep.endsAtMs, nowMs) + MORE_MS)
    Sleep.EndOfChapter, is Sleep.EndOfLater -> Sleep.Minutes(nowMs + (leftInChapterMs ?: 0) + MORE_MS)
}

/** Listens to the phone only as long as a shake would do something, also with the screen off, and answers with a short buzz. */
class ShakeSensor(context: Context, private val playback: Playback) : PlaybackListener, SensorEventListener {
    private val sensors = context.getSystemService(SensorManager::class.java)
    private val vibrator = context.getSystemService(Vibrator::class.java)
    private var shakes: Shakes? = null

    override fun changed() {
        val on = playback.feelsShakes
        if (on == (shakes != null)) return
        if (on) {
            shakes = Shakes()
            // Null on a phone without one: then this does nothing.
            sensors.registerListener(this, sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER), SensorManager.SENSOR_DELAY_GAME)
        } else {
            shakes = null
            sensors.unregisterListener(this)
        }
    }

    override fun onSensorChanged(event: SensorEvent) {
        val (x, y, z) = event.values
        if (shakes?.feel(x, y, z, event.timestamp / 1_000_000) == true && playback.session.extendSleep()) buzz()
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

    private fun buzz() {
        val effect = VibrationEffect.createOneShot(BUZZ_MS, VibrationEffect.DEFAULT_AMPLITUDE)
        if (Build.VERSION.SDK_INT >= 33) {
            vibrator.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_MEDIA))
        } else {
            @Suppress("DEPRECATION")
            vibrator.vibrate(effect, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
        }
    }
}
