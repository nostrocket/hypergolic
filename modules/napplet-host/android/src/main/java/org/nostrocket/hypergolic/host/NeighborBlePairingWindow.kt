package org.nostrocket.hypergolic.host

import java.util.concurrent.CompletableFuture

/** Owned by one user-started invitation. Calls are serialized by NeighborBluetooth. */
internal class NeighborBlePairingWindow(val session: String, val deadline: Long) {
  var returnToApp: CompletableFuture<Unit>? = null
    private set

  fun waitForBond(inviting: Boolean, bondingPeer: Boolean, now: Long): Boolean {
    if (!inviting || !bondingPeer || now >= deadline) return false
    if (returnToApp == null) returnToApp = CompletableFuture()
    return true
  }

  fun wake() {
    returnToApp?.complete(Unit)
    returnToApp = null
  }

  fun matches(expectedSession: String, expectedCode: String, displayedCode: String?, now: Long): Boolean =
    returnToApp == null && now < deadline && expectedSession == session &&
      displayedCode != null && expectedCode == displayedCode && expectedCode.matches(Regex("[0-9]{6}"))

  companion object {
    fun requireRadioPower(enabled: Boolean, reportIdle: (String) -> Unit) {
      if (enabled) return
      val reason = "Bluetooth is off."
      reportIdle(reason)
      throw IllegalStateException(reason)
    }

    fun supportsShell(packageName: String): Boolean =
      packageName == "org.nostrocket.hypergolic.dev" || packageName == "space.hypergolic"
  }
}
