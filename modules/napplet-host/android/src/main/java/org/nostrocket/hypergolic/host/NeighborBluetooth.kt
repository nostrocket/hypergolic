package org.nostrocket.hypergolic.host

import android.bluetooth.BluetoothManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.DataInputStream
import java.io.DataOutputStream
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/** A single foreground Bluetooth session. No incoming event reaches JS before both
 * users have approved the comparison bound to the session's ephemeral ECDH keys. */
internal class NeighborBluetooth {
  private class Link(val id:String, val radio:NeighborAppCarrier, val user: String, val identity: NeighborBleIdentity) {
    var peerKey: String? = null
    val pairing = NeighborBlePairingWindow(id, SystemClock.elapsedRealtime() + 180_000)
    val approval = NeighborBleApproval()
    val channel = ThreadPoolExecutor(1,1,0,TimeUnit.MILLISECONDS,ArrayBlockingQueue(72),
      java.util.concurrent.ThreadFactory { task -> Thread(task,"Neighbor-BLE-send").apply { isDaemon=true } })
    var records:NeighborBleRecords? = null
    var output:DataOutputStream? = null
    val outgoing = mutableMapOf<NeighborDelivery,CompletableFuture<Boolean>>()
    val incoming = LinkedHashMap<NeighborDelivery,String>()
  }
  private val verified = NeighborVerifiedEvents()
  private var lastOwner: String? = null
  private val main = Handler(Looper.getMainLooper())
  private var emitter: ((String,Map<String,String>) -> Unit)? = null
  private var foreground = false
  private var link:Link? = null
  private var transport = "bluetooth"
  private var phase = "idle"
  private var detail = ""
  @Synchronized fun observe(callback:((String,Map<String,String>)->Unit)?) { emitter=callback }
  @Synchronized fun foreground(value: Boolean) {
    foreground = value
    if (!value) verified.clear()
    val row = link ?: return
    val now = SystemClock.elapsedRealtime()
    if (value) {
      if (phase != "connected" && now >= row.pairing.deadline) stop(row, "Bluetooth pairing expired.")
      else row.pairing.wake()
    } else if (!row.pairing.waitForBond(phase == "inviting", row.radio.systemBondInProgress(), now)) {
      close()
    }
  }
  @Synchronized fun status() = mapOf("transport" to transport,"phase" to phase,
    "session" to (link?.id ?: ""),"code" to (if (phase=="confirm") link?.records?.code.orEmpty() else ""),"detail" to detail) +
      (link?.peerKey?.takeIf { foreground && phase == "connected" }?.let { mapOf("peerKey" to it) } ?: emptyMap())
  private fun change(next:String, message:String="") { phase=next; detail=message; emitter?.invoke("onNeighborState",status()) }
  @Synchronized fun close() {
    val row=link ?: return
    verified.clear()
    stop(row,"")
  }
  @Synchronized private fun stop(row:Link, reason:String) {
    if (link !== row) return
    NearbySessionSigning.stop()
    link=null
    row.approval.revoke()
    row.pairing.wake()
    row.channel.shutdownNow()
    row.radio.close()
    row.records?.destroy(); row.records=null
    for (pending in row.outgoing.values.toList()) pending.complete(false)
    row.outgoing.clear(); row.incoming.clear()
    change("idle",reason)
  }
  @Synchronized fun start(context:Context, account: String, fips: Boolean = false) {
    check(foreground && NeighborBlePairingWindow.supportsShell(context.packageName) && link==null)
    transport = if (fips) "fips" else "bluetooth"
    val adapter = checkNotNull(context.getSystemService(BluetoothManager::class.java)?.adapter)
    NeighborBlePairingWindow.requireRadioPower(adapter.isEnabled) { reason -> change("idle", reason) }
    val id=UUID.randomUUID().toString()
    val ready = {
      synchronized(this) { if (link?.id==id && phase=="inviting") change("inviting","Looking for a nearby phone.") }
    }
    val radio = if (fips) FipsBleRadio(context.applicationContext,ready) else NeighborBleDiscovery(context.applicationContext,ready)
    val row=Link(id,radio,account,NeighborBleAccountKey.open(account))
    if (account != lastOwner) verified.clear()
    lastOwner = account
    link=row
    change("inviting","Starting Bluetooth advertising.")
    try {
      radio.start()
      main.postDelayed({ synchronized(this) { if (row===link && phase!="connected") stop(row,"Bluetooth pairing expired.") } },180_000)
      Thread({ receive(row) },"Neighbor-BLE-receive").apply { isDaemon=true; start() }
    } catch (e:Exception) { stop(row,"Bluetooth advertising is unavailable."); throw e }
  }
  private fun write(output:DataOutputStream, data:ByteArray) { output.writeInt(data.size); output.write(data); output.flush() }
  private fun read(input:DataInputStream, maximum:Int):ByteArray {
    val length=input.readInt(); require(length in 1..maximum)
    return ByteArray(length).also(input::readFully)
  }
  private fun json(bytes:ByteArray):JSONArray = JSONArray(Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString())
  private fun beginHandshakeInForeground(row: Link) {
    while (true) {
      val (signal, remaining) = synchronized(this) {
        val remaining = row.pairing.deadline - SystemClock.elapsedRealtime()
        check(link === row && remaining > 0)
        if (foreground) {
          change("connecting", "Verifying the nearby phone.")
          return
        }
        checkNotNull(row.pairing.returnToApp) to remaining
      }
      signal.get(remaining, TimeUnit.MILLISECONDS)
    }
  }

  private fun receive(row:Link) {
    var failure="The secure Bluetooth connection could not be opened."
    try {
      val connection=row.radio.accept()
      val input=DataInputStream(connection.input)
      val output=DataOutputStream(connection.output)
      beginHandshakeInForeground(row)
      failure="The Bluetooth pairing exchange did not match."
      // Drop the ephemeral private key as soon as the two channel keys exist.
      val records=run {
        val keys=NeighborBleKeys.generate(connection.role)
        write(output,JSONArray().put("BC2").put(keys.commitment).toString().toByteArray())
        val commit=json(read(input,256))
        require(commit.length()==2 && commit.getString(0)=="BC2" && commit.getString(1).matches(Regex("[0-9a-f]{64}")))
        write(output,JSONArray().put("BR1").put(keys.publicHex).put(keys.saltHex).toString().toByteArray())
        val reveal=json(read(input,512))
        require(reveal.length()==3 && reveal.getString(0)=="BR1")
        keys.finish(commit.getString(1),reveal.getString(1),reveal.getString(2))
      }
      synchronized(this) {
        if (link!==row || !foreground || SystemClock.elapsedRealtime()>=row.pairing.deadline) { records.destroy(); error("Expired") }
        row.output=output; row.records=records
        change("confirm","Compare this code on both phones.")
      }
      failure="The paired Bluetooth link closed."
      var started=SystemClock.elapsedRealtime()
      var count=0
      while (true) {
        val wire=json(records.open(read(input,32792)))
        val now=SystemClock.elapsedRealtime()
        if (now-started>=1000) { started=now; count=0 }
        require(++count<=64)
        synchronized(this) {
          if (link!==row || !foreground) return
          if (wire.length()==1 && wire.getString(0)=="BA1") {
            require(phase!="connected" && now<row.pairing.deadline && row.approval.remote())
            if (row.approval.ready()) exchangeIdentity(row)
          } else if (wire.length() == 3 && wire.getString(0) == "BI1") {
            require(phase == "connecting" && now < row.pairing.deadline && row.approval.ready() && row.peerKey == null)
            row.peerKey = row.identity.verify(records, wire.get(1) as String, wire.get(2) as String)
            check(row.approval.identify())
            change("connected", if (transport == "fips") "Connected over FIPS." else "Connected over Bluetooth.")
          } else {
            require(phase == "connected" && row.approval.canSend())
            applicationFrame(row, wire)
          }
        }
      }
    } catch (_:Exception) { stop(row,failure) }
  }
  private fun applicationFrame(row: Link, wire: JSONArray) {
    val type = wire.get(0) as String
    val packet = if (type == "CONTROL") {
      require(wire.length() == 2)
      NeighborBlePackets.control(wire.getJSONObject(1))
    } else {
      require(wire.length() == 4)
      val channel = wire.get(1) as String
      val scope = wire.get(2) as String
      if (type == "OK") {
        row.outgoing.remove(NeighborDelivery(channel, scope, wire.get(3) as String))?.complete(true)
        return
      }
      require(type == "EVENT")
      val event = wire.getJSONObject(3)
      val key = NeighborDelivery(channel, scope, event.get("id") as String)
      if (row.incoming.size >= 64 && key !in row.incoming) row.incoming.remove(row.incoming.keys.first())
      val captured = event.toString()
      val prior = row.incoming[key]
      require(prior == null || prior == captured)
      row.incoming[key] = captured
      wire.toString()
    }
    emitter?.invoke("onNeighborPacket", mapOf("session" to row.id, "packet" to packet))
  }

  private fun exchangeIdentity(row: Link) {
    val records = checkNotNull(row.records)
    val proof = try { JSONArray().put("BI1").put(row.identity.publicHex).put(row.identity.sign(records)) }
    catch (error: Exception) { stop(row, "The nearby phone identity could not be verified."); throw error }
    // The single writer sends BA1, then BI1, ahead of any application packet.
    submit(row, proof.toString(), true)
    change("connecting", "Verifying the nearby phone.")
  }

  private fun submit(row:Link, packet:String, confirmation:Boolean=false, permitted: () -> Boolean = { true }) {
    val bytes=packet.toByteArray(Charsets.UTF_8)
    require(bytes.size in 1..32768)
    row.channel.execute {
      try {
        val (output,record)=synchronized(this) {
          require(link===row && foreground && (confirmation && SystemClock.elapsedRealtime() < row.pairing.deadline ||
            row.peerKey != null && row.approval.canSend() && phase=="connected"))
          if (!permitted()) return@execute
          checkNotNull(row.output) to checkNotNull(row.records).seal(bytes)
        }
        write(output,record)
      } catch (_:Exception) { stop(row,"The Bluetooth send could not be confirmed.") }
    }
  }
  @Synchronized fun approve(expectedSession: String, expectedCode: String) {
    val row=checkNotNull(link)
    require(foreground && phase == "confirm" &&
      row.pairing.matches(expectedSession, expectedCode, row.records?.code, SystemClock.elapsedRealtime()) &&
      row.approval.local())
    submit(row,JSONArray().put("BA1").toString(),true)
    if (row.approval.ready()) exchangeIdentity(row)
    else change("connecting","Waiting for the other phone to confirm.")
  }
  @Synchronized fun closeSession(session: String) { if (link?.id == session) close() }

  @Synchronized fun eraseAccount(user: String) {
    if (link?.user == user) close()
    if (lastOwner == user) { verified.clear(); lastOwner = null }
    NeighborBleAccountKey.delete(user)
  }

  @Synchronized fun connectedPeer(): NeighborRoutes.Peer? {
    val row = link ?: return null
    return connectedSession()?.let { NeighborRoutes.Peer(row.user, checkNotNull(row.peerKey), it) }
  }

  @Synchronized fun connectedSession():String? = link?.takeIf { foreground && phase=="connected" && it.peerKey != null && it.approval.canSend() }?.id
  @Synchronized fun enqueue(lease: NeighborRoutes.Lease, id: String, frame: String): CompletableFuture<Boolean> {
    val row = checkNotNull(link)
    require(NeighborRoutes.live(lease, connectedPeer()))
    val key = NeighborDelivery(lease.wireKey, lease.scope, id)
    val event = JSONArray(frame).getJSONObject(1)
    return postEvent(row,key,event) { NeighborRoutes.live(lease,connectedPeer()) }
  }

  @Synchronized fun update(session: String, channel: String, serialized: String): CompletableFuture<Boolean> {
    val row = checkNotNull(link)
    val peer = checkNotNull(connectedPeer())
    require(peer.session == session)
    val event = NativeOutboxPlan.sharedUpdate(serialized)
    val key = NeighborDelivery(channel, "neighborhood", event.getString("id"))
    return postEvent(row,key,event) { connectedPeer() == peer }
  }

  private fun postEvent(row: Link, key: NeighborDelivery, event: JSONObject, permitted: ()->Boolean): CompletableFuture<Boolean> {
    require(event.get("id") == key.id && row.outgoing.size < 4 && key !in row.outgoing)
    val ack = CompletableFuture<Boolean>()
    row.outgoing[key] = ack
    ack.whenComplete { _,_ -> synchronized(this) { if (row.outgoing[key] === ack) row.outgoing.remove(key) } }
    try {
      submit(row, key.frame("EVENT", event), permitted=permitted)
    } catch (error: Exception) { ack.complete(false); throw error }
    main.postDelayed({ ack.complete(false) },7_000)
    return ack
  }

  @Synchronized fun acknowledge(session: String, channel: String, scope: String, id: String) {
    val row = checkNotNull(link)
    val peer = checkNotNull(connectedPeer())
    require(session == peer.session)
    val key = NeighborDelivery(channel, scope, id)
    val event = checkNotNull(row.incoming.remove(key))
    verified.remember(key, peer, event, SystemClock.elapsedRealtime())
    submit(row, key.frame("OK", id))
  }

  @Synchronized fun control(session: String, payload: String) {
    val row = checkNotNull(link)
    require(session == connectedSession() && payload.toByteArray().size <= 16384)
    submit(row, NeighborBlePackets.control(JSONObject(payload)))
  }

  @Synchronized fun forward(session: String, channel: String, scope: String, serialized: String) {
    val row = checkNotNull(link)
    val peer = checkNotNull(connectedPeer())
    require(session == peer.session && scope == "neighborhood" && serialized.toByteArray().size <= 32768)
    val supplied = JSONObject(serialized)
    val key = NeighborDelivery(channel, scope, supplied.get("id") as String)
    require(NeighborRoutes.allowsForward(channel, peer))
    val event = verified.forPeer(key, peer, supplied, SystemClock.elapsedRealtime())
    submit(row, key.frame("EVENT", event), permitted = { connectedPeer() == peer && NeighborRoutes.allowsForward(channel, peer) })
  }
}
