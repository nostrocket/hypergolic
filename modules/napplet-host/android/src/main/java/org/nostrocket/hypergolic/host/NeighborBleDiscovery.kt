package org.nostrocket.hypergolic.host

import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import kotlin.random.Random

internal interface NeighborBleEndpoint {
  fun start()
  fun completingDiscovery(): Boolean = false
  fun hasCandidate(): Boolean
  fun systemBondInProgress(): Boolean
  fun accept(): BluetoothSocket
  fun close()
}

/** One bounded invitation. Jitter breaks symmetry between phones starting in the same role.
 * Once a candidate begins pairing, keep that exact radio and peer through the system prompt. */
internal class NeighborBleDiscovery(private val context: Context, private val onReady: () -> Unit): NeighborAppCarrier {
  data class Connection(val socket: BluetoothSocket, val role: NeighborBleRole)
  private val main = Handler(Looper.getMainLooper())
  private val chosen = CompletableFuture<Connection>()
  private var active: NeighborBleEndpoint? = null
  private var closed = false
  @Synchronized override fun start() {
    check(Build.VERSION.SDK_INT >= 31)
    for (grant in listOf(android.Manifest.permission.BLUETOOTH_CONNECT,android.Manifest.permission.BLUETOOTH_SCAN,android.Manifest.permission.BLUETOOTH_ADVERTISE)) {
      check(context.checkSelfPermission(grant) == PackageManager.PERMISSION_GRANTED)
    }
    begin(NeighborBleRole.PERIPHERAL, false)
  }
  private fun begin(role: NeighborBleRole, alreadyRetried: Boolean) {
    lateinit var endpoint: NeighborBleEndpoint
    fun failure() = main.post { synchronized(this) {
      if (active !== endpoint || closed || chosen.isDone) return@post
      if (alreadyRetried || endpoint.hasCandidate()) {
        chosen.completeExceptionally(IllegalStateException("Unable to open the secure Bluetooth channel."))
      } else { active = null; endpoint.close(); begin(role.other, true) }
    } }
    endpoint = if (role == NeighborBleRole.PERIPHERAL) NeighborBleRadio(context, {}, { failure() })
      else NeighborBleCentral(context)
    active = endpoint
    try { endpoint.start() } catch (_: Exception) { failure(); return }
    main.post { if (synchronized(this) { !closed && active === endpoint && !chosen.isDone }) onReady() }
    Thread({
      try {
        val socket = endpoint.accept()
        synchronized(this) {
          if (closed || active !== endpoint || !chosen.complete(Connection(socket,role))) socket.close()
        }
      } catch (_: Exception) { failure() }
    },"Neighbor-BLE-discovery").apply { isDaemon=true; start() }
    fun rotate() {
      synchronized(this) {
        if (closed || active !== endpoint || chosen.isDone || endpoint.hasCandidate()) return
        if (endpoint.completingDiscovery()) {
          main.postDelayed(::rotate, 1_000L)
          return
        }
        active = null
        endpoint.close()
        begin(role.other, false)
      }
    }
    main.postDelayed(::rotate, Random.nextLong(8_000,16_000))
  }
  @Synchronized override fun systemBondInProgress() = active?.systemBondInProgress() == true
  override fun accept(): NeighborAppStream {
    val (socket,role) = chosen.get(180,TimeUnit.SECONDS)
    return NeighborAppStream(socket.inputStream,socket.outputStream,role)
  }
  @Synchronized override fun close() {
    closed = true
    chosen.cancel(false)
    active?.close(); active=null
  }
}
