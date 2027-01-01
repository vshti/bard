package io.github.vshti.bard.along

import android.Manifest.permission.BLUETOOTH_CONNECT
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import io.github.vshti.bard.keep.PhoneClock
import io.github.vshti.bard.keep.sharedKeep
import io.github.vshti.bard.play.Playback
import io.github.vshti.bard.play.sharedPlayback
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import org.json.JSONArray
import org.json.JSONObject

// Reading along goes over plain Bluetooth between two devices that the reader has paired in Android's settings. So it
// works without a network, looks for nothing, and needs no permission but the one for paired devices.

/** Bard's own service on Bluetooth. Both sides have to know it. */
private val SERVICE: UUID = UUID.fromString("7b0c0a5e-52d5-4b0e-8a5e-6d1f0f6b1a4d")

private const val NOTES = "bard-along"
private const val TELLS = "tells"

/** Before Android 12 the permission is one that nobody has to be asked for. */
fun mayUsePaired(context: Context): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.S || context.checkSelfPermission(BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

private fun adapterOf(context: Context): BluetoothAdapter? = context.getSystemService(BluetoothManager::class.java)?.adapter

private class SocketWire(private val socket: BluetoothSocket) : Wire {
    override val input get() = socket.inputStream
    override val output get() = socket.outputStream
    override fun close() {
        try {
            socket.close()
        } catch (_: IOException) {
            // It is closed.
        }
    }
}

/** What the page shows of it: `Along` in `platform/types.ts`. */
@SuppressLint("MissingPermission") // `mayUsePaired`
fun alongOf(context: Context): JSONObject {
    val adapter = adapterOf(context)
    val state = when {
        adapter == null -> "none"
        !mayUsePaired(context) -> "not-allowed"
        !adapter.isEnabled -> "off"
        else -> "on"
    }
    val devices = if (state == "on") adapter!!.bondedDevices.orEmpty() else emptySet()
    return JSONObject().put("state", state).put("tells", tells(context)).put(
        "paired",
        JSONArray(devices.map { JSONObject().put("address", it.address).put("name", nameOf(it)) }.sortedBy { it.getString("name").lowercase() }),
    )
}

/** As the reader has named it. */
@SuppressLint("MissingPermission")
private fun nameOf(device: BluetoothDevice): String =
    (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) device.alias else null) ?: device.name ?: device.address

/** Calls the device with this [address]. Throws IOException when it isn't near, or has no Bard that lets others read along. */
@SuppressLint("MissingPermission")
suspend fun reach(context: Context, address: String): Wire {
    val adapter = adapterOf(context)
    if (adapter == null || !mayUsePaired(context) || !adapter.isEnabled) throw IOException("no Bluetooth")
    // Only a paired one: calling another one would have Android ask for a pairing.
    val device = adapter.bondedDevices.find { it.address == address } ?: throw IOException("not paired")
    val wire = device.createRfcommSocketToServiceRecord(SERVICE)
    return SocketWire(wire).also { waiting(it::close, wire::connect) }
}

@SuppressLint("MissingPermission")
private fun doorOf(context: Context): Door {
    val adapter = adapterOf(context)?.takeIf { mayUsePaired(context) && it.isEnabled } ?: throw IOException("no Bluetooth")
    val server = adapter.listenUsingRfcommWithServiceRecord("Bard", SERVICE)
    return object : Door {
        override fun next(): Wire = SocketWire(server.accept())
        override fun close() {
            try {
                server.close()
            } catch (_: IOException) {
                // It is closed.
            }
        }
    }
}

private fun tells(context: Context): Boolean = context.getSharedPreferences(NOTES, Context.MODE_PRIVATE).getBoolean(TELLS, false)

private var host: Host? = null
private var teller: Teller? = null

/** What the player says of itself to other devices, from the first `sharedPlayback` on. */
fun sharedTeller(context: Context): Teller {
    sharedPlayback(context)
    return teller!!
}

/** Of this device, for as long as its process lives: also when Play on a headset started it, without a page. */
fun hostAlong(context: Context, playback: Playback, scope: CoroutineScope) {
    val app = context.applicationContext
    val keep = sharedKeep(app)
    val own = Teller(playback, PhoneClock, scope) { keep.state?.handoff?.device?.id }.also { teller = it }
    if (adapterOf(app) == null) return
    host = Host(own, scope) { doorOf(app) }
    // It comes from Bluetooth's own process, so not from one that Android counts as itself.
    ContextCompat.registerReceiver(app, object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = openDoor(app)
    }, IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED), ContextCompat.RECEIVER_EXPORTED)
    openDoor(app)
}

private fun openDoor(app: Context) {
    host?.open(tells(app) && mayUsePaired(app) && adapterOf(app)?.isEnabled == true)
}

/** Whether a paired device may read along with what plays here. */
fun setTells(context: Context, on: Boolean) {
    context.getSharedPreferences(NOTES, Context.MODE_PRIVATE).edit(commit = true) { putBoolean(TELLS, on) }
    openDoor(context.applicationContext)
}
