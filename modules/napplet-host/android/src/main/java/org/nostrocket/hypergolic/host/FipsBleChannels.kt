package org.nostrocket.hypergolic.host

import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothServerSocket
import android.bluetooth.BluetoothSocket
import android.util.Log
import java.io.Closeable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore

/** Plain CoC transports only FIPS ciphertext/handshakes. The Rust packet framer owns
 * every boundary, and the application sees only a protected service stream. */
internal class FipsBleChannels(
  private val node: Long, private val peerId: (BluetoothDevice) -> Long
): Closeable {
  private val slots = Semaphore(8)
  private val pending = ConcurrentHashMap.newKeySet<BluetoothSocket>()
  private val channels = ConcurrentHashMap<Long,BluetoothSocket>()
  @Volatile private var running = true
  fun listen(server: BluetoothServerSocket) = thread("accept") {
    while (running) {
      val sock = runCatching { server.accept() }.getOrNull() ?: break
      if (running && slots.tryAcquire()) attach(sock,0,peerId(sock.remoteDevice)) else sock.close()
    }
  }
  fun dial(id: Long, peer: Long, device: BluetoothDevice?, psm: Int) {
    if (device == null || psm !in FipsPsm.range || !running || !slots.tryAcquire()) {
      FipsCore.dialFailed(node,id,peer); return
    }
    thread("dial") {
      var sock: BluetoothSocket? = null
      try {
        sock = device.createInsecureL2capChannel(psm)
        pending.add(sock)
        check(running)
        sock.connect()
      } catch (_: Exception) {
        sock?.let { pending.remove(it); runCatching { it.close() } }
        slots.release(); FipsCore.dialFailed(node,id,peer)
        return@thread
      }
      pending.remove(sock)
      attach(sock,id,peer)
    }
  }
  private fun attach(sock: BluetoothSocket, dial: Long, peer: Long) {
    val writeSize = runCatching { sock.maxTransmitPacketSize }.getOrDefault(0)
    val id = try {
      if (running && writeSize > 0) FipsCore.opened(node,dial,peer) else 0
    } catch (_: Exception) { 0 }
    if (id <= 0) { runCatching { sock.close() }; slots.release(); return }
    val bond = when (runCatching { sock.remoteDevice.bondState }.getOrNull()) {
      BluetoothDevice.BOND_NONE -> "none"
      BluetoothDevice.BOND_BONDED -> "existing"
      BluetoothDevice.BOND_BONDING -> "in progress"
      else -> "unknown"
    }
    Log.i("HypergolicFips", "FIPS BLE channel opened; OS bond: $bond")
    channels[id] = sock
    if (!running) { disconnect(id); return }
    thread("read") {
      val buffer = ByteArray(8192)
      try {
        val input = sock.inputStream
        while (running) {
          val count = input.read(buffer)
          if (count < 0 || count > 0 && !FipsCore.received(node,id,buffer,count)) break
        }
      } catch (_: Exception) { /* EOF, shutdown or a lost radio */ }
      finally { disconnect(id) }
    }
    thread("write") {
      val buffer = ByteArray(65536)
      try {
        val output = sock.outputStream
        while (running && channels[id] === sock) {
          val count = FipsCore.nextSend(node,id,buffer)
          if (count < 0) break
          if (count == 0) Thread.sleep(10)
          // A complete FMP record can span several negotiated L2CAP SDUs.
          var offset = 0
          while (offset < count) {
            val length = minOf(writeSize, count - offset)
            output.write(buffer, offset, length)
            offset += length
          }
        }
      } catch (_: Exception) { /* The whole FMP stream must close on a partial failure. */ }
      finally { disconnect(id) }
    }
  }
  fun disconnect(id: Long) {
    val socket = channels.remove(id) ?: return
    runCatching { socket.close() }
    FipsCore.closed(node,id)
    slots.release()
  }
  override fun close() {
    running = false
    pending.forEach { runCatching { it.close() } }
    channels.keys.toList().forEach(::disconnect)
  }
  companion object {
    fun thread(name: String, task: () -> Unit) = Thread(task,"Neighbor-FIPS-"+name).apply { isDaemon=true; start() }
  }
}
