package org.nostrocket.hypergolic.host

import android.Manifest
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothServerSocket
import android.bluetooth.le.*
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import android.util.Log
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** Foreground, explicit FIPS experiment. Public BLE discovery never identifies a
 * Neighbor peer: only Rust's protected application socket reaches the usual SAS. */
internal class FipsBleRadio(private val context: Context, private val onReady: () -> Unit): NeighborAppCarrier {
  private val selected = CompletableFuture<NeighborAppStream>()
  private val peers = LinkedHashMap<Long, BluetoothDevice>(32, 0.75f, true)
  private var nextPeer = 1L
  private var server: BluetoothServerSocket? = null
  private var channels: FipsBleChannels? = null
  private var scan: FipsBleScan? = null
  private var advertiser: BluetoothLeAdvertiser? = null
  private var advertising = false
  private var appFd: ParcelFileDescriptor? = null
  private var appWriteFd: ParcelFileDescriptor? = null
  @Volatile private var node = 0L
  @Volatile private var ended = false
  private val advCallback = object : AdvertiseCallback() {
    override fun onStartFailure(errorCode: Int) { fail("FIPS Bluetooth advertising failed.") }
  }

  @Synchronized override fun start() {
    check(!ended && available(context))
    for (permission in listOf(Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT))
      check(context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) { "Bluetooth permission is required." }
    val adapter = checkNotNull(context.getSystemService(BluetoothManager::class.java)?.adapter)
    check(adapter.isEnabled) { "Turn on Bluetooth first." }
    val listener = adapter.listenUsingInsecureL2capChannel()
    server = listener
    val handle = FipsCore.start(listener.psm)
    check(handle != 0L) { "The FIPS engine could not start." }
    node = handle
    val links = FipsBleChannels(handle, ::peerFor)
    channels = links
    scan = FipsBleScan(context,adapter,{ device,psm,rssi -> FipsCore.seen(handle,peerFor(device),psm,rssi) },
      { fail("FIPS Bluetooth scanning failed.") })
    advertiser = checkNotNull(adapter.bluetoothLeAdvertiser)
    links.listen(listener)
    FipsBleChannels.thread("control") { pump(handle,links) }
  }

  @Synchronized private fun peerFor(device: BluetoothDevice): Long {
    val existing = peers.entries.find { it.value == device }?.key
    if (existing != null) { peers[existing]; return existing }
    if (peers.size >= 128) peers.remove(peers.keys.first())
    val id = nextPeer++
    peers[id] = device
    return id
  }
  private fun pump(handle: Long, links: FipsBleChannels) {
    val cmd = LongArray(4)
    val role = IntArray(1)
    try {
      onReady()
      while (!ended) {
        val state = FipsCore.poll(handle,cmd)
        check(state >= 0)
        if (state == 1) when(cmd[0].toInt()) {
          1 -> links.dial(cmd[2],cmd[3],synchronized(this) { peers[cmd[3]] },cmd[1].toInt())
          2 -> advertise(cmd[1].toInt())
          3 -> stopAdvertise()
          4 -> scan?.start()
          5 -> scan?.close()
          6 -> links.disconnect(cmd[2])
          else -> error("Unsupported FIPS radio command.")
        }
        val fd = FipsCore.takeStream(handle,role)
        if (fd >= 0) acceptAppFd(fd,role[0] == 1)
        if (state == 0) Thread.sleep(12)
      }
    } catch (_: Exception) { if (!ended) fail("The FIPS Bluetooth session ended.") }
  }
  @Synchronized private fun advertise(psm: Int) {
    if (ended || advertising) return
    check(psm == server?.psm)
    val settings = AdvertiseSettings.Builder().setConnectable(true).setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED).build()
    val payload = AdvertiseData.Builder().addServiceUuid(FipsAdvertisement.service)
      .addServiceData(FipsAdvertisement.psmData,FipsPsm.encode(psm)).build()
    advertising=true
    advertiser?.startAdvertising(settings,payload,advCallback)
  }
  @Synchronized private fun stopAdvertise() {
    if (advertising) runCatching { advertiser?.stopAdvertising(advCallback) }
    advertising=false
  }
  @Synchronized private fun acceptAppFd(fd: Int, server: Boolean) {
    val descriptor = ParcelFileDescriptor.adoptFd(fd)
    if (ended || selected.isDone) { descriptor.close(); return }
    try {
      val peer = ParcelFileDescriptor.dup(descriptor.fileDescriptor)
      appFd = descriptor; appWriteFd = peer
      Log.i("HypergolicFips", "Authenticated FIPS service stream reached the Neighbor handshake.")
      selected.complete(NeighborAppStream(ParcelFileDescriptor.AutoCloseInputStream(descriptor),
        ParcelFileDescriptor.AutoCloseOutputStream(peer), if (server) NeighborBleRole.PERIPHERAL else NeighborBleRole.CENTRAL))
    } catch (error: Exception) { descriptor.close(); throw error }
  }
  override fun accept(): NeighborAppStream = selected.get(180, TimeUnit.SECONDS)
  private fun fail(message: String) { selected.completeExceptionally(IllegalStateException(message)); close() }

  override fun close() {
    val handle = synchronized(this) {
      if (ended) return
      ended = true
      selected.cancel(false)
      runCatching { server?.close() }
      stopAdvertise()
      appFd?.let { runCatching { Os.shutdown(it.fileDescriptor,OsConstants.SHUT_RDWR) } }
      runCatching { appFd?.close() }; runCatching { appWriteFd?.close() }
      peers.clear()
      node.also { node=0 }
    }
    // Outside the radio lock: a scan callback can hold its own lock while reporting a sighting.
    scan?.close()
    channels?.close()
    if (handle != 0L) FipsCore.stop(handle)
  }
  companion object {
    fun available(context: Context) = Build.VERSION.SDK_INT >= 31 && FipsCore.available &&
      context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)
  }
}
