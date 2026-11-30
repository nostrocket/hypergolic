package org.nostrocket.hypergolic.host

import android.content.Context
import java.util.concurrent.CompletableFuture

/** Trusted shell chooses one foreground transport before it establishes the private session. */
internal object NeighborLinks {
  private val lan=NeighborLan.shared
  private val bluetooth=NeighborBluetooth()
  @Volatile private var selectedBluetooth=false
  @Volatile private var observer:((String,Map<String,String>) -> Unit)?=null
  init {
    lan.observe { name,data -> if (!selectedBluetooth) observer?.invoke(name,data) }
    bluetooth.observe { name,data -> if (selectedBluetooth) observer?.invoke(name,data) }
  }
  fun observe(callback:((String,Map<String,String>) -> Unit)?) { observer=callback }
  @Synchronized fun foreground(value:Boolean) { lan.foreground(value); bluetooth.foreground(value) }
  @Synchronized fun host(context:Context):String {
    require(status()["phase"]=="idle")
    selectedBluetooth=false
    return lan.host(context)
  }
  @Synchronized fun startBluetooth(context:Context) {
    require(status()["phase"]=="idle")
    selectedBluetooth=true
    bluetooth.start(context)
  }
  fun status() = if (selectedBluetooth) bluetooth.status() else lan.status()
  fun approve() { if (selectedBluetooth) bluetooth.approve() else lan.approve() }
  fun close() { if (selectedBluetooth) bluetooth.close() else lan.close() }
  fun connectedSession() = if (selectedBluetooth) bluetooth.connectedSession() else lan.connectedSession()
  fun enqueue(session:String,id:String,frame:String):CompletableFuture<Boolean> =
    if (selectedBluetooth) bluetooth.enqueue(session,id,frame) else lan.enqueue(session,id,frame)
  fun acknowledge(session:String,id:String) { if (selectedBluetooth) bluetooth.acknowledge(session,id) else lan.acknowledge(session,id) }
}
