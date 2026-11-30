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
  @Synchronized fun foreground(value:Boolean) { lan.foreground(value); bluetooth.foreground(value); if (!value) NeighborRoutes.clear() }
  @Synchronized fun host(context:Context, user: String):String {
    require(status()["phase"]=="idle")
    selectedBluetooth=false
    return lan.host(context, user)
  }
  @Synchronized fun startBluetooth(context:Context, account: String, fips: Boolean = false) {
    require(status()["phase"]=="idle")
    selectedBluetooth=true
    bluetooth.start(context, account, fips)
  }
  fun status() = if (selectedBluetooth) bluetooth.status() else lan.status()
  fun approve(expectedSession: String, expectedCode: String) {
    if (selectedBluetooth) bluetooth.approve(expectedSession, expectedCode)
    else lan.approve(expectedSession, expectedCode)
  }
  @Synchronized fun destroy() { foreground(false); bluetooth.close() }
  fun close() { if (selectedBluetooth) bluetooth.close() else lan.close() }
  fun closeSession(session: String) { if (selectedBluetooth) bluetooth.closeSession(session) else lan.closeSession(session) }
  fun eraseAccount(user: String) { bluetooth.eraseAccount(user) }
  fun connectedPeer() = if (selectedBluetooth) bluetooth.connectedPeer() else lan.connectedPeer()
  fun enqueue(lease: NeighborRoutes.Lease, id: String, frame: String): CompletableFuture<Boolean> =
    if (selectedBluetooth) bluetooth.enqueue(lease,id,frame) else lan.enqueue(lease,id,frame)
  fun acknowledge(session: String, channel: String, scope: String, id: String) {
    if (selectedBluetooth) bluetooth.acknowledge(session,channel,scope,id)
    else { require(channel == "nearby" && scope == "neighborhood"); lan.acknowledge(session,id) }
  }
  fun update(session: String, channel: String, event: String): CompletableFuture<Boolean> {
    require(selectedBluetooth)
    return bluetooth.update(session,channel,event)
  }
  fun control(session: String, payload: String) {
    require(selectedBluetooth)
    bluetooth.control(session,payload)
  }
  fun forward(session: String, channel: String, scope: String, event: String) {
    require(selectedBluetooth)
    bluetooth.forward(session,channel,scope,event)
  }
}
