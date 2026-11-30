package org.nostrocket.hypergolic.host

import android.annotation.SuppressLint
import android.bluetooth.*
import android.bluetooth.le.*
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** Scan only the shell UUID, request the protected PSM, then open the OS-authenticated LE channel. */
@SuppressLint("MissingPermission")
internal class NeighborBleCentral(private val context: Context) : NeighborBleEndpoint {
  private val main = Handler(Looper.getMainLooper())
  private val port = CompletableFuture<Int>()
  private var scanner: BluetoothLeScanner? = null
  private var peer: BluetoothDevice? = null
  private var unbondedAtStart = false
  private var gatt: BluetoothGatt? = null
  private var socket: BluetoothSocket? = null
  private var closed = false
  private var reconnects = 0
  private var pendingRead = false

  private val scan = object : ScanCallback() {
    override fun onScanFailed(errorCode: Int) { stopWithError() }
    override fun onScanResult(callbackType: Int, result: ScanResult) {
      synchronized(this@NeighborBleCentral) {
        if (closed || peer != null) return
        if (ParcelUuid(NeighborBleRadio.SERVICE) !in result.scanRecord?.serviceUuids.orEmpty()) return
        val device = result.device
        try {
          peer = device
          unbondedAtStart = device.bondState != BluetoothDevice.BOND_BONDED
          scanner?.stopScan(this)
          connect(device)
        } catch (_: Exception) { stopWithError() }
      }
    }
  }
  private fun connect(device: BluetoothDevice) {
    gatt = checkNotNull(device.connectGatt(context,false,callbacks,BluetoothDevice.TRANSPORT_LE))
  }
  private val callbacks = object : BluetoothGattCallback() {
    override fun onConnectionStateChange(client: BluetoothGatt, status: Int, newState: Int) {
      synchronized(this@NeighborBleCentral) {
        if (closed || client !== gatt || port.isDone) return
        if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED) {
          if (!client.discoverServices()) stopWithError()
        } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
          gatt = null
          pendingRead = false
          client.close()
          val device = peer
          if (device == null || ++reconnects > 3) { stopWithError(); return }
          main.postDelayed({ synchronized(this@NeighborBleCentral) {
            if (!closed && !port.isDone && gatt == null) runCatching { connect(device) }.onFailure { stopWithError() }
          } },750)
        }
      }
    }
    override fun onServicesDiscovered(client: BluetoothGatt, status: Int) {
      synchronized(this@NeighborBleCentral) {
        if (closed || client !== gatt || port.isDone) return
        val service = client.getService(NeighborBleRadio.SERVICE)
        val selected = service?.getCharacteristic(NeighborBleRadio.HELLO) ?: service?.getCharacteristic(NeighborBleRadio.PSM)
        if (status != BluetoothGatt.GATT_SUCCESS || selected == null || !client.readCharacteristic(selected)) stopWithError()
      }
    }
    @Deprecated("Used by Android 12")
    override fun onCharacteristicRead(client: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
      @Suppress("DEPRECATION")
      receive(client,characteristic,status,characteristic.value ?: byteArrayOf())
    }
    override fun onCharacteristicRead(client: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray, status: Int) {
      receive(client,characteristic,status,value)
    }
  }
  @Synchronized private fun receive(client: BluetoothGatt, item: BluetoothGattCharacteristic, status: Int, value: ByteArray) {
    if (closed || client !== gatt || port.isDone || client.device != peer) return
    if (item.uuid == NeighborBleRadio.HELLO) {
      if (status != BluetoothGatt.GATT_SUCCESS || !value.contentEquals(byteArrayOf(2))) { stopWithError(); return }
      readPort(client)
      return
    }
    if (item.uuid != NeighborBleRadio.PSM) { stopWithError(); return }
    if (status == BluetoothGatt.GATT_SUCCESS && client.device.bondState == BluetoothDevice.BOND_BONDED) {
      if (value.size != 2) { stopWithError(); return }
      val psm = (value[0].toInt() and 255) or ((value[1].toInt() and 255) shl 8)
      if (psm !in 0x80..0xff) { stopWithError(); return }
      port.complete(psm)
    } else if (!pendingRead) {
      pendingRead = true
      main.postDelayed({ synchronized(this) {
        if (!closed && gatt === client && !port.isDone) {
          pendingRead = false
          readPort(client)
        }
      } },800)
    }
  }
  private fun readPort(client: BluetoothGatt) {
    val item = client.getService(NeighborBleRadio.SERVICE)?.getCharacteristic(NeighborBleRadio.PSM)
    if (item == null || !client.readCharacteristic(item)) stopWithError()
  }
  private fun stopWithError() { port.completeExceptionally(IllegalStateException("Secure Bluetooth discovery failed.")) }
  @Synchronized override fun start() {
    val manager = context.getSystemService(BluetoothManager::class.java)
    val radio = checkNotNull(manager.adapter.bluetoothLeScanner)
    scanner = radio
    val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(NeighborBleRadio.SERVICE)).build()
    val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
    radio.startScan(listOf(filter),settings,scan)
  }
  @Synchronized override fun hasCandidate() = peer != null
  @Synchronized override fun systemBondInProgress(): Boolean =
    unbondedAtStart && runCatching { peer?.bondState in setOf(BluetoothDevice.BOND_BONDING,BluetoothDevice.BOND_BONDED) }.getOrDefault(false)

  override fun accept(): BluetoothSocket {
    val psm = port.get(180,TimeUnit.SECONDS)
    val channel = synchronized(this) {
      val device = checkNotNull(peer)
      check(!closed && device.bondState == BluetoothDevice.BOND_BONDED)
      device.createL2capChannel(psm).also { socket = it }
    }
    channel.connect()
    return channel
  }
  @Synchronized override fun close() {
    if (closed) return
    closed = true
    stopWithError()
    runCatching { scanner?.stopScan(scan) }; scanner = null
    runCatching { socket?.close() }; socket = null
    runCatching { gatt?.close() }; gatt = null
  }
}
