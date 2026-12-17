package org.nostrocket.hypergolic.host

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network

/** Default path hints only. Never expose network identifiers or infer relay reachability. */
internal class RelayNetworkMonitor {
  private var manager: ConnectivityManager? = null
  private var revision = 0L
  private var current: Network? = null
  private var sink: ((String) -> Unit)? = null
  private val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) = changed(network)
    override fun onLost(network: Network) = lost(network)
  }

  @Synchronized fun start(context: Context, emit: (String) -> Unit) {
    val service = context.getSystemService(ConnectivityManager::class.java) ?: return
    if (manager != null) return
    try {
      service.registerDefaultNetworkCallback(callback)
      manager = service
      sink = emit
      // A device starting offline receives no initial onLost.
      current = service.activeNetwork
      revision++
    } catch (_: RuntimeException) {
      // Observers are optional. A failed registration must not disable normal reads.
      stop()
    }
  }

  @Synchronized private fun lost(network: Network) {
    if (network == current) changed(null)
  }

  @Synchronized private fun changed(network: Network?) {
    if (manager == null || current == network) return
    current = network
    revision++
    sink?.invoke(snapshot())
  }

  @Synchronized fun snapshot(): String {
    if (manager == null) return ""
    return """{"available":${current != null},"revision":$revision}"""
  }

  @Synchronized fun stop() {
    sink = null
    val service = manager ?: return
    manager = null
    current = null
    try { service.unregisterNetworkCallback(callback) } catch (_: RuntimeException) { }
  }
}
