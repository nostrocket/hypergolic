package org.nostrocket.hypergolic.host

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattServer
import android.bluetooth.BluetoothGattServerCallback
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothServerSocket
import android.bluetooth.BluetoothSocket
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.BluetoothLeAdvertiser
import android.content.Context
import android.os.Build
import android.os.ParcelUuid
import java.util.UUID

/** One foreground pairing attempt. Only a bonded peer that performed an authenticated,
 * MITM-protected GATT read can open this dynamically allocated secure LE CoC. */
@SuppressLint("MissingPermission") // Entrypoint checks both Android 12+ Bluetooth runtime grants.
internal class NeighborBleRadio(
  private val context: Context,
  private val onReady: () -> Unit,
  private val onEnd: (String) -> Unit,
) : NeighborBleEndpoint {
  companion object {
    val SERVICE: UUID = UUID.fromString("5689ba01-fab7-4f27-95f4-0b70785aef01")
    val HELLO: UUID = UUID.fromString("5689ba03-fab7-4f27-95f4-0b70785aef01")
    val PSM: UUID = UUID.fromString("5689ba02-fab7-4f27-95f4-0b70785aef01")
  }
  private var gatt: BluetoothGattServer? = null
  private var listener: BluetoothServerSocket? = null
  private var advertiser: BluetoothLeAdvertiser? = null
  private val firstConnections = LinkedHashSet<BluetoothDevice>()
  private var discoveryGraceUntil = 0L
  private var firstBondPeer: BluetoothDevice? = null
  private var introduction: BluetoothDevice? = null
  private var reader: BluetoothDevice? = null
  private var accepted: BluetoothSocket? = null
  private var closed = false
  private val advertising = object : AdvertiseCallback() {
    override fun onStartSuccess(settings: AdvertiseSettings) { onReady() }
    override fun onStartFailure(code: Int) { onEnd("Bluetooth advertising failed ($code).") }
  }
  private val callbacks = object : BluetoothGattServerCallback() {
    override fun onConnectionStateChange(device: BluetoothDevice, status: Int, newState: Int) {
      synchronized(this@NeighborBleRadio) {
        if (closed || firstBondPeer != null || reader != null) return
        if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED) {
          discoveryGraceUntil = android.os.SystemClock.elapsedRealtime() + 5_000L
        }
        val bond = runCatching { device.bondState }.getOrNull() ?: return
        if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED &&
          bond in setOf(BluetoothDevice.BOND_NONE, BluetoothDevice.BOND_BONDING) && firstConnections.size < 8) {
          firstConnections.add(device)
        } else if (newState == BluetoothProfile.STATE_DISCONNECTED && bond == BluetoothDevice.BOND_NONE) {
          firstConnections.remove(device)
        }
      }
    }

    override fun onServiceAdded(status: Int, service: BluetoothGattService) {
      val radio = synchronized(this@NeighborBleRadio) { if (closed || service.uuid != SERVICE) null else advertiser } ?: return
      if (status != BluetoothGatt.GATT_SUCCESS) { onEnd("Bluetooth could not register the nearby service."); return }
      try {
        val settings = AdvertiseSettings.Builder().setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY)
          .setConnectable(true).build()
        val data = AdvertiseData.Builder().addServiceUuid(ParcelUuid(SERVICE)).build()
        radio.startAdvertising(settings,data,advertising)
      } catch (_: Exception) { onEnd("Bluetooth advertising is unavailable.") }
    }
    override fun onCharacteristicReadRequest(device: BluetoothDevice, requestId: Int, offset: Int, characteristic: BluetoothGattCharacteristic) {
      synchronized(this@NeighborBleRadio) {
        val server = gatt ?: return
        if (characteristic.uuid == HELLO) {
          val permitted = !closed && offset == 0 && (introduction == null || introduction == device)
          if (permitted) introduction = device
          server.sendResponse(device,requestId,if (permitted) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_FAILURE,offset,
            if (permitted) byteArrayOf(2) else null)
          return
        }
        val port = listener?.psm
        val allowed = !closed && offset == 0 && port != null && characteristic.uuid == PSM &&
          device.bondState == BluetoothDevice.BOND_BONDED && (firstBondPeer == null || firstBondPeer == device) &&
          (introduction == null || introduction == device) && (reader == null || reader == device)
        if (allowed) reader = device
        try {
          val value = if (allowed) byteArrayOf(port!!.toByte(), (port shr 8).toByte()) else null
          server.sendResponse(device,requestId,if (allowed) BluetoothGatt.GATT_SUCCESS else BluetoothGatt.GATT_FAILURE,offset,value)
        } catch (_:Exception) { onEnd("Bluetooth could not complete the protected service read.") }
      }
    }
  }

  /** Android can finish the bond while its own confirmation activity covers the shell. */
  @Synchronized override fun completingDiscovery() = android.os.SystemClock.elapsedRealtime() < discoveryGraceUntil
  @Synchronized override fun hasCandidate() = introduction != null || reader != null || systemBondInProgress()

  @Synchronized override fun systemBondInProgress(): Boolean {
    if (closed) return false
    fun bonding(peer: BluetoothDevice): Boolean = runCatching {
      peer.bondState in setOf(BluetoothDevice.BOND_BONDING, BluetoothDevice.BOND_BONDED)
    }.getOrDefault(false)
    firstBondPeer?.let { return bonding(it) }
    firstBondPeer = introduction?.takeIf { it in firstConnections && bonding(it) } ?: firstConnections.singleOrNull(::bonding)
    return firstBondPeer != null
  }

  @Synchronized override fun start() {
    check(Build.VERSION.SDK_INT >= 31)
    for (permission in listOf(android.Manifest.permission.BLUETOOTH_CONNECT, android.Manifest.permission.BLUETOOTH_ADVERTISE)) {
      check(context.checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED) { "Bluetooth permission is required." }
    }
    val manager = context.getSystemService(BluetoothManager::class.java)
    val adapter = checkNotNull(manager.adapter)
    check(adapter.isEnabled) { "Turn on Bluetooth first." }
    advertiser = checkNotNull(adapter.bluetoothLeAdvertiser) { "Bluetooth advertising is unavailable." }
    listener = adapter.listenUsingL2capChannel()
    val service = BluetoothGattService(SERVICE,BluetoothGattService.SERVICE_TYPE_PRIMARY)
    check(service.addCharacteristic(BluetoothGattCharacteristic(HELLO,BluetoothGattCharacteristic.PROPERTY_READ,
      BluetoothGattCharacteristic.PERMISSION_READ)))
    check(service.addCharacteristic(BluetoothGattCharacteristic(PSM,BluetoothGattCharacteristic.PROPERTY_READ,
      BluetoothGattCharacteristic.PERMISSION_READ_ENCRYPTED_MITM)))
    gatt = checkNotNull(manager.openGattServer(context,callbacks))
    check(gatt!!.addService(service))
  }

  override fun accept(): BluetoothSocket {
    val server = synchronized(this) { checkNotNull(listener) }
    while (true) {
      val candidate = server.accept()
      synchronized(this) {
        if (!closed && reader == candidate.remoteDevice && candidate.remoteDevice.bondState == BluetoothDevice.BOND_BONDED) {
          accepted = candidate
          runCatching { advertiser?.stopAdvertising(advertising) }
          return candidate
        }
      }
      candidate.close()
    }
  }

  @Synchronized override fun close() {
    if (closed) return
    closed = true
    runCatching { advertiser?.stopAdvertising(advertising) }
    runCatching { listener?.close() }; listener = null
    runCatching { accepted?.close() }; accepted = null
    runCatching { gatt?.close() }; gatt = null; reader = null; firstBondPeer = null; introduction = null; firstConnections.clear()
  }
}
