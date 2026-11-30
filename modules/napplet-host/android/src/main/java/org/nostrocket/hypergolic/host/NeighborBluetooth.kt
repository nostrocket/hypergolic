package org.nostrocket.hypergolic.host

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
  private class Link(val id:String, val radio:NeighborBleRadio) {
    val deadline = SystemClock.elapsedRealtime() + 180_000
    val approval = NeighborBleApproval()
    val channel = ThreadPoolExecutor(1,1,0,TimeUnit.MILLISECONDS,ArrayBlockingQueue(72),
      java.util.concurrent.ThreadFactory { task -> Thread(task,"Neighbor-BLE-send").apply { isDaemon=true } })
    var records:NeighborBleRecords? = null
    var output:DataOutputStream? = null
    val outgoing = mutableMapOf<String,CompletableFuture<Boolean>>()
    val incoming = LinkedHashSet<String>()
  }
  private val main = Handler(Looper.getMainLooper())
  private var emitter: ((String,Map<String,String>) -> Unit)? = null
  private var foreground = false
  private var link:Link? = null
  private var phase = "idle"
  private var detail = ""
  @Synchronized fun observe(callback:((String,Map<String,String>)->Unit)?) { emitter=callback }
  @Synchronized fun foreground(value:Boolean) { foreground=value; if (!value) close() }
  @Synchronized fun status() = mapOf("transport" to "bluetooth","phase" to phase,
    "session" to (link?.id ?: ""),"code" to (if (phase=="confirm") link?.records?.code.orEmpty() else ""),"detail" to detail)
  private fun change(next:String, message:String="") { phase=next; detail=message; emitter?.invoke("onNeighborState",status()) }
  @Synchronized fun close() {
    val row=link ?: return
    stop(row,"")
  }
  @Synchronized private fun stop(row:Link, reason:String) {
    if (link !== row) return
    link=null
    row.approval.revoke()
    row.channel.shutdownNow()
    row.radio.close()
    row.records?.destroy(); row.records=null
    for (pending in row.outgoing.values.toList()) pending.complete(false)
    row.outgoing.clear(); row.incoming.clear()
    change("idle",reason)
  }
  @Synchronized fun start(context:Context) {
    check(foreground && context.packageName=="org.nostrocket.hypergolic.dev" && link==null)
    val id=UUID.randomUUID().toString()
    val radio=NeighborBleRadio(context.applicationContext, {
      synchronized(this) { if (link?.id==id && phase=="inviting") change("inviting","Waiting for the nearby iPhone.") }
    }, { message -> main.post { synchronized(this) { link?.takeIf { it.id==id }?.let { stop(it,message) } } } })
    val row=Link(id,radio)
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
  private fun receive(row:Link) {
    var failure="The secure Bluetooth connection could not be opened."
    try {
      val socket=row.radio.accept()
      val input=DataInputStream(socket.inputStream)
      val output=DataOutputStream(socket.outputStream)
      synchronized(this) { check(link===row); change("connecting","Verifying the nearby phone.") }
      failure="The Bluetooth pairing exchange did not match."
      // Drop the ephemeral private key as soon as the two channel keys exist.
      val records=run {
        val keys=NeighborBleKeys.generate()
        write(output,JSONArray().put("BC1").put(keys.commitment).toString().toByteArray())
        val commit=json(read(input,256))
        require(commit.length()==2 && commit.getString(0)=="BC1" && commit.getString(1).matches(Regex("[0-9a-f]{64}")))
        write(output,JSONArray().put("BR1").put(keys.publicHex).put(keys.saltHex).toString().toByteArray())
        val reveal=json(read(input,512))
        require(reveal.length()==3 && reveal.getString(0)=="BR1")
        keys.finish(commit.getString(1),reveal.getString(1),reveal.getString(2))
      }
      synchronized(this) {
        if (link!==row || !foreground || SystemClock.elapsedRealtime()>=row.deadline) { records.destroy(); error("Expired") }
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
          if (link!==row) return
          if (wire.length()==1 && wire.getString(0)=="BA1") {
            require(phase!="connected" && now<row.deadline && row.approval.remote())
            if (row.approval.ready()) change("connected","Connected over Bluetooth.")
          } else {
            require(phase=="connected" && row.approval.ready() && wire.length()==2)
            when (wire.getString(0)) {
              "EVENT" -> {
                val event=wire.get(1) as JSONObject
                val id=event.get("id") as String
                require(id.matches(Regex("[0-9a-f]{64}")))
                if (row.incoming.size>=64) row.incoming.remove(row.incoming.first())
                row.incoming.add(id)
                emitter?.invoke("onNeighborPacket",mapOf("session" to row.id,"packet" to wire.toString()))
              }
              "OK" -> row.outgoing.remove(wire.get(1) as String)?.complete(true)
              else -> error("Unknown Bluetooth frame")
            }
          }
        }
      }
    } catch (_:Exception) { stop(row,failure) }
  }
  private fun submit(row:Link, packet:String, confirmation:Boolean=false) {
    val bytes=packet.toByteArray(Charsets.UTF_8)
    require(bytes.size in 1..32768)
    row.channel.execute {
      try {
        val (output,record)=synchronized(this) {
          require(link===row && foreground && (confirmation || row.approval.ready() && phase=="connected"))
          checkNotNull(row.output) to checkNotNull(row.records).seal(bytes)
        }
        write(output,record)
      } catch (_:Exception) { stop(row,"The Bluetooth send could not be confirmed.") }
    }
  }
  @Synchronized fun approve() {
    val row=checkNotNull(link)
    require(foreground && phase=="confirm" && SystemClock.elapsedRealtime()<row.deadline && row.approval.local())
    submit(row,JSONArray().put("BA1").toString(),true)
    if (row.approval.ready()) change("connected","Connected over Bluetooth.")
    else change("connecting","Waiting for the other phone to confirm.")
  }
  @Synchronized fun connectedSession():String? = link?.takeIf { foreground && phase=="connected" && it.approval.ready() }?.id
  @Synchronized fun enqueue(session:String,id:String,packet:String):CompletableFuture<Boolean> {
    val row=checkNotNull(link)
    require(session==connectedSession() && row.outgoing.size<4 && !row.outgoing.containsKey(id))
    val ack=CompletableFuture<Boolean>()
    row.outgoing[id]=ack
    ack.whenComplete { _,_ -> synchronized(this) { if (row.outgoing[id]===ack) row.outgoing.remove(id) } }
    try { submit(row,packet) } catch (e:Exception) { ack.complete(false); throw e }
    main.postDelayed({ ack.complete(false) },7_000)
    return ack
  }
  @Synchronized fun acknowledge(session:String,id:String) {
    val row=checkNotNull(link)
    require(session==connectedSession() && row.incoming.remove(id))
    submit(row,JSONArray().put("OK").put(id).toString())
  }
}
