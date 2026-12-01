package org.nostrocket.hypergolic.host

import android.bluetooth.*
import android.bluetooth.le.*
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.os.SystemClock
import java.io.Closeable
import java.util.UUID

internal object FipsAdvertisement {
  val service = ParcelUuid.fromString("9c90b790-2cc5-42c0-9f87-c9cc40648f4c")
  val psmData = ParcelUuid.fromString("00009c90-0000-1000-8000-00805f9b34fb")
  val psmCharacteristic = UUID.fromString("abdd3056-28fa-441d-a470-55a75a52553a")

}

/** iOS can advertise a UUID but cannot include service data. For that form only, read
 * the upstream FIPS PSM characteristic. Neither radio names nor OS bonds identify nodes. */
internal class FipsBleScan(
  private val context: Context, private val adapter: BluetoothAdapter,
  private val sighted: (BluetoothDevice, Int, Int) -> Unit, private val failed: () -> Unit
): Closeable {
  private val main = Handler(Looper.getMainLooper())
  private var active = false
  private val reads = mutableMapOf<BluetoothDevice, BluetoothGatt>()
  private val probed = LinkedHashMap<BluetoothDevice,Long>()
  private val callback = object : ScanCallback() {
    override fun onScanResult(callbackType: Int, result: ScanResult) = observe(result)
    override fun onBatchScanResults(results: MutableList<ScanResult>) { results.forEach(::observe) }
    override fun onScanFailed(errorCode: Int) { if (synchronized(this@FipsBleScan) { active }) failed() }
  }
  @Synchronized fun start() {
    if (active) return
    val scanner = checkNotNull(adapter.bluetoothLeScanner)
    active = true
    scanner.startScan(listOf(ScanFilter.Builder().setServiceUuid(FipsAdvertisement.service).build()),
      ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), callback)
  }
  @Synchronized private fun observe(result: ScanResult) {
    if (!active) return
    val advertised = result.scanRecord?.getServiceData(FipsAdvertisement.psmData)
    if (advertised != null) {
      FipsPsm.decode(advertised)?.let { sighted(result.device, it, result.rssi) }
      return
    }
    val now = SystemClock.elapsedRealtime()
    probed.entries.removeIf { now - it.value > 20_000 }
    if (reads.size >= 3 || probed.size >= 64 || probed.putIfAbsent(result.device, now) != null) return
    val device = result.device
    val listener = object : BluetoothGattCallback() {
      override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, state: Int) {
        if (status != BluetoothGatt.GATT_SUCCESS || state == BluetoothProfile.STATE_DISCONNECTED) finish(device,gatt)
        else if (state == BluetoothProfile.STATE_CONNECTED && !gatt.discoverServices()) finish(device,gatt)
      }
      override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
        val ch = gatt.getService(FipsAdvertisement.service.uuid)?.getCharacteristic(FipsAdvertisement.psmCharacteristic)
        if (status != BluetoothGatt.GATT_SUCCESS || ch == null || !gatt.readCharacteristic(ch)) finish(device,gatt)
      }
      @Deprecated("Android versions before 33")
      override fun onCharacteristicRead(gatt: BluetoothGatt, ch: BluetoothGattCharacteristic, status: Int) {
        read(gatt,ch,ch.value,status)
      }
      override fun onCharacteristicRead(gatt: BluetoothGatt, ch: BluetoothGattCharacteristic, value: ByteArray, status: Int) {
        read(gatt,ch,value,status)
      }
      private fun read(gatt: BluetoothGatt, ch: BluetoothGattCharacteristic, value: ByteArray?, status: Int) {
        synchronized(this@FipsBleScan) {
          val p = FipsPsm.decode(value)
          if (active && reads[device] === gatt && status == BluetoothGatt.GATT_SUCCESS && ch.uuid == FipsAdvertisement.psmCharacteristic && p != null)
            sighted(device,p,result.rssi)
          finish(device,gatt)
        }
      }
    }
    val gatt = device.connectGatt(context,false,listener,BluetoothDevice.TRANSPORT_LE) ?: return
    reads[device] = gatt
    main.postDelayed({ finish(device,gatt) },8_000)
  }
  @Synchronized private fun finish(device: BluetoothDevice, gatt: BluetoothGatt) {
    if (reads[device] !== gatt) return
    reads.remove(device)
    runCatching { gatt.close() }
  }
  @Synchronized override fun close() {
    if (!active) return
    active = false
    runCatching { adapter.bluetoothLeScanner?.stopScan(callback) }
    reads.values.forEach { runCatching { it.close() } }
    reads.clear(); probed.clear()
  }
}
